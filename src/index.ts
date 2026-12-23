import express from 'express';
import dotenv from 'dotenv';
import { sequelize } from './config/database';
import db from './models';
import { registerMediaCleanupHooks } from './utils/cloudinaryCleanup';
import routes from './routes';
import { startKeepAlive } from './config/keepAlive';
import { offloadDataUrls, isMediaOffloadConfigured } from './middleware/offloadDataUrls';
import { logHeavyResponses, clearCacheOnWrite } from './middleware/publicCache';

dotenv.config();

// When an image / video / document is replaced or its record is deleted, delete the old file from
// Cloudinary too so the Cloudinary storage does not fill up (see utils/cloudinaryCleanup.ts)
registerMediaCleanupHooks(db);

const app = express();
const PORT = process.env.PORT || 5000;

// ── Universal CORS & Preflight Middleware ──
app.use((req, res, next) => {
  const origin = req.headers.origin || '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, PUT, PATCH, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization, x-access-token');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  next();
});

// NOTE: Limit was reduced from 500mb to 10mb to prevent large payloads from
// burning Neon's monthly network transfer quota. For file uploads, use
// multipart/form-data with multer (which streams to disk, not through JSON).
// Capture raw body buffer for authentic Meta / WhatsApp webhook HMAC-SHA256 signature verification.
app.use(
  express.json({
    limit: '10mb',
    verify: (req: any, _res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ limit: '10mb', extended: true }));

// Moves base64 images/PDFs/videos out of request bodies into Cloudinary BEFORE they reach the
// database (no-op until CLOUDINARY_* env vars are set). See middleware/offloadDataUrls.ts
app.use('/api', offloadDataUrls);

// Protects the free Neon network quota: logs any response over ~300 KB, and empties the short-lived
// public-endpoint cache after every successful write (see middleware/publicCache.ts)
app.use('/api', logHeavyResponses, clearCacheOnWrite);

import path from 'path';
import fs from 'fs';

// Ensure uploads directory exists
const uploadsDir = path.join(process.cwd(), 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}
app.use(
  '/uploads',
  express.static(uploadsDir, {
    acceptRanges: true,
    cacheControl: true,
    maxAge: '1d',
    setHeaders: (res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    },
  })
);

// Old uploads (saved before Cloudinary) lived on the disk of the previous server. If a requested
// /uploads file is NOT on this server, send the browser to the old server (only when LEGACY_UPLOADS_URL
// is set) so old images keep working while all new uploads go to Cloudinary.
app.use('/uploads', (req, res, next) => {
  const legacy = (process.env.LEGACY_UPLOADS_URL || '').replace(/\/+$/, '');
  if (!legacy || req.method !== 'GET') return next();
  return res.redirect(302, `${legacy}/uploads${req.url}`);
});

// ── Health endpoint (Zero DB network transfer by default for keepalive & uptime checks) ──
app.get('/api/health', async (req, res) => {
  // If ?diagnostics=true is explicitly requested by admin, run deep DB checks
  if (req.query.diagnostics === 'true') {
    try {
      const [result]: any = await sequelize.query('SELECT current_database(), current_user, current_schema(), inet_server_addr()');
      const [allPgTables]: any = await sequelize.query("SELECT schemaname, tablename, tableowner FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')");
      const [searchPath]: any = await sequelize.query('SHOW search_path');
      
      let usersCount: any = null;
      let userTestError: any = null;
      try {
        const [uRes]: any = await sequelize.query('SELECT count(*) FROM "Users"');
        usersCount = uRes?.[0]?.count;
      } catch (e: any) {
        userTestError = e?.message;
      }

      return res.status(200).json({
        status: 'ok',
        message: 'LMS Backend is running',
        db: {
          connected: true,
          host: (sequelize.config as any)?.host,
          database: result?.[0]?.current_database,
          user: result?.[0]?.current_user,
          currentSchema: result?.[0]?.current_schema,
          searchPath: searchPath?.[0]?.search_path,
          serverAddr: result?.[0]?.inet_server_addr,
          pgTables: allPgTables,
          usersCount,
          userTestError,
        },
        ts: Date.now(),
      });
    } catch (err: any) {
      return res.status(200).json({
        status: 'error',
        message: 'LMS Backend running but DB error',
        dbError: err.message,
        ts: Date.now(),
      });
    }
  }

  // Fast, zero-database overhead health check
  res.status(200).json({
    status: 'ok',
    message: 'LMS Backend is running',
    ts: Date.now(),
  });
});

app.use('/api', routes);

import { runAutoMigrations } from './config/autoMigrate';
import { verifyZoomSetup } from './services/zoom.service';
import { loadZoomSettingsFromDb } from './services/integrationSettings.service';
import { startOneToOneJobs } from './services/oneToOnePayments.service';
import { seedDefaultCurriculum } from './controllers/course.controller';

const startServer = async () => {
  // Start HTTP listener immediately so server is instantly ready
  app.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
    // Makes a missing .env obvious: .env is not in git, so every computer/server needs its own CLOUDINARY_* lines
    console.log(
      isMediaOffloadConfigured()
        ? '☁️  [Media] Cloudinary uploads: ON (images, videos and documents are saved to Cloudinary)'
        : '⚠️  [Media] Cloudinary uploads: OFF — files will be saved on this computer\'s disk and big base64 images go into the database. Add CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET to lms-backend/.env and restart.'
    );
    startKeepAlive();
  });

  try {
    await sequelize.authenticate();
    console.log('✅ Database connected');

    // Ensure search_path is set to public so tables in public are always resolved
    try {
      await sequelize.query('SET search_path TO public;');
      await sequelize.query('ALTER ROLE neondb_owner SET search_path TO public;');
      await sequelize.query('ALTER DATABASE neondb SET search_path TO public;');
    } catch (_) {}

    // Auto-create any missing tables in the database
    await sequelize.sync();
    console.log('✅ Database models synchronized');

    // Run safe auto-migrations for missing columns and large data types
    await runAutoMigrations(sequelize);

    // Seed 30 curriculum courses asynchronously without blocking server readiness
    seedDefaultCurriculum().catch((err) => console.error('Seeding error:', err));

    // Releases 1:1 slot holds that were not paid in time (checks every minute)
    startOneToOneJobs();

    // Zoom keys the admin saved in the software (Admin -> Zoom Setup), then print whether Zoom works (creates nothing)
    await loadZoomSettingsFromDb();
    verifyZoomSetup().catch(() => {});

    console.log('✅ Ready to serve requests');
  } catch (error) {
    const dbCode = (error as any)?.original?.code || (error as any)?.parent?.code;
    if (dbCode === '28P01') {
      console.error(
        '❌ Database login FAILED: Neon rejected the username/password in DATABASE_URL (the password was probably reset or is old).\n' +
          '   Fix: Neon console → your project → Connect → copy the NEW connection string → paste it as DATABASE_URL in lms-backend/.env (and in Render → Environment), then restart.\n' +
          '   Until then nothing that needs the database works (login, students, webinars…).'
      );
    } else {
      console.error('Unable to connect to the database:', (error as Error)?.message || error);
    }
    // Still report whether the Zoom env keys work
    verifyZoomSetup().catch(() => {});
  }
};

startServer();

