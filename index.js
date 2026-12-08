import http from 'node:http';
import { cfg } from './config.js';
import { migrate } from './db.js';
import { Router, readBody, sendJson, securityHeaders, serveStatic } from './http.js';
import { HttpError, now } from './util.js';
import { authenticate, rateLimit, registerAuthRoutes } from './auth.js';
import { can } from './perm.js';
import { registerRecordRoutes } from './records.js';
import { registerTeamRoutes } from './team.js';
import { registerIntegrationRoutes, wireIntegrationListeners } from './integrations.js';
import { startWorker, stopWorker } from './jobs.js';
import { registerCleanerRoutes } from './cleaner.js';
import { registerAutomationRoutes, wireAutomations, startAutomationScheduler, stopAutomationScheduler } from './automations.js';
import { wireNotifications, startDigestScheduler, stopDigestScheduler } from './notify.js';
import { registerBackupRoutes, startBackupScheduler, stopBackupScheduler } from './backup.js';
import { closeAllClients } from './events.js';
import { safeEqual } from './crypto.js';

const router = new Router();
const MODULES = [registerAuthRoutes, registerRecordRoutes, registerTeamRoutes, registerIntegrationRoutes, registerCleanerRoutes, registerAutomationRoutes, registerBackupRoutes];
let extra = [];
export const addRoutes = (fn) => extra.push(fn);

function clientIp(req) {
  if (cfg.trustProxy) { const x = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim(); if (x) return x; }
  return req.socket.remoteAddress || '';
}

function originOk(req) {
  const o = req.headers.origin;
  if (!o) return true; // same-origin navigations and non-browser clients don't send Origin
  try { const u = new URL(o); return u.host === req.headers.host || u.origin === new URL(cfg.baseUrl).origin; } catch { return false; }
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  req.ip = clientIp(req);
  securityHeaders(res);
  if (!url.pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method_not_allowed', message: 'Method not allowed' });
    return serveStatic(req, res, url.pathname);
  }
  try {
    const m = router.match(req.method, url.pathname);
    if (!m) throw new HttpError(404, 'not_found', 'Not found');
    const { route, params } = m, opts = route.opts;
    const mutating = req.method !== 'GET' && req.method !== 'HEAD';
    if (mutating && !originOk(req)) throw new HttpError(403, 'bad_origin', 'Cross-site request blocked');
    rateLimit(`api:${req.ip}`, 600, 60000);
    if (opts.rl) rateLimit(`${opts.rl[0]}:${req.ip}`, opts.rl[1], opts.rl[2]);
    const c = { req, res, params, query: Object.fromEntries(url.searchParams), body: {}, status: 200 };
    if (opts.auth !== false) {
      const a = authenticate(req);
      if (!a) throw new HttpError(401, 'unauthenticated', 'Please sign in');
      if (mutating && !safeEqual(String(req.headers['x-csrf-token'] || ''), a.csrf)) throw new HttpError(403, 'bad_csrf', 'Session expired. Reload the page.');
      Object.assign(c, a, { actor: { id: a.user.id, name: a.user.name } });
      if (!opts.noWs && !a.ws) throw new HttpError(403, 'no_workspace', 'You are not part of a workspace');
      if (opts.perm && !can(a.role, opts.perm)) throw new HttpError(403, 'forbidden', "Your role doesn't allow this action");
    }
    if (mutating) {
      const raw = await readBody(req, opts.bodyLimit || 1024 * 1024);
      if (raw.length) { try { c.body = JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'bad_json', 'Request body must be valid JSON'); } }
      if (!c.body || typeof c.body !== 'object' || Array.isArray(c.body)) c.body = {};
    }
    const out = await route.handler(c);
    if (c.handled) return;
    if (c.raw) {
      res.writeHead(200, { 'Content-Type': c.raw.type, 'Content-Disposition': `attachment; filename="${c.raw.filename}"`, 'Cache-Control': 'no-store' });
      return res.end(c.raw.body);
    }
    sendJson(res, c.status, out ?? { ok: true });
  } catch (e) {
    if (res.headersSent) return res.end();
    if (e instanceof HttpError) return sendJson(res, e.status, { error: e.code, message: e.message, ...(e.extra || {}) });
    console.error('[error]', req.method, req.url, e);
    sendJson(res, 500, { error: 'server_error', message: 'Something went wrong on our side. Please try again.' });
  }
}

let server;
export async function start({ port = cfg.port, host = cfg.host || '0.0.0.0' } = {}) {
  migrate();
  for (const f of [...MODULES, ...extra]) f(router);
  wireIntegrationListeners();
  wireAutomations();
  wireNotifications();
  if (cfg.workers) { startWorker(); startAutomationScheduler(); startBackupScheduler(); startDigestScheduler(); }
  server = http.createServer((req, res) => { handle(req, res); });
  server.requestTimeout = 60000;
  await new Promise((ok) => server.listen(port, host, ok));
  return { server, port: server.address().port };
}
export async function stop() {
  stopWorker(); stopAutomationScheduler(); stopBackupScheduler(); stopDigestScheduler();
  closeAllClients();
  await new Promise((ok) => (server ? server.close(ok) : ok()));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  start().then(({ port }) => console.log(`DataFlow Pro listening on :${port} (${cfg.prod ? 'production' : 'development'})`));
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await stop(); process.exit(0); });
}
void now;
