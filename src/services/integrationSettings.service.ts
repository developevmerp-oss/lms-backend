import IntegrationSetting from '../models/integrationSetting';
import * as zoom from './zoom.service';
import { encryptSecret, decryptSecret } from '../utils/secretBox';

/**
 * Zoom keys typed in by the admin (Admin -> Zoom Setup). Stored in the database (secret encrypted) and handed to
 * zoom.service, so connecting Zoom needs no .env edit, no redeploy and no restart.
 */
const PROVIDER = 'zoom';

export type ZoomSettingsInput = {
  accountId?: string;
  clientId?: string;
  clientSecret?: string;
  hostEmail?: string;
  waitingRoom?: boolean;
};

const clean = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

async function getRow() {
  return IntegrationSetting.findOne({ where: { provider: PROVIDER } });
}

/** Called at server start: puts the saved keys (if any) into the Zoom service. Never throws. */
export async function loadZoomSettingsFromDb(): Promise<void> {
  try {
    const row = await getRow();
    if (!row) return;
    const secret = decryptSecret(row.secretEnc);
    const c = row.config || {};
    if (!secret || !c.accountId || !c.clientId) {
      console.warn('[zoom] Saved Zoom keys could not be read (the encryption key may have changed). Enter them again in Admin -> Zoom Setup.');
      return;
    }
    zoom.setZoomConfig({
      accountId: c.accountId,
      clientId: c.clientId,
      clientSecret: secret,
      hostEmail: c.hostEmail || '',
      waitingRoom: c.waitingRoom !== false,
    });
  } catch (err) {
    console.error('[zoom] Could not load saved Zoom keys:', (err as Error).message);
  }
}

/** What the admin screen shows. Never contains the secret itself. */
export async function getZoomSettingsView() {
  const row = await getRow();
  const c = row?.config || {};
  const secret = row ? decryptSecret(row.secretEnc) : null;
  return {
    configured: zoom.isZoomConfigured(),
    source: zoom.zoomConfigSource(), // 'saved' | 'env' | 'none'
    accountId: c.accountId || '',
    clientId: c.clientId || '',
    hasSecret: Boolean(secret),
    secretLast4: secret ? secret.slice(-4) : '',
    secretUnreadable: Boolean(row?.secretEnc) && !secret,
    hostEmail: c.hostEmail || '',
    waitingRoom: c.waitingRoom !== false,
    lastTest: row?.lastTestAt
      ? { ok: Boolean(row.lastTestOk), message: row.lastTestMessage || '', at: row.lastTestAt }
      : null,
  };
}

/** Builds the keys to try: what the admin typed, with the saved secret filling in a blank secret box. */
async function buildCandidate(input: ZoomSettingsInput): Promise<{ cfg?: zoom.ZoomConfig; error?: string }> {
  const row = await getRow();
  const accountId = clean(input.accountId);
  const clientId = clean(input.clientId);
  const hostEmail = clean(input.hostEmail);
  const clientSecret = clean(input.clientSecret) || (row ? decryptSecret(row.secretEnc) || '' : '');

  if (!accountId) return { error: 'Enter the Account ID.' };
  if (!clientId) return { error: 'Enter the Client ID.' };
  if (!clientSecret) return { error: 'Enter the Client Secret.' };
  if (/\s/.test(accountId) || /\s/.test(clientId) || /\s/.test(clientSecret)) {
    return { error: 'The Zoom keys must not contain spaces. Copy them again from the Zoom app.' };
  }
  if (hostEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(hostEmail)) {
    return { error: 'The host email does not look like an email address.' };
  }
  return {
    cfg: { accountId, clientId, clientSecret, hostEmail, waitingRoom: input.waitingRoom !== false },
  };
}

/** Tries the typed keys against Zoom. Saves nothing. */
export async function testZoomSettings(input: ZoomSettingsInput) {
  const { cfg, error } = await buildCandidate(input);
  if (!cfg) return { ok: false, message: error as string };
  return zoom.testZoomCredentials(cfg);
}

/** Tests the keys and, only if Zoom accepts them, saves them and switches the live system over at once. */
export async function saveZoomSettings(input: ZoomSettingsInput) {
  const { cfg, error } = await buildCandidate(input);
  if (!cfg) return { ok: false, message: error as string };

  const result = await zoom.testZoomCredentials(cfg);
  if (!result.ok) return result;

  const values = {
    config: { accountId: cfg.accountId, clientId: cfg.clientId, hostEmail: cfg.hostEmail, waitingRoom: cfg.waitingRoom },
    secretEnc: encryptSecret(cfg.clientSecret),
    lastTestOk: true,
    lastTestMessage: result.message,
    lastTestAt: new Date(),
  };
  const row = await getRow();
  if (row) await row.update(values);
  else await IntegrationSetting.create({ provider: PROVIDER, ...values });

  zoom.setZoomConfig(cfg);
  return result;
}

/** Removes the saved keys (the system falls back to the ZOOM_* env vars, if any). */
export async function deleteZoomSettings(): Promise<void> {
  await IntegrationSetting.destroy({ where: { provider: PROVIDER } });
  zoom.setZoomConfig(null);
}
