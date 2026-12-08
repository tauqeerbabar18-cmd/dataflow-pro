import { get, all, run, tx } from './db.js';
import { HttpError, bad, notFound, now, rid, cleanRecord, csvCell, CATEGORIES, STATUSES, normEmail } from './util.js';
import { can } from './perm.js';
import { publish, broadcast, logActivity } from './events.js';
import { memberIdSet } from './workspace.js';

const FIELDS = ['name', 'email', 'phone', 'company', 'category', 'status', 'owner_id', 'notes', 'priority'];
export const serialize = (r) => ({ id: r.code, name: r.name, email: r.email, phone: r.phone, company: r.company, category: r.category, status: r.status, owner_id: r.owner_id, notes: r.notes, priority: !!r.priority, version: r.version, created_by: r.created_by, created_at: r.created_at, updated_at: r.updated_at, ...(r.deleted_at ? { deleted_at: r.deleted_at } : {}) });

export const getRecord = (wsId, code, { trashed = false } = {}) =>
  get(`SELECT * FROM records WHERE workspace_id=? AND code=? AND deleted_at IS ${trashed ? 'NOT ' : ''}NULL`, wsId, code);

function nextCode(wsId) {
  run('UPDATE workspaces SET seq=seq+1 WHERE id=?', wsId);
  return 'DF-' + String(get('SELECT seq FROM workspaces WHERE id=?', wsId).seq).padStart(5, '0');
}
const diff = (before, after) => {
  const ch = {};
  for (const f of FIELDS) if (f in after && String(before[f] ?? '') !== String(after[f] ?? '')) ch[f] = [before[f], after[f]];
  return ch;
};
/** Records activity rows; repeated edits by the same person to the same record within 5 minutes are merged into one row. */
function logRecordActivity(wsId, actor, source, type, title, detail) {
  if (!['ui', undefined].includes(source) || !actor?.id) return;
  const last = get('SELECT id FROM activity WHERE workspace_id=? AND user_id=? AND type=? AND title=? AND detail=? AND created_at>?', wsId, actor.id, type, title, detail, now() - 300000);
  if (last) run('UPDATE activity SET created_at=? WHERE id=?', now(), last.id); else logActivity(wsId, actor, type, title, detail);
}
const history = (wsId, code, actor, source, changes) =>
  run('INSERT INTO record_history (workspace_id,code,actor,source,changes,created_at) VALUES (?,?,?,?,?,?)', wsId, code, actor?.name || 'System', source || 'ui', JSON.stringify(changes), now());

/** Creates one record. `input` must already be cleaned. Publishes record.created. */
export function createRecord(wsId, input, actor, source = 'ui', ctx = {}) {
  const rec = tx(() => {
    const code = nextCode(wsId), t = now();
    run(`INSERT INTO records (id,workspace_id,code,name,email,phone,company,category,status,owner_id,notes,priority,version,created_by,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)`, rid(12), wsId, code, input.name ?? '', input.email ?? '', input.phone ?? '', input.company ?? '',
      input.category || 'Customer', input.status || 'Draft', input.owner_id || null, input.notes ?? '', input.priority ? 1 : 0, actor?.id || null, t, t);
    const r = getRecord(wsId, code);
    history(wsId, code, actor, source, { _created: [null, r.name || r.email || code] });
    return r;
  });
  const out = serialize(rec);
  logRecordActivity(wsId, actor, source, 'Created', `${out.name || out.email || out.id} record created`, `Created record ${out.id}`);
  publish(wsId, 'record.created', { record: out }, { actor, source, ...ctx });
  broadcast(wsId, 'records', { op: 'created', id: out.id });
  return out;
}

/** Applies a cleaned patch. Throws 409 when expectedVersion no longer matches. Returns {record, changes}. */
export function updateRecord(wsId, code, patch, { expectedVersion, actor, source = 'ui', silent = false, ctx = {} } = {}) {
  const res = tx(() => {
    const before = getRecord(wsId, code);
    if (!before) throw notFound('Record not found');
    if (expectedVersion != null && +expectedVersion !== before.version)
      throw new HttpError(409, 'version_conflict', 'Someone else changed this record. Reload to see the latest version.', { current: serialize(before) });
    const changes = diff(before, patch);
    if (!Object.keys(changes).length) return { before, after: before, changes };
    const sets = Object.keys(changes).map((f) => `${f}=?`);
    run(`UPDATE records SET ${sets.join(',')}, version=version+1, updated_at=? WHERE id=?`, ...Object.keys(changes).map((f) => (f === 'priority' ? (patch[f] ? 1 : 0) : patch[f])), now(), before.id);
    history(wsId, code, actor, source, changes);
    return { before, after: getRecord(wsId, code), changes };
  });
  const record = serialize(res.after);
  if (Object.keys(res.changes).length) logRecordActivity(wsId, actor, source, 'Updated', `${record.name || record.email || record.id} record updated`, `Edited ${record.id}: ${Object.keys(res.changes).join(', ')}`);
  if (Object.keys(res.changes).length && !silent) {
    const c = { actor, source, ...ctx };
    publish(wsId, 'record.updated', { record, changes: res.changes }, c);
    if (res.changes.status) publish(wsId, 'record.status_changed', { record, from: res.changes.status[0], to: res.changes.status[1] }, c);
    broadcast(wsId, 'records', { op: 'updated', id: code });
  }
  return { record, changes: res.changes };
}

export function trashRecords(wsId, codes, actor, source = 'ui') {
  let n = 0;
  for (const code of codes) {
    const r = getRecord(wsId, code); if (!r) continue;
    run('UPDATE records SET deleted_at=?, version=version+1 WHERE id=?', now(), r.id);
    history(wsId, code, actor, source, { _deleted: [null, true] });
    publish(wsId, 'record.deleted', { record: serialize(r) }, { actor, source });
    n++;
  }
  if (n) broadcast(wsId, 'records', { op: 'deleted' });
  return n;
}

function filters(wsId, q) {
  const w = ['workspace_id=?', 'deleted_at IS NULL'], a = [wsId];
  if (q.status && STATUSES.includes(q.status)) { w.push('status=?'); a.push(q.status); }
  if (q.category && CATEGORIES.includes(q.category)) { w.push('category=?'); a.push(q.category); }
  if (q.owner) { if (q.owner === 'none') w.push('owner_id IS NULL'); else { w.push('owner_id=?'); a.push(q.owner); } }
  if (q.q) { const like = `%${String(q.q).toLowerCase().replace(/[%_\\]/g, '\\$&')}%`; w.push("(lower(name||' '||email||' '||phone||' '||company||' '||code) LIKE ? ESCAPE '\\')"); a.push(like); }
  return { where: w.join(' AND '), args: a };
}

const SORTS = { id: 'code', name: 'name COLLATE NOCASE', email: 'email', company: 'company COLLATE NOCASE', status: 'status', category: 'category', updated: 'updated_at', created: 'created_at' };
export function listRecords(wsId, q = {}) {
  const { where, args } = filters(wsId, q);
  const sort = SORTS[q.sort] || 'created_at', dir = q.dir === 'asc' ? 'ASC' : 'DESC';
  const limit = Math.min(Math.max(+q.limit || 1000, 1), 5000), offset = Math.max(+q.offset || 0, 0);
  const total = get(`SELECT COUNT(*) n FROM records WHERE ${where}`, ...args).n;
  const rows = all(`SELECT * FROM records WHERE ${where} ORDER BY ${sort} ${dir}, id LIMIT ? OFFSET ?`, ...args, limit, offset);
  return { total, records: rows.map(serialize) };
}

/** Finds a live record that duplicates the given email or phone. */
export function findDuplicate(wsId, { email, phone }, exceptCode) {
  if (email) { const r = get('SELECT * FROM records WHERE workspace_id=? AND deleted_at IS NULL AND lower(email)=? AND code<>?', wsId, normEmail(email), exceptCode || ''); if (r) return r; }
  if (phone) { const r = get('SELECT * FROM records WHERE workspace_id=? AND deleted_at IS NULL AND phone=? AND code<>?', wsId, phone, exceptCode || ''); if (r) return r; }
  return null;
}

export function importRows(wsId, rows, { mode, file, actor, source = 'import' }) {
  const members = memberIdSet(wsId);
  const stats = { total: rows.length, created: 0, updated: 0, skipped: 0, invalid: 0 }, problems = [];
  rows.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') { stats.invalid++; problems.push({ row: i + 1, reason: 'Not a valid row' }); return; }
    let rec;
    try { rec = cleanRecord({ ...raw, owner_id: raw.owner_id && members.has(raw.owner_id) ? raw.owner_id : null }, { memberIds: members, lenient: true }); }
    catch (e) { stats.invalid++; problems.push({ row: i + 1, reason: Object.values(e.extra?.fields || {})[0] || 'Invalid row' }); return; }
    if (!rec.name && !rec.email && !rec.phone && !rec.company) { stats.invalid++; problems.push({ row: i + 1, reason: 'Row is empty' }); return; }
    if (rec.category === undefined) delete rec.category; if (rec.status === undefined) delete rec.status;
    const dup = mode === 'all' ? null : findDuplicate(wsId, rec);
    if (dup && mode === 'skip') { stats.skipped++; return; }
    if (dup && mode === 'overwrite') {
      const patch = {}; for (const f of ['name', 'email', 'phone', 'company', 'category', 'status', 'notes']) if (rec[f]) patch[f] = rec[f];
      updateRecord(wsId, dup.code, patch, { actor, source }); stats.updated++; return;
    }
    createRecord(wsId, rec, actor, source); stats.created++;
  });
  run('INSERT INTO imports (workspace_id,user_id,file,total,created,updated,skipped,invalid,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    wsId, actor?.id || null, String(file || 'upload').slice(0, 200), stats.total, stats.created, stats.updated, stats.skipped, stats.invalid, 'Completed', now());
  logActivity(wsId, actor, 'Import', 'Import completed', `${file || 'upload'}: ${stats.created} created, ${stats.updated} updated, ${stats.skipped} skipped, ${stats.invalid} invalid`);
  publish(wsId, 'import.completed', { file, ...stats }, { actor, source });
  return { ...stats, problems: problems.slice(0, 50) };
}

export function registerRecordRoutes(r) {
  r.get('/api/records', { perm: 'records.read' }, (c) => listRecords(c.ws.id, c.query));
  r.get('/api/records/:id', { perm: 'records.read' }, (c) => { const x = getRecord(c.ws.id, c.params.id); if (!x) throw notFound('Record not found'); return { record: serialize(x) }; });
  r.get('/api/records/:id/history', { perm: 'records.read' }, (c) => ({
    history: all('SELECT actor,source,changes,created_at FROM record_history WHERE workspace_id=? AND code=? ORDER BY id DESC LIMIT 100', c.ws.id, c.params.id).map((h) => ({ ...h, changes: JSON.parse(h.changes) })),
  }));

  r.post('/api/records', { perm: 'records.write' }, (c) => {
    const input = cleanRecord(c.body, { memberIds: memberIdSet(c.ws.id) });
    if (!input.name && !input.email && !input.phone) throw new HttpError(422, 'validation_failed', 'Enter at least a name, email or phone', { fields: { name: 'Enter a name, email or phone' } });
    if (c.body.checkDuplicate !== false) {
      const dup = findDuplicate(c.ws.id, input);
      if (dup) throw new HttpError(409, 'duplicate', `A record with this ${dup.email && dup.email === input.email ? 'email' : 'phone'} already exists (${dup.code})`, { existing: serialize(dup) });
    }
    c.status = 201;
    return { record: createRecord(c.ws.id, input, c.actor) };
  });

  r.patch('/api/records/:id', { perm: 'records.read' }, (c) => {
    const patch = cleanRecord(c.body, { partial: true, memberIds: memberIdSet(c.ws.id) });
    const keys = Object.keys(patch);
    if (!keys.length) throw bad('Nothing to update');
    const statusOnly = keys.every((k) => k === 'status');
    if (!can(c.role, statusOnly ? 'records.status' : 'records.write')) throw new HttpError(403, 'forbidden', "Your role can't make this change");
    const { record } = updateRecord(c.ws.id, c.params.id, patch, { expectedVersion: c.body.version, actor: c.actor });
    return { record };
  });

  r.delete('/api/records/:id', { perm: 'records.delete' }, (c) => {
    if (!trashRecords(c.ws.id, [c.params.id], c.actor)) throw notFound('Record not found');
    logActivity(c.ws.id, c.actor, 'Edit', 'Record moved to Trash', c.params.id);
    return { ok: true };
  });

  r.post('/api/records/bulk', { perm: 'records.read' }, (c) => {
    const ids = Array.isArray(c.body.ids) ? c.body.ids.map(String).slice(0, 2000) : [];
    if (!ids.length) throw bad('Select at least one record');
    const action = c.body.action;
    if (action === 'delete') {
      if (!can(c.role, 'records.delete')) throw new HttpError(403, 'forbidden', "Your role can't delete records");
      const n = trashRecords(c.ws.id, ids, c.actor);
      logActivity(c.ws.id, c.actor, 'Edit', `${n} record(s) moved to Trash`, '');
      return { affected: n };
    }
    const field = action === 'status' ? 'status' : action === 'owner' ? 'owner_id' : null;
    if (!field) throw bad('Unknown bulk action');
    if (!can(c.role, field === 'status' ? 'records.status' : 'records.write')) throw new HttpError(403, 'forbidden', "Your role can't make this change");
    const patch = cleanRecord({ [field]: c.body.value }, { partial: true, memberIds: memberIdSet(c.ws.id) });
    let n = 0; for (const id of ids) { if (getRecord(c.ws.id, id)) { updateRecord(c.ws.id, id, patch, { actor: c.actor }); n++; } }
    logActivity(c.ws.id, c.actor, 'Edit', `Bulk ${action} on ${n} record(s)`, String(c.body.value ?? ''));
    return { affected: n };
  });

  /* Trash */
  r.get('/api/trash', { perm: 'records.delete' }, (c) => ({ records: all('SELECT * FROM records WHERE workspace_id=? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 500', c.ws.id).map(serialize) }));
  r.post('/api/trash/:id/restore', { perm: 'records.delete' }, (c) => {
    const x = getRecord(c.ws.id, c.params.id, { trashed: true }); if (!x) throw notFound('Record not found in Trash');
    run('UPDATE records SET deleted_at=NULL, version=version+1 WHERE id=?', x.id);
    history(c.ws.id, x.code, c.actor, 'ui', { _restored: [null, true] });
    logActivity(c.ws.id, c.actor, 'Edit', 'Record restored', x.code);
    broadcast(c.ws.id, 'records', { op: 'restored' });
    return { ok: true };
  });
  r.delete('/api/trash/:id', { perm: 'workspace.delete' }, (c) => {
    const x = getRecord(c.ws.id, c.params.id, { trashed: true }); if (!x) throw notFound('Record not found in Trash');
    run('DELETE FROM records WHERE id=?', x.id); logActivity(c.ws.id, c.actor, 'Edit', 'Record permanently deleted', x.code);
    return { ok: true };
  });
  r.post('/api/trash/empty', { perm: 'workspace.delete' }, (c) => {
    const n = run('DELETE FROM records WHERE workspace_id=? AND deleted_at IS NOT NULL', c.ws.id).changes;
    logActivity(c.ws.id, c.actor, 'Edit', 'Trash emptied', `${n} record(s)`);
    return { deleted: n };
  });

  /* Import / export */
  r.post('/api/import', { perm: 'import', bodyLimit: 8 * 1024 * 1024 }, (c) => {
    const rows = Array.isArray(c.body.rows) ? c.body.rows : null;
    if (!rows || !rows.length) throw bad('No rows to import');
    if (rows.length > 20000) throw bad('Import is limited to 20,000 rows at a time');
    const mode = ['skip', 'overwrite', 'all'].includes(c.body.mode) ? c.body.mode : c.ws.settings.dupMode;
    return importRows(c.ws.id, rows, { mode, file: c.body.file, actor: c.actor });
  });
  r.get('/api/imports', { perm: 'records.read' }, (c) => ({ imports: all('SELECT i.*, u.name AS by FROM imports i LEFT JOIN users u ON u.id=i.user_id WHERE i.workspace_id=? ORDER BY i.id DESC LIMIT 50', c.ws.id) }));

  r.get('/api/export.csv', { perm: 'export' }, (c) => {
    const { records } = listRecords(c.ws.id, { ...c.query, limit: 5000 });
    const owners = Object.fromEntries(all('SELECT u.id,u.name FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=?', c.ws.id).map((u) => [u.id, u.name]));
    const head = ['ID', 'Name', 'Email', 'Phone', 'Company', 'Category', 'Status', 'Owner', 'Notes', 'Updated'];
    const lines = [head.join(',')].concat(records.map((x) => [x.id, x.name, x.email, x.phone, x.company, x.category, x.status, owners[x.owner_id] || '', x.notes, new Date(x.updated_at).toISOString()].map(csvCell).join(',')));
    logActivity(c.ws.id, c.actor, 'Export', 'CSV exported', `${records.length} record(s)`);
    c.raw = { type: 'text/csv; charset=utf-8', filename: `dataflow-records-${new Date().toISOString().slice(0, 10)}.csv`, body: '﻿' + lines.join('\r\n') };
  });
  r.get('/api/export.json', { perm: 'export' }, (c) => {
    const { records } = listRecords(c.ws.id, { ...c.query, limit: 5000 });
    logActivity(c.ws.id, c.actor, 'Export', 'JSON exported', `${records.length} record(s)`);
    c.raw = { type: 'application/json; charset=utf-8', filename: `dataflow-records-${new Date().toISOString().slice(0, 10)}.json`, body: JSON.stringify(records, null, 2) };
  });

  /* Stats for dashboard + analytics */
  r.get('/api/stats', { perm: 'records.read' }, (c) => {
    const ws = c.ws.id, base = 'workspace_id=? AND deleted_at IS NULL';
    const by = (col) => Object.fromEntries(all(`SELECT ${col} k, COUNT(*) n FROM records WHERE ${base} GROUP BY ${col}`, ws).map((x) => [x.k ?? 'none', x.n]));
    const total = get(`SELECT COUNT(*) n FROM records WHERE ${base}`, ws).n;
    const days = Math.min(Math.max(+c.query.days || 14, 7), 90), since = now() - days * 86400000;
    const tz = c.ws.settings.timezone || 'UTC';
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    const series = new Map();
    for (let i = days - 1; i >= 0; i--) series.set(fmt.format(now() - i * 86400000), 0);
    for (const x of all(`SELECT created_at FROM records WHERE ${base} AND created_at>=?`, ws, since)) { const k = fmt.format(x.created_at); if (series.has(k)) series.set(k, series.get(k) + 1); }
    const withIssues = get(`SELECT COUNT(*) n FROM records WHERE ${base} AND (email='' OR phone='' OR name='' OR status='Flagged')`, ws).n;
    return { total, byStatus: by('status'), byCategory: by('category'), byOwner: by('owner_id'), created: [...series].map(([date, n]) => ({ date, n })), withIssues, trash: get('SELECT COUNT(*) n FROM records WHERE workspace_id=? AND deleted_at IS NOT NULL', ws).n };
  });
}
