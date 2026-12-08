import { all, get, run } from './db.js';
import { bus } from './events.js';
import { now, parseJson } from './util.js';
import { sendMail } from './mailer.js';
import { cfg } from './config.js';
import { registerJob, enqueue } from './jobs.js';
import { listRecords } from './records.js';

/** Email notifications driven by each user's own Notification settings (Settings → Notifications). */
const DEFAULTS = { flagged: true, import: true, automation: false, digest: false };
const wants = (prefs, key) => ({ ...DEFAULTS, ...(parseJson(prefs, {}).notifications || {}) })[key];
const recipients = (wsId, key) => all("SELECT u.email,u.name,u.prefs FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? AND m.role IN ('owner','admin','editor')", wsId).filter((u) => wants(u.prefs, key));

registerJob('notify.mail', async ({ to, subject, text }) => { const r = await sendMail({ to, subject, text }); if (!r.sent) throw new Error('mail failed'); }, { backoff: [60000, 600000] });
const mail = (to, subject, text) => enqueue('notify.mail', { to, subject, text }, { maxAttempts: 3 });

let wired = false;
export function wireNotifications() {
  if (wired || !cfg.smtp.enabled) return; wired = true;
  bus.on('domain', ({ wsId, type, data }) => {
    try {
      const ws = get('SELECT name FROM workspaces WHERE id=?', wsId)?.name || 'your workspace';
      if (type === 'record.status_changed' && data.to === 'Flagged') for (const u of recipients(wsId, 'flagged')) mail(u.email, `Record flagged in ${ws}`, `Hi ${u.name},\n\nRecord ${data.record.id} (${data.record.name || data.record.email || 'unnamed'}) was flagged and needs review.\n\n${cfg.baseUrl}/#records`);
      if (type === 'import.completed') for (const u of recipients(wsId, 'import')) mail(u.email, `Import finished in ${ws}`, `Hi ${u.name},\n\n${data.file}: ${data.created} created, ${data.updated} updated, ${data.skipped} skipped, ${data.invalid} invalid.\n\n${cfg.baseUrl}/#import`);
      if (type === 'automation.failed') for (const u of recipients(wsId, 'automation')) mail(u.email, `Automation "${data.name}" failed`, `Hi ${u.name},\n\n${data.error}\n\n${cfg.baseUrl}/#automations`);
    } catch (e) { console.error('[notify]', e); }
  });
}

registerJob('notify.digest', async ({ wsId }) => {
  const ws = get('SELECT name FROM workspaces WHERE id=?', wsId); if (!ws) return;
  const total = get('SELECT COUNT(*) n FROM records WHERE workspace_id=? AND deleted_at IS NULL', wsId).n, since = now() - 7 * 86400000;
  const added = get('SELECT COUNT(*) n FROM records WHERE workspace_id=? AND deleted_at IS NULL AND created_at>?', wsId, since).n;
  const flagged = get("SELECT COUNT(*) n FROM records WHERE workspace_id=? AND deleted_at IS NULL AND status='Flagged'", wsId).n;
  void listRecords;
  for (const u of recipients(wsId, 'digest')) await sendMail({ to: u.email, subject: `Your weekly DataFlow digest for ${ws.name}`, text: `Hi ${u.name},\n\nLast 7 days in ${ws.name}:\n- ${added} records added\n- ${total} records in total\n- ${flagged} flagged records need attention\n\n${cfg.baseUrl}` });
});
let timer;
export function startDigestScheduler() {
  if (!cfg.smtp.enabled) return;
  timer = setInterval(() => {
    const d = new Date(); if (d.getDay() !== 1 || d.getHours() < 9) return;
    const wk = d.toISOString().slice(0, 10);
    for (const w of all('SELECT id FROM workspaces')) enqueue('notify.digest', { wsId: w.id }, { dedupe: `digest:${w.id}:${wk}`, maxAttempts: 2 });
  }, 600000); timer.unref();
}
export const stopDigestScheduler = () => clearInterval(timer);
void run;
