import { EventEmitter } from 'node:events';
import { all, run } from './db.js';
import { now } from './util.js';

/** Domain event bus. Integrations (webhooks, Slack, Sheets, automations) subscribe with bus.on('domain', fn). */
export const bus = new EventEmitter();
bus.setMaxListeners(50);
export function publish(wsId, type, data, ctx = {}) {
  setImmediate(() => { try { bus.emit('domain', { wsId, type, data, ctx }); } catch (e) { console.error('[events] listener error', e); } });
}

/** Server-sent events to browsers, grouped by workspace. */
const clients = new Map();
export function sseConnect(req, res, wsId, userId) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  const c = { res, userId };
  if (!clients.has(wsId)) clients.set(wsId, new Set());
  clients.get(wsId).add(c);
  broadcast(wsId, 'presence', { online: presence(wsId) });
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 25000);
  req.on('close', () => {
    clearInterval(ping);
    clients.get(wsId)?.delete(c);
    broadcast(wsId, 'presence', { online: presence(wsId) });
  });
}
export function broadcast(wsId, type, data) {
  const set = clients.get(wsId); if (!set) return;
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of set) { try { c.res.write(msg); } catch { /* closed */ } }
}
export const presence = (wsId) => [...new Set([...(clients.get(wsId) || [])].map((c) => c.userId))];
export function closeAllClients() { for (const set of clients.values()) for (const c of set) { try { c.res.end(); } catch { /* ignore */ } } clients.clear(); }

/** Writes an audit/activity row and pushes it to connected browsers. actor = {id?, name}. */
export function logActivity(wsId, actor, type, title, detail = '') {
  const row = { workspace_id: wsId, user_id: actor?.id || null, actor: actor?.name || 'System', type, title, detail, created_at: now() };
  const r = run('INSERT INTO activity (workspace_id,user_id,actor,type,title,detail,created_at) VALUES (?,?,?,?,?,?,?)', wsId, row.user_id, row.actor, type, title, detail, row.created_at);
  broadcast(wsId, 'activity', { id: r.id, ...row });
  return r.id;
}
export const listActivity = (wsId, { type, since, limit = 200 } = {}) =>
  all(`SELECT id,user_id,actor,type,title,detail,created_at FROM activity WHERE workspace_id=? ${type ? 'AND type=?' : ''} ${since ? 'AND created_at>=?' : ''} ORDER BY id DESC LIMIT ?`,
    ...[wsId, type, since].filter((x) => x !== undefined), Math.min(limit, 500));
