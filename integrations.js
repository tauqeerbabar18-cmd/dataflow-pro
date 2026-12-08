import crypto from 'node:crypto';
import { cfg } from './config.js';
import { get, all, run } from './db.js';
import { HttpError, bad, notFound, now, rid, parseJson, csvCell } from './util.js';
import { encrypt, decrypt } from './crypto.js';
import { bus, logActivity, broadcast } from './events.js';
import { registerJob, enqueue } from './jobs.js';
import { safeRequest, urlIsAllowedShape } from './http.js';
import { listRecords, importRows, updateRecord, getRecord } from './records.js';
import { cleanRecord } from './util.js';
import { memberIdSet } from './workspace.js';

export const WEBHOOK_EVENTS = ['record.created', 'record.updated', 'record.status_changed', 'record.deleted', 'import.completed', 'cleaner.applied', 'member.joined', 'automation.failed', 'backup.completed'];
export const SLACK_EVENTS = ['record.flagged', 'record.created', 'import.completed', 'cleaner.applied', 'member.joined', 'automation.failed'];

/* =================== Webhooks =================== */
const sign = (secret, ts, body) => 'v1=' + crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
const whPublic = (w) => ({ id: w.id, name: w.name, url: w.url, events: parseJson(w.events, []), enabled: !!w.enabled, created_at: w.created_at,
  last: get('SELECT status,created_at,response_code FROM webhook_deliveries WHERE webhook_id=? ORDER BY created_at DESC LIMIT 1', w.id) || null });

async function postWebhook(w, delivery) {
  const body = delivery.payload, ts = Math.floor(Date.now() / 1000);
  return safeRequest(w.url, { method: 'POST', timeout: 10000, body, headers: {
    'Content-Type': 'application/json', 'User-Agent': 'DataFlowPro-Webhooks/1.0', 'X-DataFlow-Event': delivery.event, 'X-DataFlow-Delivery': delivery.id,
    'X-DataFlow-Timestamp': String(ts), 'X-DataFlow-Signature': sign(decrypt(w.secret_enc), ts, body) } });
}

registerJob('webhook.deliver', async ({ id }) => {
  const d = get('SELECT * FROM webhook_deliveries WHERE id=?', id), w = d && get('SELECT * FROM webhooks WHERE id=?', d.webhook_id);
  if (!d || !w) return;
  let res, err;
  try { res = await postWebhook(w, d); } catch (e) { err = e.message; }
  const ok = res && res.status >= 200 && res.status < 300;
  run('UPDATE webhook_deliveries SET attempts=attempts+1, status=?, response_code=?, response_body=?, error=?, delivered_at=? WHERE id=?', ok ? 'success' : 'pending', res?.status ?? null, res?.body?.slice(0, 500) ?? null, ok ? null : (err || `HTTP ${res.status}`), ok ? now() : null, id);
  if (!ok) { const e = new Error(err || `Endpoint returned HTTP ${res.status}`); if (d.attempts + 1 >= 6) run("UPDATE webhook_deliveries SET status='failed' WHERE id=?", id); throw e; }
}, { backoff: [30000, 120000, 600000, 3600000, 21600000] });

function queueWebhooks({ wsId, type, data }) {
  for (const w of all('SELECT * FROM webhooks WHERE workspace_id=? AND enabled=1', wsId)) {
    const ev = parseJson(w.events, []);
    if (!ev.includes(type) && !ev.includes('*')) continue;
    const id = rid(12);
    run('INSERT INTO webhook_deliveries (id,webhook_id,workspace_id,event,payload,created_at) VALUES (?,?,?,?,?,?)', id, w.id, wsId, type, JSON.stringify({ id, event: type, created_at: new Date().toISOString(), workspace_id: wsId, data }), now());
    enqueue('webhook.deliver', { id }, { maxAttempts: 6 });
  }
}

function cleanWebhook(b, partial) {
  const f = {}, out = {};
  if (!partial || 'url' in b) { const u = String(b.url || '').trim(); if (!urlIsAllowedShape(u)) f.url = 'Enter a valid https:// URL'; out.url = u; }
  if (!partial || 'name' in b) out.name = String(b.name || '').trim().slice(0, 80);
  if (!partial || 'events' in b) {
    const ev = Array.isArray(b.events) ? b.events.filter((e) => WEBHOOK_EVENTS.includes(e)) : [];
    if (!ev.length) f.events = 'Choose at least one event'; out.events = ev;
  }
  if ('enabled' in b) out.enabled = b.enabled ? 1 : 0;
  if (Object.keys(f).length) throw new HttpError(422, 'validation_failed', 'Please fix the highlighted fields', { fields: f });
  return out;
}

/* =================== Slack =================== */
const SLACK_RE = /^https:\/\/hooks\.slack\.com\/(services|workflows|triggers)\/[A-Za-z0-9/_-]+$/;
const getInt = (wsId, kind) => { const r = get('SELECT config FROM integrations WHERE workspace_id=? AND kind=?', wsId, kind); return r ? parseJson(r.config, {}) : null; };
const setInt = (wsId, kind, cfgObj) => run('INSERT INTO integrations (workspace_id,kind,config,updated_at) VALUES (?,?,?,?) ON CONFLICT(workspace_id,kind) DO UPDATE SET config=excluded.config, updated_at=excluded.updated_at', wsId, kind, JSON.stringify(cfgObj), now());

async function slackPost(url, text) {
  const r = await safeRequest(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
  if (r.status !== 200) throw new Error(`Slack responded ${r.status}: ${r.body.slice(0, 100)}`);
}
registerJob('slack.send', async ({ wsId, text }) => {
  const c = getInt(wsId, 'slack'); if (!c?.url_enc) return;
  await slackPost(decrypt(c.url_enc), text);
}, { backoff: [15000, 60000, 300000] });
export function sendSlack(wsId, text) { if (getInt(wsId, 'slack')) enqueue('slack.send', { wsId, text: String(text).slice(0, 3000) }, { maxAttempts: 4 }); }

function slackMessage({ type, data }) {
  const rec = data.record;
  switch (type) {
    case 'record.status_changed': return data.to === 'Flagged' ? ['record.flagged', `:warning: Record *${rec.id}* (${rec.name || rec.email || 'unnamed'}) was flagged.`] : null;
    case 'record.created': return ['record.created', `:new: Record *${rec.id}* created: ${rec.name || rec.email || 'unnamed'}`];
    case 'import.completed': return ['import.completed', `:inbox_tray: Import finished (${data.file}): ${data.created} created, ${data.updated} updated, ${data.skipped} skipped, ${data.invalid} invalid.`];
    case 'cleaner.applied': return ['cleaner.applied', `:sparkles: AI cleaner applied ${data.applied} fix(es).`];
    case 'member.joined': return ['member.joined', `:wave: ${data.member.name} joined the workspace as ${data.member.role}.`];
    case 'automation.failed': return ['automation.failed', `:x: Automation "${data.name}" failed: ${data.error}`];
    default: return null;
  }
}

/* =================== Google Sheets =================== */
const SHEET_HEAD = ['ID', 'Name', 'Email', 'Phone', 'Company', 'Category', 'Status', 'Notes'];
const tokenCache = new Map();
async function gjson(res) { const t = await res.text(); try { return JSON.parse(t); } catch { return { raw: t }; } }

async function accessToken(wsId) {
  const c = getInt(wsId, 'google'); if (!c?.refresh_enc) throw Object.assign(new Error('Google is not connected'), { permanent: true });
  const hit = tokenCache.get(wsId); if (hit && hit.exp > now() + 30000) return hit.token;
  const res = await fetch(cfg.google.tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: cfg.google.clientId, client_secret: cfg.google.clientSecret, refresh_token: decrypt(c.refresh_enc), grant_type: 'refresh_token' }) });
  const j = await gjson(res);
  if (!res.ok) {
    if (j.error === 'invalid_grant') { setInt(wsId, 'google', { ...c, error: 'Google access was revoked. Reconnect to continue syncing.' }); throw Object.assign(new Error('Google access was revoked'), { permanent: true }); }
    throw new Error(`Google token error: ${j.error_description || j.error || res.status}`);
  }
  tokenCache.set(wsId, { token: j.access_token, exp: now() + (j.expires_in || 3600) * 1000 });
  return j.access_token;
}
async function gapi(wsId, method, path, body) {
  const token = await accessToken(wsId);
  const res = await fetch(cfg.google.sheetsBase + path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await gjson(res);
  if (!res.ok) throw Object.assign(new Error(`Google Sheets: ${j.error?.message || res.status}`), { status: res.status, permanent: res.status === 403 || res.status === 404 });
  return j;
}
const range = (sheet, a) => encodeURIComponent(`'${String(sheet).replace(/'/g, "''")}'!${a}`);

async function pushSheet(wsId) {
  const c = getInt(wsId, 'google'); if (!c?.sheetId) throw Object.assign(new Error('Choose a spreadsheet first'), { permanent: true });
  const { records } = listRecords(wsId, { limit: 5000, sort: 'id', dir: 'asc' });
  const values = [SHEET_HEAD, ...records.map((r) => [r.id, r.name, r.email, r.phone, r.company, r.category, r.status, r.notes])];
  await gapi(wsId, 'POST', `/v4/spreadsheets/${c.sheetId}/values/${range(c.sheetName, 'A:Z')}:clear`, {});
  await gapi(wsId, 'PUT', `/v4/spreadsheets/${c.sheetId}/values/${range(c.sheetName, 'A1')}?valueInputOption=RAW`, { range: `'${c.sheetName}'!A1`, majorDimension: 'ROWS', values });
  setInt(wsId, 'google', { ...getInt(wsId, 'google'), lastSync: now(), lastDirection: 'push', lastCount: records.length, error: null });
  return records.length;
}
registerJob('sheets.push', async ({ wsId }) => { await pushSheet(wsId); broadcast(wsId, 'integrations', {}); }, { backoff: [30000, 120000, 600000] });

async function pullSheet(wsId, actor, mode) {
  const c = getInt(wsId, 'google'); if (!c?.sheetId) throw bad('Choose a spreadsheet first');
  const j = await gapi(wsId, 'GET', `/v4/spreadsheets/${c.sheetId}/values/${range(c.sheetName, 'A:Z')}`);
  const [head = [], ...rows] = j.values || [];
  const idx = {}; head.forEach((h, i) => { idx[String(h).trim().toLowerCase()] = i; });
  if (idx.name === undefined && idx.email === undefined) throw bad('The first row must have column headers like Name, Email, Phone, Company');
  const members = memberIdSet(wsId); let updated = 0; const fresh = [];
  for (const row of rows) {
    const obj = {}; for (const f of ['name', 'email', 'phone', 'company', 'category', 'status', 'notes']) if (idx[f] !== undefined && row[idx[f]] !== undefined && row[idx[f]] !== '') obj[f] = row[idx[f]];
    const id = idx.id !== undefined ? String(row[idx.id] || '').trim() : '';
    if (id && getRecord(wsId, id)) {
      try { const patch = cleanRecord(obj, { partial: true, memberIds: members, lenient: true }); const r = updateRecord(wsId, id, patch, { actor, source: 'sheets', ctx: { fromSheets: true } }); if (Object.keys(r.changes).length) updated++; } catch { /* skip invalid row */ }
    } else fresh.push(obj);
  }
  const imp = fresh.length ? importRows(wsId, fresh, { mode, file: 'Google Sheets', actor, source: 'sheets' }) : { created: 0, skipped: 0, invalid: 0, updated: 0 };
  setInt(wsId, 'google', { ...getInt(wsId, 'google'), lastSync: now(), lastDirection: 'pull', lastCount: rows.length, error: null });
  return { rows: rows.length, created: imp.created, updated: updated + imp.updated, skipped: imp.skipped, invalid: imp.invalid };
}

const gPublic = (wsId) => {
  const c = getInt(wsId, 'google');
  return { available: cfg.google.enabled, connected: !!c?.refresh_enc, email: c?.email || null, sheet: c?.sheetId ? { id: c.sheetId, url: c.sheetUrl, title: c.sheetTitle, tab: c.sheetName } : null, autosync: !!c?.autosync, lastSync: c?.lastSync || null, lastDirection: c?.lastDirection || null, lastCount: c?.lastCount ?? null, error: c?.error || null };
};

export function registerIntegrationRoutes(r) {
  /* ---- webhooks ---- */
  r.get('/api/webhooks', { perm: 'integrations.manage' }, (c) => ({ webhooks: all('SELECT * FROM webhooks WHERE workspace_id=? ORDER BY created_at', c.ws.id).map(whPublic), events: WEBHOOK_EVENTS }));
  r.post('/api/webhooks', { perm: 'integrations.manage' }, (c) => {
    if (get('SELECT COUNT(*) n FROM webhooks WHERE workspace_id=?', c.ws.id).n >= 20) throw bad('You can have up to 20 webhooks');
    const w = cleanWebhook(c.body, false), id = rid(10), secret = 'whsec_' + rid(24);
    run('INSERT INTO webhooks (id,workspace_id,name,url,secret_enc,events,enabled,created_at) VALUES (?,?,?,?,?,?,1,?)', id, c.ws.id, w.name || new URL(w.url).host, w.url, encrypt(secret), JSON.stringify(w.events), now());
    logActivity(c.ws.id, c.actor, 'Integration', 'Webhook added', w.url);
    c.status = 201; return { webhook: whPublic(get('SELECT * FROM webhooks WHERE id=?', id)), secret };
  });
  const own = (c) => get('SELECT * FROM webhooks WHERE id=? AND workspace_id=?', c.params.id, c.ws.id) || (() => { throw notFound('Webhook not found'); })();
  r.patch('/api/webhooks/:id', { perm: 'integrations.manage' }, (c) => {
    own(c); const w = cleanWebhook(c.body, true), sets = [], vals = [];
    for (const k of ['name', 'url', 'enabled']) if (k in w) { sets.push(`${k}=?`); vals.push(w[k]); }
    if ('events' in w) { sets.push('events=?'); vals.push(JSON.stringify(w.events)); }
    if (sets.length) run(`UPDATE webhooks SET ${sets.join(',')} WHERE id=?`, ...vals, c.params.id);
    return { webhook: whPublic(get('SELECT * FROM webhooks WHERE id=?', c.params.id)) };
  });
  r.delete('/api/webhooks/:id', { perm: 'integrations.manage' }, (c) => { own(c); run('DELETE FROM webhooks WHERE id=?', c.params.id); logActivity(c.ws.id, c.actor, 'Integration', 'Webhook removed', ''); return { ok: true }; });
  r.post('/api/webhooks/:id/rotate', { perm: 'integrations.manage' }, (c) => { own(c); const secret = 'whsec_' + rid(24); run('UPDATE webhooks SET secret_enc=? WHERE id=?', encrypt(secret), c.params.id); return { secret }; });
  r.post('/api/webhooks/:id/test', { perm: 'integrations.manage', rl: ['whtest', 20, 60000] }, async (c) => {
    const w = own(c), id = rid(12);
    const payload = JSON.stringify({ id, event: 'webhook.test', created_at: new Date().toISOString(), workspace_id: c.ws.id, data: { message: 'Test event from DataFlow Pro' } });
    let res, error;
    try { res = await postWebhook(w, { id, event: 'webhook.test', payload }); } catch (e) { error = e.message; }
    const ok = !!res && res.status >= 200 && res.status < 300;
    run('INSERT INTO webhook_deliveries (id,webhook_id,workspace_id,event,payload,status,attempts,response_code,response_body,error,created_at,delivered_at) VALUES (?,?,?,?,?,?,1,?,?,?,?,?)', id, w.id, c.ws.id, 'webhook.test', payload, ok ? 'success' : 'failed', res?.status ?? null, res?.body?.slice(0, 500) ?? null, ok ? null : (error || `HTTP ${res.status}`), now(), ok ? now() : null);
    return { ok, status: res?.status ?? null, error: ok ? null : (error || `Endpoint returned HTTP ${res.status}`) };
  });
  r.get('/api/webhooks/:id/deliveries', { perm: 'integrations.manage' }, (c) => { own(c); return { deliveries: all('SELECT id,event,status,attempts,response_code,error,created_at,delivered_at FROM webhook_deliveries WHERE webhook_id=? ORDER BY created_at DESC LIMIT 50', c.params.id) }; });
  r.post('/api/webhook-deliveries/:id/retry', { perm: 'integrations.manage' }, (c) => {
    const d = get('SELECT * FROM webhook_deliveries WHERE id=? AND workspace_id=?', c.params.id, c.ws.id); if (!d) throw notFound('Delivery not found');
    run("UPDATE webhook_deliveries SET status='pending', attempts=0 WHERE id=?", d.id); enqueue('webhook.deliver', { id: d.id }, { maxAttempts: 6 }); return { ok: true };
  });

  /* ---- slack ---- */
  r.get('/api/integrations/slack', { perm: 'integrations.manage' }, (c) => {
    const s = getInt(c.ws.id, 'slack');
    return { connected: !!s, hint: s?.hint || null, events: s?.events || [], available: SLACK_EVENTS };
  });
  r.post('/api/integrations/slack', { perm: 'integrations.manage', rl: ['slack', 10, 60000] }, async (c) => {
    const url = String(c.body.url || '').trim();
    const events = Array.isArray(c.body.events) ? c.body.events.filter((e) => SLACK_EVENTS.includes(e)) : SLACK_EVENTS.slice(0, 4);
    if (!SLACK_RE.test(url) && !(cfg.allowPrivateWebhooks && urlIsAllowedShape(url))) throw new HttpError(422, 'validation_failed', 'That is not a Slack webhook URL', { fields: { url: 'Use an Incoming Webhook URL that starts with https://hooks.slack.com/services/' } });
    try { await slackPost(url, ':white_check_mark: DataFlow Pro is now connected to this channel.'); }
    catch (e) { throw new HttpError(422, 'slack_failed', `Slack did not accept the message: ${e.message}`, { fields: { url: 'Slack rejected this webhook. Check that it is active.' } }); }
    setInt(c.ws.id, 'slack', { url_enc: encrypt(url), hint: '…' + url.slice(-6), events });
    logActivity(c.ws.id, c.actor, 'Integration', 'Slack connected', '');
    return { connected: true, hint: '…' + url.slice(-6), events };
  });
  r.patch('/api/integrations/slack', { perm: 'integrations.manage' }, (c) => {
    const s = getInt(c.ws.id, 'slack'); if (!s) throw notFound('Slack is not connected');
    setInt(c.ws.id, 'slack', { ...s, events: (Array.isArray(c.body.events) ? c.body.events : []).filter((e) => SLACK_EVENTS.includes(e)) });
    return { ok: true };
  });
  r.post('/api/integrations/slack/test', { perm: 'integrations.manage', rl: ['slack', 10, 60000] }, async (c) => {
    const s = getInt(c.ws.id, 'slack'); if (!s) throw notFound('Slack is not connected');
    try { await slackPost(decrypt(s.url_enc), `Test message from DataFlow Pro, sent by ${c.user.name}.`); return { ok: true }; }
    catch (e) { throw new HttpError(502, 'slack_failed', e.message); }
  });
  r.delete('/api/integrations/slack', { perm: 'integrations.manage' }, (c) => { run("DELETE FROM integrations WHERE workspace_id=? AND kind='slack'", c.ws.id); logActivity(c.ws.id, c.actor, 'Integration', 'Slack disconnected', ''); return { ok: true }; });

  /* ---- google sheets ---- */
  r.get('/api/integrations/google', { perm: 'integrations.manage' }, (c) => gPublic(c.ws.id));
  r.post('/api/integrations/google/connect', { perm: 'integrations.manage' }, (c) => {
    if (!cfg.google.enabled) throw new HttpError(503, 'google_not_configured', 'Google is not configured on this server. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.');
    const state = rid(24);
    run('INSERT INTO oauth_states (state,workspace_id,user_id,expires_at) VALUES (?,?,?,?)', state, c.ws.id, c.user.id, now() + 10 * 60000);
    const q = new URLSearchParams({ client_id: cfg.google.clientId, redirect_uri: cfg.google.redirectUri, response_type: 'code', scope: 'openid email https://www.googleapis.com/auth/spreadsheets', access_type: 'offline', prompt: 'consent', state });
    return { url: `${cfg.google.authBase}?${q}` };
  });
  r.get('/api/integrations/google/callback', { auth: false }, async (c) => {
    const back = (q) => { c.res.writeHead(302, { Location: `/#integrations?${q}` }); c.res.end(); c.handled = true; };
    const st = get('SELECT * FROM oauth_states WHERE state=?', String(c.query.state || ''));
    if (st) run('DELETE FROM oauth_states WHERE state=?', st.state);
    if (!st || st.expires_at < now()) return back('google=expired');
    if (c.query.error || !c.query.code) return back('google=denied');
    const res = await fetch(cfg.google.tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: c.query.code, client_id: cfg.google.clientId, client_secret: cfg.google.clientSecret, redirect_uri: cfg.google.redirectUri, grant_type: 'authorization_code' }) });
    const j = await gjson(res);
    if (!res.ok || !j.refresh_token) return back('google=failed');
    let email = null; try { email = JSON.parse(Buffer.from(j.id_token.split('.')[1], 'base64url').toString()).email; } catch { /* optional */ }
    const prev = getInt(st.workspace_id, 'google') || {};
    setInt(st.workspace_id, 'google', { ...prev, refresh_enc: encrypt(j.refresh_token), email, error: null });
    tokenCache.delete(st.workspace_id);
    logActivity(st.workspace_id, { id: st.user_id, name: get('SELECT name FROM users WHERE id=?', st.user_id)?.name }, 'Integration', 'Google account connected', email || '');
    back('google=connected');
  });
  r.post('/api/integrations/google/spreadsheet', { perm: 'integrations.manage' }, async (c) => {
    const cur = getInt(c.ws.id, 'google'); if (!cur?.refresh_enc) throw bad('Connect your Google account first');
    let sheet;
    if (c.body.mode === 'existing') {
      const m = String(c.body.id || '').match(/\/d\/([A-Za-z0-9_-]+)/) || String(c.body.id || '').match(/^([A-Za-z0-9_-]{20,})$/);
      if (!m) throw new HttpError(422, 'validation_failed', 'Paste the spreadsheet URL', { fields: { id: 'Paste a Google Sheets URL' } });
      try { sheet = await gapi(c.ws.id, 'GET', `/v4/spreadsheets/${m[1]}?fields=spreadsheetId,spreadsheetUrl,properties.title,sheets.properties.title`); }
      catch (e) { throw new HttpError(422, 'sheet_unreachable', `Could not open that spreadsheet: ${e.message}`, { fields: { id: 'No access to this spreadsheet' } }); }
    } else {
      sheet = await gapi(c.ws.id, 'POST', '/v4/spreadsheets', { properties: { title: `DataFlow Pro - ${c.ws.name}` }, sheets: [{ properties: { title: 'Records' } }] });
    }
    setInt(c.ws.id, 'google', { ...getInt(c.ws.id, 'google'), sheetId: sheet.spreadsheetId, sheetUrl: sheet.spreadsheetUrl, sheetTitle: sheet.properties?.title, sheetName: sheet.sheets?.[0]?.properties?.title || 'Records' });
    logActivity(c.ws.id, c.actor, 'Integration', 'Spreadsheet linked', sheet.properties?.title || '');
    return gPublic(c.ws.id);
  });
  r.post('/api/integrations/google/push', { perm: 'integrations.manage', rl: ['gsync', 10, 60000] }, async (c) => {
    try { const n = await pushSheet(c.ws.id); logActivity(c.ws.id, c.actor, 'Integration', 'Pushed to Google Sheets', `${n} record(s)`); return { count: n }; }
    catch (e) { throw new HttpError(502, 'google_failed', e.message); }
  });
  r.post('/api/integrations/google/pull', { perm: 'import', rl: ['gsync', 10, 60000] }, async (c) => {
    try { const s = await pullSheet(c.ws.id, c.actor, ['skip', 'overwrite', 'all'].includes(c.body.mode) ? c.body.mode : 'skip'); logActivity(c.ws.id, c.actor, 'Integration', 'Pulled from Google Sheets', `${s.created} new, ${s.updated} updated`); return s; }
    catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(502, 'google_failed', e.message); }
  });
  r.patch('/api/integrations/google', { perm: 'integrations.manage' }, (c) => { const g = getInt(c.ws.id, 'google'); if (!g) throw notFound('Not connected'); setInt(c.ws.id, 'google', { ...g, autosync: !!c.body.autosync }); return gPublic(c.ws.id); });
  r.delete('/api/integrations/google', { perm: 'integrations.manage' }, async (c) => {
    const g = getInt(c.ws.id, 'google');
    if (g?.refresh_enc && cfg.google.enabled) { try { await fetch(`${cfg.google.revokeUrl}?token=${encodeURIComponent(decrypt(g.refresh_enc))}`, { method: 'POST' }); } catch { /* best effort */ } }
    run("DELETE FROM integrations WHERE workspace_id=? AND kind='google'", c.ws.id); tokenCache.delete(c.ws.id);
    logActivity(c.ws.id, c.actor, 'Integration', 'Google disconnected', '');
    return { ok: true };
  });
}

let wired = false;
export function wireIntegrationListeners() {
  if (wired) return; wired = true;
  bus.on('domain', (ev) => {
    try {
      queueWebhooks(ev);
      const m = slackMessage(ev);
      if (m) { const s = getInt(ev.wsId, 'slack'); if (s?.events?.includes(m[0])) sendSlack(ev.wsId, m[1]); }
      const g = getInt(ev.wsId, 'google');
      if (g?.autosync && g.sheetId && !ev.ctx?.fromSheets && ev.ctx?.source !== 'sheets' && /^(record\.(created|updated|deleted)|import\.completed|cleaner\.applied)$/.test(ev.type))
        enqueue('sheets.push', { wsId: ev.wsId }, { runAt: now() + 5000, dedupe: `sheets:${ev.wsId}`, maxAttempts: 4 });
    } catch (e) { console.error('[integrations] listener', e); }
  });
}
void csvCell;
