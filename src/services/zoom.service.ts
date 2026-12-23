/**
 * Zoom integration (Server-to-Server OAuth + REST API v2).
 *
 * Only plain REST calls are used - no Zoom SDK / library - so there is nothing to keep updating and Zoom cannot
 * force-retire an SDK version. Everything Zoom-related lives in this one file. If Zoom changes something, this is
 * the only file to touch, and callers always have a fallback (the admin can paste a link by hand).
 *
 * Where the keys come from (all from the Zoom Marketplace "Server-to-Server OAuth" app):
 *   1. Saved from the admin screen (Admin -> Zoom Setup). integrationSettings.service.ts calls setZoomConfig()
 *      at startup and whenever the admin saves.
 *   2. Otherwise the environment variables:
 *        ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET   required
 *        ZOOM_HOST_EMAIL                                       optional: the Zoom user that hosts the meetings
 *                                                              (defaults to the first active user on the account)
 *        ZOOM_WAITING_ROOM=false                               optional: turn the waiting room off (default: on)
 */

const ZOOM_API = 'https://api.zoom.us/v2';
const ZOOM_OAUTH = 'https://zoom.us/oauth/token';
const TIMEOUT_MS = 15000;
const MAX_RETRIES = 2;

export class ZoomError extends Error {
  status: number;
  code?: number | string;
  constructor(message: string, status = 0, code?: number | string) {
    super(message);
    this.name = 'ZoomError';
    this.status = status;
    this.code = code;
  }
}

export type ZoomConfig = {
  accountId: string;
  clientId: string;
  clientSecret: string;
  hostEmail: string;
  waitingRoom: boolean;
};

// Keys saved from the admin screen (set at startup and on every save). They win over the environment variables.
let savedConfig: ZoomConfig | null = null;

export function setZoomConfig(cfg: ZoomConfig | null): void {
  savedConfig = cfg;
  // Different keys -> forget the old access token and host user
  tokenCache = null;
  hostUserCache = null;
}

function envConfig(): ZoomConfig | null {
  const accountId = (process.env.ZOOM_ACCOUNT_ID || '').trim();
  const clientId = (process.env.ZOOM_CLIENT_ID || '').trim();
  const clientSecret = (process.env.ZOOM_CLIENT_SECRET || '').trim();
  if (!accountId || !clientId || !clientSecret) return null;
  return {
    accountId,
    clientId,
    clientSecret,
    hostEmail: (process.env.ZOOM_HOST_EMAIL || '').trim(),
    waitingRoom: process.env.ZOOM_WAITING_ROOM !== 'false',
  };
}

export function getZoomConfig(): ZoomConfig | null {
  return savedConfig || envConfig();
}

/** Where the active keys come from, for the admin screen. */
export function zoomConfigSource(): 'saved' | 'env' | 'none' {
  return savedConfig ? 'saved' : envConfig() ? 'env' : 'none';
}

export function isZoomConfigured(): boolean {
  return getZoomConfig() !== null;
}

/** Turns a Zoom error into a plain "what to fix" sentence (shown to the admin and in the logs). */
export function explainZoomError(status: number, code: number | string | undefined, message: string): string {
  const m = (message || '').toLowerCase();
  if (m.includes('invalid_client') || m.includes('client id or secret') || m.includes('invalid client')) {
    return 'Zoom rejected the Client ID / Client Secret. Copy them again from your Zoom Marketplace app (App Credentials).';
  }
  if (m.includes('account_id') || m.includes('invalid account') || m.includes('invalid_account')) {
    return 'ZOOM_ACCOUNT_ID looks wrong. Copy the Account ID from your Zoom Marketplace app (App Credentials).';
  }
  if (m.includes('scope')) {
    return 'The Zoom app is missing permissions. In the Marketplace app open the Scopes tab, add the meeting create / update / delete / view scopes and the user view scope, then Activate the app.';
  }
  if (code === 1001 || m.includes('user does not exist') || m.includes('user not found')) {
    return 'The Zoom host user was not found. Set ZOOM_HOST_EMAIL to the email of a licensed Zoom user on your account.';
  }
  if (m.includes('not activated') || m.includes('deactivated')) {
    return 'The Zoom app is not activated. Open it in the Zoom Marketplace and click Activate.';
  }
  if (status === 429) return 'Zoom is rate-limiting requests right now. Try again in a minute.';
  if (status >= 500) return 'Zoom is having a problem right now. Try again shortly, or paste a meeting link by hand.';
  return '';
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ access token (cached ~1 hour) */

let tokenCache: { token: string; expiresAt: number } | null = null;

/** Asks Zoom for an access token with the given keys (no caching). */
async function requestToken(cfg: ZoomConfig): Promise<{ token: string; expiresIn: number }> {
  const basic = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString('base64');
  const body = new URLSearchParams({ grant_type: 'account_credentials', account_id: cfg.accountId });

  let res: Response;
  try {
    res = await fetch(ZOOM_OAUTH, {
      method: 'POST',
      headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new ZoomError(`Could not reach Zoom: ${(err as Error).message}`);
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    const msg = data?.reason || data?.error_description || data?.message || data?.error || JSON.stringify(data);
    throw new ZoomError(`Zoom login failed (HTTP ${res.status}): ${msg}`, res.status, data?.error);
  }
  return { token: data.access_token, expiresIn: Number(data.expires_in || 3600) };
}

async function getAccessToken(forceRefresh = false): Promise<string> {
  const cfg = getZoomConfig();
  if (!cfg) {
    throw new ZoomError('Zoom is not configured (add the Zoom keys in Admin -> Zoom Setup).');
  }
  if (!forceRefresh && tokenCache && tokenCache.expiresAt > Date.now() + 60_000) return tokenCache.token;

  const { token, expiresIn } = await requestToken(cfg);
  tokenCache = { token, expiresAt: Date.now() + expiresIn * 1000 };
  return token;
}

/* ------------------------------------------------------------------ REST helper with refresh + retry */

async function zoomRequest<T = any>(method: string, path: string, body?: unknown): Promise<T | null> {
  let refreshed = false;
  for (let attempt = 0; ; attempt++) {
    const token = await getAccessToken();
    let res: Response;
    try {
      res = await fetch(`${ZOOM_API}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      if (attempt < MAX_RETRIES) {
        await sleep(500 * 2 ** attempt);
        continue;
      }
      throw new ZoomError(`Could not reach Zoom: ${(err as Error).message}`);
    }

    // Token expired / revoked: get a fresh one once and try again
    if (res.status === 401 && !refreshed) {
      refreshed = true;
      tokenCache = null;
      await getAccessToken(true);
      continue;
    }
    // Zoom busy or briefly down: wait and retry a couple of times
    if ((res.status === 429 || res.status >= 500) && attempt < MAX_RETRIES) {
      const retryAfter = Number(res.headers.get('retry-after')) || 0;
      await sleep(retryAfter ? Math.min(retryAfter * 1000, 5000) : 800 * 2 ** attempt);
      continue;
    }

    if (res.status === 204) return null;
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = data?.message || JSON.stringify(data);
      const hint = explainZoomError(res.status, data?.code, message);
      throw new ZoomError(`HTTP ${res.status}: ${message}${hint ? ` — ${hint}` : ''}`, res.status, data?.code);
    }
    return data as T;
  }
}

/* ------------------------------------------------------------------ host user */

let hostUserCache: string | null = null;

async function getHostUser(): Promise<string> {
  const configured = getZoomConfig()?.hostEmail || '';
  if (configured) return configured;
  if (hostUserCache) return hostUserCache;
  // Server-to-Server apps cannot use "me", so use the first active user of the account
  const data: any = await zoomRequest('GET', '/users?status=active&page_size=1');
  const user = data?.users?.[0];
  if (!user?.id) throw new ZoomError('No active Zoom user found on this account. Set ZOOM_HOST_EMAIL.');
  hostUserCache = user.id;
  return user.id;
}

/* ------------------------------------------------------------------ meetings */

export type ZoomMeetingInput = {
  topic: string;
  agenda?: string | null;
  startTime: Date;
  durationMinutes: number;
  /**
   * 'group' (default): webinars and live classes - students are muted with cameras off, the host admits people.
   * 'one_to_one': a private session - both people can use camera and microphone straight away.
   */
  style?: 'group' | 'one_to_one';
};

export type ZoomMeetingResult = {
  meetingId: string;
  joinUrl: string;
  startUrl: string;
  passcode: string | null;
};

function meetingBody(input: ZoomMeetingInput) {
  const oneToOne = input.style === 'one_to_one';
  return {
    topic: input.topic.slice(0, 200),
    type: 2, // scheduled meeting
    start_time: input.startTime.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    duration: Math.max(1, Math.round(input.durationMinutes || 90)),
    timezone: 'Asia/Kolkata',
    agenda: (input.agenda || '').slice(0, 2000),
    settings: {
      host_video: true,
      participant_video: oneToOne,
      join_before_host: false,
      mute_upon_entry: !oneToOne,
      waiting_room: getZoomConfig()?.waitingRoom ?? true,
      approval_type: 2, // no Zoom registration - students join through the link in their email
      audio: 'both',
      auto_recording: 'none',
      meeting_authentication: false,
      use_pmi: false,
    },
  };
}

export async function createZoomMeeting(input: ZoomMeetingInput): Promise<ZoomMeetingResult> {
  const host = await getHostUser();
  const data: any = await zoomRequest('POST', `/users/${encodeURIComponent(host)}/meetings`, meetingBody(input));
  if (!data?.id || !data?.join_url) {
    throw new ZoomError('Zoom did not return a meeting link (unexpected response).');
  }
  return {
    meetingId: String(data.id),
    joinUrl: String(data.join_url),
    startUrl: String(data.start_url || ''),
    passcode: data.password ? String(data.password) : null,
  };
}

export async function updateZoomMeeting(meetingId: string, input: ZoomMeetingInput): Promise<void> {
  const { topic, type, start_time, duration, timezone, agenda } = meetingBody(input);
  await zoomRequest('PATCH', `/meetings/${encodeURIComponent(meetingId)}`, { topic, type, start_time, duration, timezone, agenda });
}

/** Cancels a meeting on Zoom. A meeting that is already gone (404) counts as success. */
export async function deleteZoomMeeting(meetingId: string): Promise<void> {
  try {
    await zoomRequest('DELETE', `/meetings/${encodeURIComponent(meetingId)}`);
  } catch (err) {
    if (err instanceof ZoomError && err.status === 404) return;
    throw err;
  }
}

/**
 * Tries the given keys against Zoom WITHOUT saving or creating anything: logs in, finds the host user and checks the
 * meeting permission. Used by the admin screen's "Test connection" / "Save" buttons. Never throws.
 */
export async function testZoomCredentials(
  cfg: ZoomConfig
): Promise<{ ok: boolean; message: string; detail?: string; host?: string }> {
  try {
    const { token } = await requestToken(cfg);
    const get = async (path: string): Promise<any> => {
      let res: Response;
      try {
        res = await fetch(`${ZOOM_API}${path}`, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (err) {
        throw new ZoomError(`Could not reach Zoom: ${(err as Error).message}`);
      }
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new ZoomError(`HTTP ${res.status}: ${data?.message || JSON.stringify(data)}`, res.status, data?.code);
      }
      return data;
    };

    // The host user (Server-to-Server apps cannot use "me")
    let user: any;
    if (cfg.hostEmail) {
      user = await get(`/users/${encodeURIComponent(cfg.hostEmail)}`);
    } else {
      const list = await get('/users?status=active&page_size=1');
      user = list?.users?.[0];
      if (!user?.id) throw new ZoomError('No active Zoom user found on this account.', 404, 1001);
    }
    // Needs the meeting permission, so a missing scope shows up now and not on the first webinar
    await get(`/users/${encodeURIComponent(user.id)}/meetings?type=scheduled&page_size=1`);

    const host = String(user.email || cfg.hostEmail || user.id);
    return { ok: true, message: `Connected to Zoom. Webinar meetings will be hosted by ${host}.`, host };
  } catch (err) {
    const e = err as ZoomError;
    const hint = explainZoomError(e.status || 0, e.code, e.message);
    return { ok: false, message: hint || e.message, detail: hint ? e.message : undefined };
  }
}

/**
 * Runs once at server start and prints whether the Zoom credentials work, so a wrong key / missing permission
 * shows up in the logs right after a deploy. Creates nothing. Never throws.
 */
export async function verifyZoomSetup(): Promise<void> {
  if (!isZoomConfigured()) {
    console.log('[zoom] Not configured. Add the Zoom keys in Admin -> Zoom Setup (or the ZOOM_* env vars). Webinar links must be pasted by hand until then.');
    return;
  }
  try {
    await getAccessToken(true);
    console.log(`[zoom] ✅ Credentials are valid (keys from ${zoomConfigSource() === 'saved' ? 'the admin screen' : 'environment variables'}).`);
    const host = await getHostUser();
    console.log(`[zoom] ✅ Meetings will be hosted by: ${host}${getZoomConfig()?.hostEmail ? '' : ' (first active user; set a host email to choose another)'}`);
  } catch (err) {
    const e = err as ZoomError;
    const hint = explainZoomError(e.status || 0, e.code, e.message);
    console.error(`[zoom] ❌ Check FAILED — ${e.message}${hint && !e.message.includes(hint) ? ` — ${hint}` : ''}`);
  }
}
