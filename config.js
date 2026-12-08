import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const e = process.env;
const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const prod = e.NODE_ENV === 'production';
const port = +e.PORT || 3000;
const dataDir = path.resolve(e.DATA_DIR || './data');
fs.mkdirSync(dataDir, { recursive: true });

let secret = e.APP_SECRET;
if (!secret) {
  if (prod) throw new Error('APP_SECRET is required when NODE_ENV=production (generate: openssl rand -base64 48)');
  const f = path.join(dataDir, '.dev-secret');
  secret = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : crypto.randomBytes(48).toString('base64');
  if (!fs.existsSync(f)) fs.writeFileSync(f, secret, { mode: 0o600 });
}
if (prod && secret.length < 32) throw new Error('APP_SECRET must be at least 32 characters');

const baseUrl = (e.BASE_URL || `http://localhost:${port}`).replace(/\/$/, '');
const smtpUrl = e.SMTP_URL || '';

export const cfg = {
  prod, port, host: e.HOST || '0.0.0.0', dataDir, baseUrl, secret,
  dbPath: path.join(dataDir, 'dataflow.db'),
  backupDir: path.join(dataDir, 'backups'),
  publicDir: path.resolve(new URL('../public', import.meta.url).pathname),
  trustProxy: bool(e.TRUST_PROXY, false),
  cookieSecure: bool(e.COOKIE_SECURE, baseUrl.startsWith('https://')),
  signupEnabled: bool(e.SIGNUP_ENABLED, true),
  smtpUrl, mailFrom: e.MAIL_FROM || 'DataFlow Pro <no-reply@localhost>',
  requireVerify: bool(e.REQUIRE_EMAIL_VERIFICATION, !!smtpUrl),
  google: {
    clientId: e.GOOGLE_CLIENT_ID || '', clientSecret: e.GOOGLE_CLIENT_SECRET || '',
    redirectUri: e.GOOGLE_REDIRECT_URI || `${baseUrl}/api/integrations/google/callback`,
    authBase: e.GOOGLE_AUTH_BASE || 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: e.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
    revokeUrl: e.GOOGLE_REVOKE_URL || 'https://oauth2.googleapis.com/revoke',
    sheetsBase: e.GOOGLE_SHEETS_BASE || 'https://sheets.googleapis.com/v4',
  },
  anthropic: {
    key: e.ANTHROPIC_API_KEY || '', model: e.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
    base: (e.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, ''),
  },
  backup: { time: e.BACKUP_TIME || '02:30', keepDays: +e.BACKUP_KEEP_DAYS || 14, snapshotKeep: +e.SNAPSHOT_KEEP || 14, enabled: bool(e.BACKUP_ENABLED, true) },
  s3: {
    endpoint: (e.S3_ENDPOINT || '').replace(/\/$/, ''), region: e.S3_REGION || 'us-east-1', bucket: e.S3_BUCKET || '',
    key: e.S3_ACCESS_KEY_ID || '', secret: e.S3_SECRET_ACCESS_KEY || '', prefix: e.S3_PREFIX || 'dataflow/',
    pathStyle: bool(e.S3_FORCE_PATH_STYLE, false),
  },
  allowPrivateWebhooks: bool(e.ALLOW_PRIVATE_WEBHOOKS, false),
  workers: bool(e.DISABLE_WORKERS, false) ? false : true,
};
cfg.s3.enabled = !!(cfg.s3.endpoint && cfg.s3.bucket && cfg.s3.key && cfg.s3.secret);
cfg.google.enabled = !!(cfg.google.clientId && cfg.google.clientSecret);
cfg.ai = { enabled: !!cfg.anthropic.key };
cfg.smtp = { enabled: !!smtpUrl };
