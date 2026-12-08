import crypto from 'node:crypto';
import { cfg } from './config.js';
import { get, all, run, tx } from './db.js';
import { HttpError, bad, now, rid, sha256, normEmail, emailOk, parseJson, parseCookies } from './util.js';
import { hashPassword, verifyPassword, DUMMY_HASH, encrypt, decrypt, base32Encode, verifyTotp } from './crypto.js';
import { can, permsFor } from './perm.js';
import { sendMail } from './mailer.js';
import { createWorkspace, findInvite, acceptInvite, settingsOf, workspacesOf } from './workspace.js';
import { logActivity } from './events.js';

const COOKIE = 'df_session';
const SESSION_MS = 14 * 86400000;
const COMMON = new Set(['password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwertyui', 'qwerty123', 'iloveyou', 'abc12345', '11111111', '12341234', 'letmein123', 'welcome123', 'dataflow123']);

/* ---- rate limiting (in-memory, per process) ---- */
const buckets = new Map();
export function rateLimit(key, max, windowMs) {
  const t = now(); let b = buckets.get(key);
  if (!b || b.reset < t) { b = { n: 0, reset: t + windowMs }; buckets.set(key, b); }
  if (++b.n > max) throw new HttpError(429, 'rate_limited', 'Too many attempts. Please wait a minute and try again.');
}
setInterval(() => { const t = now(); for (const [k, b] of buckets) if (b.reset < t) buckets.delete(k); }, 60000).unref();

export function checkPassword(pw, email = '') {
  const p = String(pw || '');
  if (p.length < 8) return 'Use at least 8 characters';
  if (p.length > 200) return 'Password is too long';
  if (COMMON.has(p.toLowerCase()) || /^(.)\1+$/.test(p)) return 'That password is too common. Choose something harder to guess';
  if (email && p.toLowerCase() === email.toLowerCase()) return 'Password cannot be your email address';
  return null;
}

/* ---- sessions ---- */
function cookieHeader(token, maxAgeSec) {
  return `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${cfg.cookieSecure ? '; Secure' : ''}`;
}
function startSession(res, req, user, wsId) {
  const token = rid(32), csrf = rid(16), t = now();
  run('INSERT INTO sessions (id,user_id,workspace_id,csrf,created_at,expires_at,last_seen_at,ip,ua) VALUES (?,?,?,?,?,?,?,?,?)',
    sha256(token), user.id, wsId, csrf, t, t + SESSION_MS, t, req.ip || '', String(req.headers['user-agent'] || '').slice(0, 200));
  res.setHeader('Set-Cookie', cookieHeader(token, SESSION_MS / 1000));
  return token;
}
export const clearCookie = (res) => res.setHeader('Set-Cookie', cookieHeader('', 0));

export function authenticate(req) {
  const tok = parseCookies(req.headers.cookie)[COOKIE];
  if (!tok) return null;
  const s = get('SELECT * FROM sessions WHERE id=?', sha256(tok));
  if (!s || s.expires_at < now()) return null;
  const user = get('SELECT id,email,name,email_verified,totp_enabled,prefs,created_at FROM users WHERE id=?', s.user_id);
  if (!user) return null;
  let m = s.workspace_id ? get('SELECT m.role,w.id,w.name,w.settings FROM members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=? AND m.user_id=?', s.workspace_id, user.id) : null;
  if (!m) {
    m = get('SELECT m.role,w.id,w.name,w.settings FROM members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.user_id=? ORDER BY m.joined_at LIMIT 1', user.id);
    run('UPDATE sessions SET workspace_id=? WHERE id=?', m ? m.id : null, s.id);
  }
  const settings = m ? settingsOf(m) : null;
  const idle = settings?.sessionTimeoutMin;
  if (idle && now() - s.last_seen_at > idle * 60000) { run('DELETE FROM sessions WHERE id=?', s.id); return null; }
  if (now() - s.last_seen_at > 60000) {
    run('UPDATE sessions SET last_seen_at=? WHERE id=?', now(), s.id);
    if (m) run('UPDATE members SET last_active_at=? WHERE workspace_id=? AND user_id=?', now(), m.id, user.id);
  }
  user.prefs = parseJson(user.prefs, {});
  return { user, session: s, csrf: s.csrf, role: m?.role || null, ws: m ? { id: m.id, name: m.name, settings } : null };
}

export function mePayload(a) {
  return {
    user: { id: a.user.id, email: a.user.email, name: a.user.name, prefs: a.user.prefs, twofa: !!a.user.totp_enabled, verified: !!a.user.email_verified },
    csrf: a.csrf,
    workspace: a.ws ? { id: a.ws.id, name: a.ws.name, role: a.role, settings: a.ws.settings, perms: permsFor(a.role) } : null,
    workspaces: workspacesOf(a.user.id),
    caps: { email: cfg.smtp.enabled, ai: cfg.ai.enabled, google: cfg.google.enabled, s3: cfg.s3.enabled, signup: cfg.signupEnabled, baseUrl: cfg.baseUrl },
  };
}

async function sendToken(user, kind, hours, path, subject, intro) {
  const token = rid(32);
  run('INSERT INTO tokens (token_hash,kind,user_id,expires_at) VALUES (?,?,?,?)', sha256(token), kind, user.id, now() + hours * 3600000);
  const link = `${cfg.baseUrl}/?${path}=${token}`;
  return sendMail({ to: user.email, subject, text: `Hi ${user.name},\n\n${intro}\n\n${link}\n\nThis link works for ${hours} hour${hours === 1 ? '' : 's'}. If you did not request it, you can ignore this email.\n\nDataFlow Pro` });
}
const useToken = (token, kind) => {
  const row = get('SELECT * FROM tokens WHERE token_hash=? AND kind=?', sha256(String(token || '')), kind);
  if (!row || row.used_at || row.expires_at < now()) throw new HttpError(400, 'token_invalid', 'This link is invalid or has expired');
  return row;
};

const recoveryCodes = () => Array.from({ length: 8 }, () => rid(5).replace(/[-_]/g, 'x').toLowerCase().slice(0, 8));
const publicPrefs = (p) => {
  const out = {};
  if (p && ['dark', 'light'].includes(p.theme)) out.theme = p.theme;
  if (p && p.notifications && typeof p.notifications === 'object') {
    out.notifications = {};
    for (const k of ['flagged', 'import', 'digest', 'automation']) if (k in p.notifications) out.notifications[k] = !!p.notifications[k];
  }
  return out;
};

export function registerAuthRoutes(r) {
  r.post('/api/auth/signup', { auth: false, rl: ['signup', 8, 60000] }, async (c) => {
    const name = String(c.body.name || '').trim().replace(/\s+/g, ' '), email = normEmail(c.body.email), pw = String(c.body.password || '');
    const errors = {};
    if (name.length < 2 || name.length > 80) errors.name = 'Enter your full name (2 to 80 characters)';
    if (!emailOk(email)) errors.email = 'Enter a valid email like name@company.com';
    const pwErr = checkPassword(pw, email); if (pwErr) errors.password = pwErr;
    if (Object.keys(errors).length) throw new HttpError(422, 'validation_failed', 'Please fix the highlighted fields', { fields: errors });
    const invite = c.body.invite ? findInvite(c.body.invite) : null;
    if (c.body.invite && !invite) throw new HttpError(400, 'invite_invalid', 'This invite link is invalid or has expired');
    if (invite && normEmail(invite.email) !== email) throw new HttpError(422, 'validation_failed', 'Use the email address this invite was sent to', { fields: { email: `This invite was sent to ${invite.email}` } });
    if (!cfg.signupEnabled && !invite) throw new HttpError(403, 'signup_disabled', 'Sign up is by invitation only');
    if (get('SELECT 1 FROM users WHERE email=?', email)) throw new HttpError(409, 'email_taken', 'An account with this email already exists', { fields: { email: 'An account with this email already exists' } });
    const hash = await hashPassword(pw);
    const verified = invite || !cfg.requireVerify ? 1 : 0; // an accepted invite proves ownership of the email
    const user = { id: rid(12), email, name };
    let wsId;
    tx(() => {
      run('INSERT INTO users (id,email,name,pass_hash,email_verified,created_at) VALUES (?,?,?,?,?,?)', user.id, email, name, hash, verified, now());
      if (invite) { acceptInvite(user, c.body.invite); wsId = invite.workspace_id; }
      else { wsId = createWorkspace(user.id, `${name.split(' ')[0]}'s Workspace`); }
    });
    if (!verified) {
      const sent = await sendToken(user, 'verify', 24, 'verify', 'Confirm your DataFlow Pro email', 'Confirm your email address to finish creating your account:');
      return { needsVerification: true, emailed: sent.sent };
    }
    const tok = startSession(c.res, c.req, user, wsId);
    c.status = 201;
    return mePayload(authenticate({ headers: { cookie: `${COOKIE}=${tok}` } }));
  });

  r.post('/api/auth/verify', { auth: false, rl: ['verify', 20, 60000] }, (c) => {
    const t = useToken(c.body.token, 'verify');
    tx(() => { run('UPDATE users SET email_verified=1 WHERE id=?', t.user_id); run('UPDATE tokens SET used_at=? WHERE token_hash=?', now(), t.token_hash); });
    return { ok: true };
  });
  r.post('/api/auth/resend', { auth: false, rl: ['resend', 5, 600000] }, async (c) => {
    const u = get('SELECT * FROM users WHERE email=?', normEmail(c.body.email));
    if (u && !u.email_verified) await sendToken(u, 'verify', 24, 'verify', 'Confirm your DataFlow Pro email', 'Confirm your email address to finish creating your account:');
    return { ok: true };
  });

  r.post('/api/auth/login', { auth: false, rl: ['login', 15, 60000] }, async (c) => {
    const email = normEmail(c.body.email), pw = String(c.body.password || '');
    if (!emailOk(email) || !pw) throw new HttpError(422, 'validation_failed', 'Enter your email and password', { fields: { ...(emailOk(email) ? {} : { email: 'Enter a valid email' }), ...(pw ? {} : { password: 'Enter your password' }) } });
    const u = get('SELECT * FROM users WHERE email=?', email);
    if (u && u.locked_until > now()) throw new HttpError(429, 'locked', `Too many failed attempts. Try again in ${Math.ceil((u.locked_until - now()) / 60000)} minute(s).`);
    const ok = await verifyPassword(pw, u ? u.pass_hash : DUMMY_HASH);
    const fail = () => {
      if (u) { const n = u.failed_logins + 1; run('UPDATE users SET failed_logins=?, locked_until=? WHERE id=?', n >= 8 ? 0 : n, n >= 8 ? now() + 15 * 60000 : 0, u.id); }
      throw new HttpError(401, 'bad_credentials', 'Incorrect email or password');
    };
    if (!u || !ok) fail();
    if (u.totp_enabled) {
      const code = String(c.body.code || '').trim();
      if (!code) throw new HttpError(401, '2fa_required', 'Enter the 6-digit code from your authenticator app');
      const secret = Buffer.from(decrypt(u.totp_secret), 'base64');
      let good = verifyTotp(secret, code);
      if (!good) {
        const h = sha256(code.toLowerCase()), codes = parseJson(u.recovery_codes, []);
        if (codes.includes(h)) { good = true; run('UPDATE users SET recovery_codes=? WHERE id=?', JSON.stringify(codes.filter((x) => x !== h)), u.id); }
      }
      if (!good) fail();
    }
    if (!u.email_verified) throw new HttpError(403, 'email_not_verified', 'Confirm your email first. Check your inbox for the verification link.');
    run('UPDATE users SET failed_logins=0, locked_until=0, last_login_at=? WHERE id=?', now(), u.id);
    const wsRow = get('SELECT workspace_id FROM members WHERE user_id=? ORDER BY joined_at LIMIT 1', u.id);
    const token = startSession(c.res, c.req, u, wsRow?.workspace_id || null);
    return mePayload(authenticate({ headers: { cookie: `${COOKIE}=${token}` } }));
  });

  r.post('/api/auth/logout', {}, (c) => { run('DELETE FROM sessions WHERE id=?', c.session.id); clearCookie(c.res); return { ok: true }; });
  r.get('/api/auth/me', {}, (c) => mePayload(c));

  r.post('/api/auth/forgot', { auth: false, rl: ['forgot', 5, 600000] }, async (c) => {
    const u = get('SELECT * FROM users WHERE email=?', normEmail(c.body.email));
    if (u) await sendToken(u, 'reset', 1, 'reset', 'Reset your DataFlow Pro password', 'Use this link to choose a new password:');
    return { ok: true, emailEnabled: cfg.smtp.enabled };
  });
  r.post('/api/auth/reset', { auth: false, rl: ['reset', 10, 600000] }, async (c) => {
    const t = useToken(c.body.token, 'reset');
    const u = get('SELECT * FROM users WHERE id=?', t.user_id);
    const err = checkPassword(c.body.password, u.email);
    if (err) throw new HttpError(422, 'validation_failed', err, { fields: { password: err } });
    const hash = await hashPassword(String(c.body.password));
    tx(() => {
      run('UPDATE users SET pass_hash=?, failed_logins=0, locked_until=0, email_verified=1 WHERE id=?', hash, u.id);
      run('UPDATE tokens SET used_at=? WHERE token_hash=?', now(), t.token_hash);
      run('DELETE FROM sessions WHERE user_id=?', u.id);
    });
    return { ok: true };
  });

  r.post('/api/auth/password', { rl: ['pw', 10, 600000] }, async (c) => {
    const u = get('SELECT * FROM users WHERE id=?', c.user.id);
    if (!(await verifyPassword(String(c.body.current || ''), u.pass_hash))) throw new HttpError(422, 'validation_failed', 'Current password is incorrect', { fields: { current: 'Current password is incorrect' } });
    const err = checkPassword(c.body.next, u.email);
    if (err) throw new HttpError(422, 'validation_failed', err, { fields: { next: err } });
    const hash = await hashPassword(String(c.body.next));
    tx(() => { run('UPDATE users SET pass_hash=? WHERE id=?', hash, u.id); run('DELETE FROM sessions WHERE user_id=? AND id<>?', u.id, c.session.id); });
    if (c.ws) logActivity(c.ws.id, c.actor, 'Security', 'Password changed', 'Other sessions were signed out');
    return { ok: true };
  });

  r.patch('/api/auth/profile', {}, (c) => {
    const sets = [], vals = [];
    if (c.body.name !== undefined) {
      const n = String(c.body.name).trim().replace(/\s+/g, ' ');
      if (n.length < 2 || n.length > 80) throw new HttpError(422, 'validation_failed', 'Enter your full name', { fields: { name: 'Enter your full name (2 to 80 characters)' } });
      sets.push('name=?'); vals.push(n);
    }
    if (c.body.prefs) { const prefs = { ...c.user.prefs, ...publicPrefs(c.body.prefs) }; if (prefs.notifications && c.body.prefs.notifications) prefs.notifications = { ...(c.user.prefs.notifications || {}), ...publicPrefs(c.body.prefs).notifications }; sets.push('prefs=?'); vals.push(JSON.stringify(prefs)); }
    if (sets.length) run(`UPDATE users SET ${sets.join(',')} WHERE id=?`, ...vals, c.user.id);
    return mePayload(authenticate(c.req));
  });

  r.get('/api/auth/sessions', {}, (c) => ({
    sessions: all('SELECT id,created_at,last_seen_at,ip,ua FROM sessions WHERE user_id=? ORDER BY last_seen_at DESC', c.user.id).map((s) => ({ id: s.id.slice(0, 16), current: s.id === c.session.id, created_at: s.created_at, last_seen_at: s.last_seen_at, ip: s.ip, ua: s.ua })),
  }));
  r.delete('/api/auth/sessions/others', {}, (c) => ({ revoked: run('DELETE FROM sessions WHERE user_id=? AND id<>?', c.user.id, c.session.id).changes }));
  r.delete('/api/auth/sessions/:id', {}, (c) => {
    const row = all('SELECT id FROM sessions WHERE user_id=?', c.user.id).find((s) => s.id.slice(0, 16) === c.params.id);
    if (row) run('DELETE FROM sessions WHERE id=?', row.id);
    return { ok: true };
  });

  /* two-factor authentication (TOTP) */
  r.post('/api/auth/2fa/setup', {}, (c) => {
    if (c.user.totp_enabled) throw bad('Two-factor authentication is already on', 'already_enabled');
    const secret = crypto.randomBytes(20);
    run('UPDATE users SET totp_secret=? WHERE id=?', encrypt(secret.toString('base64')), c.user.id);
    const b32 = base32Encode(secret);
    return { secret: b32, otpauth: `otpauth://totp/DataFlow%20Pro:${encodeURIComponent(c.user.email)}?secret=${b32}&issuer=DataFlow%20Pro` };
  });
  r.post('/api/auth/2fa/enable', { rl: ['2fa', 10, 600000] }, (c) => {
    const u = get('SELECT totp_secret,totp_enabled FROM users WHERE id=?', c.user.id);
    if (!u.totp_secret || u.totp_enabled) throw bad('Start setup first', 'not_started');
    if (!verifyTotp(Buffer.from(decrypt(u.totp_secret), 'base64'), c.body.code)) throw new HttpError(422, 'validation_failed', 'That code is not correct', { fields: { code: 'That code is not correct. Check the time on your phone and try again' } });
    const codes = recoveryCodes();
    run('UPDATE users SET totp_enabled=1, recovery_codes=? WHERE id=?', JSON.stringify(codes.map((x) => sha256(x))), c.user.id);
    if (c.ws) logActivity(c.ws.id, c.actor, 'Security', 'Two-factor authentication enabled', c.user.name);
    return { ok: true, recoveryCodes: codes };
  });
  r.post('/api/auth/2fa/disable', { rl: ['2fa', 10, 600000] }, async (c) => {
    const u = get('SELECT * FROM users WHERE id=?', c.user.id);
    if (!u.totp_enabled) return { ok: true };
    if (!(await verifyPassword(String(c.body.password || ''), u.pass_hash))) throw new HttpError(422, 'validation_failed', 'Password is incorrect', { fields: { password: 'Password is incorrect' } });
    if (!verifyTotp(Buffer.from(decrypt(u.totp_secret), 'base64'), c.body.code)) throw new HttpError(422, 'validation_failed', 'That code is not correct', { fields: { code: 'That code is not correct' } });
    run("UPDATE users SET totp_enabled=0, totp_secret=NULL, recovery_codes='[]' WHERE id=?", u.id);
    if (c.ws) logActivity(c.ws.id, c.actor, 'Security', 'Two-factor authentication disabled', c.user.name);
    return { ok: true };
  });
}

export { can };
