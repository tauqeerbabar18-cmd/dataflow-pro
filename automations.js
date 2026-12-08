import { cfg } from './config.js';
import { get, all, run } from './db.js';
import { HttpError, bad, notFound, now, rid, parseJson, template, STATUSES, CATEGORIES, emailOk } from './util.js';
import { bus, logActivity, publish } from './events.js';
import { registerJob, enqueue } from './jobs.js';
import { safeRequest, urlIsAllowedShape } from './http.js';
import { listRecords, updateRecord, getRecord, serialize } from './records.js';
import { sendMail } from './mailer.js';
import { sendSlack } from './integrations.js';
import { analyze } from './cleaner.js';
import { memberIdSet } from './workspace.js';

const TRIGGERS = ['record.created', 'record.updated', 'record.status_changed', 'schedule'];
const ACTIONS = ['assign_owner', 'set_status', 'slack', 'webhook', 'email', 'sheet_sync', 'run_cleaner'];
const MAX_DEPTH = 3;

/* ---------- time helpers (workspace timezone aware) ---------- */
function tzOffsetMs(tz, ts) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(ts).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ts / 1000) * 1000;
}
const localToUtc = (tz, y, mo, d, h, mi) => { const guess = Date.UTC(y, mo, d, h, mi); return guess - tzOffsetMs(tz, guess - tzOffsetMs(tz, guess)); };
export function nextRun(schedule, tz, from = now()) {
  const every = schedule?.every || 'daily', [h, mi] = String(schedule?.time || '09:00').split(':').map(Number);
  if (every === 'hourly') { const d = new Date(from); d.setUTCMinutes(mi || 0, 0, 0); if (d.getTime() <= from) d.setUTCHours(d.getUTCHours() + 1); return d.getTime(); }
  const lp = (ts) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short' }).formatToParts(ts).map((x) => [x.type, x.value]));
  const base = lp(from), WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  for (let i = 0; i < 9; i++) {
    const day = new Date(Date.UTC(+base.year, +base.month - 1, +base.day + i)), ts = localToUtc(tz, day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, mi);
    if (ts <= from) continue;
    if (every === 'weekly' && day.getUTCDay() !== (+schedule.weekday || 1)) continue;
    void WD; return ts;
  }
  return from + 86400000;
}

/* ---------- validation ---------- */
function clean(body, c, partial) {
  const f = {}, out = {};
  if (!partial || 'name' in body) { const n = String(body.name || '').trim(); if (n.length < 2 || n.length > 80) f.name = 'Enter a name (2 to 80 characters)'; out.name = n; }
  if (!partial || 'trigger' in body) {
    const t = body.trigger || {}; const tr = { type: t.type, where: {} };
    if (!TRIGGERS.includes(t.type)) f.trigger = 'Choose a trigger';
    for (const k of ['status', 'category']) if (t.where?.[k]) { if ((k === 'status' ? STATUSES : CATEGORIES).includes(t.where[k])) tr.where[k] = t.where[k]; else f.trigger = `Invalid ${k} filter`; }
    if (t.where?.owner === 'none' || (t.where?.owner && memberIdSet(c.ws.id).has(t.where.owner))) tr.where.owner = t.where.owner;
    if (t.type === 'record.status_changed' && t.to) { if (STATUSES.includes(t.to)) tr.to = t.to; else f.trigger = 'Invalid status'; }
    if (t.type === 'schedule') {
      const s = t.schedule || {};
      if (!['hourly', 'daily', 'weekly'].includes(s.every)) f.schedule = 'Choose how often';
      else if (s.every !== 'hourly' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time || '')) f.schedule = 'Choose a time';
      else tr.schedule = { every: s.every, time: s.time || '00:00', weekday: s.weekday == null ? 1 : Math.min(Math.max(+s.weekday || 0, 0), 6) };
    }
    out.trigger = tr;
  }
  if (!partial || 'actions' in body) {
    const acts = Array.isArray(body.actions) ? body.actions : [], res = [];
    if (!acts.length || acts.length > 10) f.actions = 'Add between 1 and 10 actions';
    for (const a of acts) {
      if (!ACTIONS.includes(a?.type)) { f.actions = 'Unknown action'; break; }
      const x = { type: a.type };
      if (a.type === 'set_status') { if (!STATUSES.includes(a.status)) f.actions = 'Choose a status'; x.status = a.status; }
      if (a.type === 'assign_owner') { if (a.owner_id !== 'round_robin' && !memberIdSet(c.ws.id).has(a.owner_id)) f.actions = 'Choose a team member'; x.owner_id = a.owner_id; }
      if (a.type === 'slack') { x.text = String(a.text || '').slice(0, 1000); if (!x.text) f.actions = 'Write the Slack message'; if (!get("SELECT 1 FROM integrations WHERE workspace_id=? AND kind='slack'", c.ws.id)) f.actions = 'Connect Slack in Settings first'; }
      if (a.type === 'webhook') { x.url = String(a.url || '').trim(); if (!urlIsAllowedShape(x.url)) f.actions = 'Enter a valid https:// webhook URL'; }
      if (a.type === 'email') {
        x.to = String(a.to || 'owner').trim().toLowerCase(); x.subject = String(a.subject || '').slice(0, 200); x.text = String(a.text || '').slice(0, 3000);
        if (!['owner', 'creator'].includes(x.to) && !emailOk(x.to)) f.actions = 'Enter a valid email address';
        if (!x.subject || !x.text) f.actions = 'Email needs a subject and a message';
        if (!cfg.smtp.enabled) f.actions = 'Email is not configured on this server (SMTP_URL is not set)';
      }
      if (a.type === 'sheet_sync' && !parseJson(get("SELECT config FROM integrations WHERE workspace_id=? AND kind='google'", c.ws.id)?.config, {}).sheetId) f.actions = 'Link a Google spreadsheet in Settings first';
      if (a.type === 'run_cleaner' && out.trigger?.type !== 'schedule' && body.trigger?.type !== 'schedule') f.actions = 'The cleaner can only run on a schedule';
      res.push(x);
    }
    out.actions = res;
  }
  if ('enabled' in body) out.enabled = body.enabled ? 1 : 0;
  if (Object.keys(f).length) throw new HttpError(422, 'validation_failed', 'Please fix the highlighted fields', { fields: f });
  return out;
}

/* ---------- execution ---------- */
function matches(where, rec) {
  if (where?.status && rec.status !== where.status) return false;
  if (where?.category && rec.category !== where.category) return false;
  if (where?.owner) { if (where.owner === 'none' ? rec.owner_id : rec.owner_id !== where.owner) return false; }
  return true;
}
function pickRoundRobin(wsId) {
  return get(`SELECT m.user_id id, (SELECT COUNT(*) FROM records r WHERE r.workspace_id=m.workspace_id AND r.owner_id=m.user_id AND r.deleted_at IS NULL) n
              FROM members m WHERE m.workspace_id=? AND m.role IN ('owner','admin','editor') ORDER BY n ASC, m.joined_at ASC LIMIT 1`, wsId)?.id;
}
const userInfo = (id) => (id ? get('SELECT id,name,email FROM users WHERE id=?', id) : null);

async function execAction(a, wsId, tctx, rec, depth) {
  const actor = { name: `Automation: ${tctx.automation}` }, ctx = { depth: depth + 1, source: 'automation' };
  switch (a.type) {
    case 'set_status': if (rec && rec.status !== a.status) updateRecord(wsId, rec.code, { status: a.status }, { actor, source: 'automation', ctx }); return `status → ${a.status}`;
    case 'assign_owner': { if (!rec) return 'skipped'; const o = a.owner_id === 'round_robin' ? pickRoundRobin(wsId) : a.owner_id; if (o && rec.owner_id !== o) updateRecord(wsId, rec.code, { owner_id: o }, { actor, source: 'automation', ctx }); return `owner → ${userInfo(o)?.name || 'none'}`; }
    case 'slack': sendSlack(wsId, template(a.text, tctx)); return 'slack queued';
    case 'webhook': {
      const body = JSON.stringify({ automation: tctx.automation, record: tctx.record || null, count: tctx.count ?? null, at: new Date().toISOString() });
      const res = await safeRequest(a.url, { method: 'POST', body, headers: { 'Content-Type': 'application/json', 'User-Agent': 'DataFlowPro-Automation/1.0' } });
      if (res.status < 200 || res.status >= 300) throw new Error(`Webhook returned HTTP ${res.status}`);
      return `webhook ${res.status}`;
    }
    case 'email': {
      const to = a.to === 'owner' ? tctx.owner?.email : a.to === 'creator' ? tctx.creator?.email : a.to;
      if (!to) return 'skipped (no recipient)';
      const r = await sendMail({ to, subject: template(a.subject, tctx), text: template(a.text, tctx) });
      if (!r.sent) throw new Error('Email could not be sent: ' + (r.status || 'SMTP error'));
      return `email → ${to}`;
    }
    case 'sheet_sync': enqueue('sheets.push', { wsId }, { dedupe: `sheets:${wsId}`, maxAttempts: 3 }); return 'sheet sync queued';
    case 'run_cleaner': { const r = await analyze(wsId, null, { ai: cfg.ai.enabled }); return `cleaner found ${r.summary.issues} issue(s)`; }
  }
}

async function runAutomation(id, { code, depth = 0, scheduled = false, manual = false }) {
  const a = get('SELECT * FROM automations WHERE id=?', id); if (!a || (!a.enabled && !manual)) return;
  const wsId = a.workspace_id, trigger = parseJson(a.trigger, {}), actions = parseJson(a.actions, []), ws = get('SELECT name FROM workspaces WHERE id=?', wsId);
  const targets = code ? [getRecord(wsId, code)].filter(Boolean) : (trigger.type === 'schedule' || manual) ? listRecords(wsId, { limit: 500 }).records.map((r) => getRecord(wsId, r.id)) : [];
  const recs = targets.filter((r) => matches(trigger.where, r));
  const log = []; let failed = 0;
  const perRecord = actions.filter((x) => ['set_status', 'assign_owner'].includes(x.type)), global = actions.filter((x) => !perRecord.includes(x));
  try {
    for (const rec of recs) {
      let cur = rec;
      for (const act of perRecord) { try { log.push(`${rec.code}: ${await execAction(act, wsId, { automation: a.name }, cur, depth)}`); cur = getRecord(wsId, rec.code) || cur; } catch (e) { failed++; log.push(`${rec.code}: ${act.type} failed (${e.message})`); } }
      if (code || recs.length <= 50) for (const act of global.filter((x) => ['slack', 'webhook', 'email'].includes(x.type))) {
        const tctx = { automation: a.name, workspace: { name: ws.name }, record: serialize(cur), owner: userInfo(cur.owner_id), creator: userInfo(cur.created_by), count: recs.length };
        try { log.push(`${rec.code}: ${await execAction(act, wsId, tctx, cur, depth)}`); } catch (e) { failed++; log.push(`${rec.code}: ${act.type} failed (${e.message})`); }
      }
    }
    const once = (code || recs.length <= 50) ? global.filter((x) => !['slack', 'webhook', 'email'].includes(x.type)) : global;
    if (trigger.type === 'schedule' || manual) for (const act of (code ? [] : once)) {
      if (!recs.length && ['slack', 'webhook', 'email'].includes(act.type) && trigger.where && Object.keys(trigger.where).length) continue;
      try { log.push(await execAction(act, wsId, { automation: a.name, workspace: { name: ws.name }, count: recs.length, record: null }, null, depth)); } catch (e) { failed++; log.push(`${act.type} failed (${e.message})`); }
    } else if (code) for (const act of once) { try { log.push(await execAction(act, wsId, { automation: a.name }, null, depth)); } catch (e) { failed++; log.push(`${act.type} failed (${e.message})`); } }
  } catch (e) { failed++; log.push(`error: ${e.message}`); }
  const status = failed === 0 ? 'success' : failed < log.length ? 'partial' : 'failed';
  run('INSERT INTO automation_runs (automation_id,workspace_id,status,detail,created_at) VALUES (?,?,?,?,?)', id, wsId, status, log.join('\n').slice(0, 4000) || (recs.length ? 'No actions ran' : 'No matching records'), now());
  run('UPDATE automations SET last_run_at=? WHERE id=?', now(), id);
  if (scheduled || manual) logActivity(wsId, { name: `Automation: ${a.name}` }, 'Automation', `Automation ran (${status})`, `${recs.length} record(s)`);
  if (status !== 'success') publish(wsId, 'automation.failed', { name: a.name, error: log.filter((l) => /failed|error/.test(l)).slice(0, 2).join('; ') }, { source: 'automation' });
}
registerJob('automation.run', (p) => runAutomation(p.id, p), { backoff: [30000, 120000] });

let wired = false, schedTimer;
export function wireAutomations() {
  if (wired) return; wired = true;
  bus.on('domain', ({ wsId, type, data, ctx }) => {
    if (!type.startsWith('record.') || type === 'record.deleted') return;
    const depth = ctx?.depth || 0; if (depth >= MAX_DEPTH) return;
    for (const a of all('SELECT * FROM automations WHERE workspace_id=? AND enabled=1', wsId)) {
      const t = parseJson(a.trigger, {}); if (t.type !== type) continue;
      const rec = getRecord(wsId, data.record.id); if (!rec || !matches(t.where, rec)) continue;
      if (type === 'record.status_changed' && t.to && data.to !== t.to) continue;
      if (ctx?.source === 'automation' && ctx.automationId === a.id) continue;
      enqueue('automation.run', { id: a.id, code: rec.code, depth }, { maxAttempts: 3 });
    }
  });
}
export function startAutomationScheduler() {
  const tick = () => {
    for (const a of all("SELECT * FROM automations WHERE enabled=1 AND next_run_at IS NOT NULL AND next_run_at<=?", now())) {
      const ws = get('SELECT settings FROM workspaces WHERE id=?', a.workspace_id), tz = parseJson(ws?.settings, {}).timezone || 'UTC';
      run('UPDATE automations SET next_run_at=? WHERE id=?', nextRun(parseJson(a.trigger, {}).schedule, tz), a.id);
      enqueue('automation.run', { id: a.id, scheduled: true }, { maxAttempts: 2, dedupe: `auto:${a.id}:${Math.floor(now() / 60000)}` });
    }
  };
  schedTimer = setInterval(tick, 20000); schedTimer.unref();
}
export const stopAutomationScheduler = () => clearInterval(schedTimer);

const pub = (a) => ({ id: a.id, name: a.name, trigger: parseJson(a.trigger, {}), actions: parseJson(a.actions, []), enabled: !!a.enabled, next_run_at: a.next_run_at, last_run_at: a.last_run_at, created_at: a.created_at,
  last: get('SELECT status,detail,created_at FROM automation_runs WHERE automation_id=? ORDER BY id DESC LIMIT 1', a.id) || null });
const own = (c) => get('SELECT * FROM automations WHERE id=? AND workspace_id=?', c.params.id, c.ws.id) || (() => { throw notFound('Automation not found'); })();

export function registerAutomationRoutes(r) {
  r.get('/api/automations', { perm: 'records.read' }, (c) => ({ automations: all('SELECT * FROM automations WHERE workspace_id=? ORDER BY created_at DESC', c.ws.id).map(pub), timezone: c.ws.settings.timezone, caps: { email: cfg.smtp.enabled, ai: cfg.ai.enabled } }));
  r.post('/api/automations', { perm: 'automations.manage' }, (c) => {
    if (get('SELECT COUNT(*) n FROM automations WHERE workspace_id=?', c.ws.id).n >= 50) throw bad('You can have up to 50 automations');
    const d = clean(c.body, c, false), id = rid(10);
    run('INSERT INTO automations (id,workspace_id,name,trigger,actions,enabled,next_run_at,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)', id, c.ws.id, d.name, JSON.stringify(d.trigger), JSON.stringify(d.actions), d.enabled ?? 1,
      d.trigger.type === 'schedule' ? nextRun(d.trigger.schedule, c.ws.settings.timezone) : null, c.user.id, now(), now());
    logActivity(c.ws.id, c.actor, 'Automation', 'Automation created', d.name);
    c.status = 201; return { automation: pub(get('SELECT * FROM automations WHERE id=?', id)) };
  });
  r.patch('/api/automations/:id', { perm: 'automations.manage' }, (c) => {
    const cur = own(c), d = clean(c.body, c, true), sets = [], vals = [];
    for (const k of ['name', 'enabled']) if (k in d) { sets.push(`${k}=?`); vals.push(d[k]); }
    if ('trigger' in d) { sets.push('trigger=?'); vals.push(JSON.stringify(d.trigger)); }
    if ('actions' in d) { sets.push('actions=?'); vals.push(JSON.stringify(d.actions)); }
    const trig = d.trigger || parseJson(cur.trigger, {}), en = 'enabled' in d ? d.enabled : cur.enabled;
    sets.push('next_run_at=?'); vals.push(trig.type === 'schedule' && en ? nextRun(trig.schedule, c.ws.settings.timezone) : null);
    run(`UPDATE automations SET ${sets.join(',')}, updated_at=? WHERE id=?`, ...vals, now(), cur.id);
    return { automation: pub(get('SELECT * FROM automations WHERE id=?', cur.id)) };
  });
  r.delete('/api/automations/:id', { perm: 'automations.manage' }, (c) => { const a = own(c); run('DELETE FROM automations WHERE id=?', a.id); logActivity(c.ws.id, c.actor, 'Automation', 'Automation deleted', a.name); return { ok: true }; });
  r.post('/api/automations/:id/run', { perm: 'automations.manage', rl: ['autorun', 20, 600000] }, async (c) => { const a = own(c); await runAutomation(a.id, { manual: true }); return { last: pub(get('SELECT * FROM automations WHERE id=?', a.id)).last }; });
  r.get('/api/automations/:id/runs', { perm: 'records.read' }, (c) => { own(c); return { runs: all('SELECT status,detail,created_at FROM automation_runs WHERE automation_id=? ORDER BY id DESC LIMIT 30', c.params.id) }; });
}
