import { get, all, run, tx } from './db.js';
import { now, rid, sha256, parseJson, normEmail, HttpError } from './util.js';
import { logActivity, publish, broadcast } from './events.js';

export const DEFAULT_SETTINGS = { dupMode: 'skip', timezone: 'UTC', dateFormat: 'Mon DD, YYYY', sessionTimeoutMin: 0, slackEvents: ['record.flagged', 'import.completed', 'cleaner.applied', 'member.joined'] };
export const DUP_MODES = ['skip', 'overwrite', 'all'];
export const DATE_FORMATS = ['Mon DD, YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD'];
export const settingsOf = (row) => ({ ...DEFAULT_SETTINGS, ...parseJson(row.settings, {}) });

/** Whitelists + validates workspace settings coming from the client. */
export function cleanSettings(input, current) {
  const out = { ...current }, errors = {};
  if ('dupMode' in input) { if (DUP_MODES.includes(input.dupMode)) out.dupMode = input.dupMode; else errors.dupMode = 'Invalid option'; }
  if ('dateFormat' in input) { if (DATE_FORMATS.includes(input.dateFormat)) out.dateFormat = input.dateFormat; else errors.dateFormat = 'Invalid option'; }
  if ('timezone' in input) {
    try { new Intl.DateTimeFormat('en', { timeZone: input.timezone }); out.timezone = input.timezone; } catch { errors.timezone = 'Unknown time zone'; }
  }
  if ('sessionTimeoutMin' in input) {
    const n = +input.sessionTimeoutMin;
    if ([0, 15, 30, 60, 240].includes(n)) out.sessionTimeoutMin = n; else errors.sessionTimeoutMin = 'Invalid option';
  }
  if (Object.keys(errors).length) throw new HttpError(422, 'validation_failed', 'Some settings are invalid', { fields: errors });
  return out;
}

export function createWorkspace(userId, name) {
  const id = rid(12), t = now();
  run('INSERT INTO workspaces (id,name,owner_id,settings,created_at) VALUES (?,?,?,?,?)', id, name, userId, '{}', t);
  run('INSERT INTO members (workspace_id,user_id,role,joined_at,last_active_at) VALUES (?,?,?,?,?)', id, userId, 'owner', t, t);
  return id;
}

export const memberIdSet = (wsId) => new Set(all('SELECT user_id FROM members WHERE workspace_id=?', wsId).map((r) => r.user_id));
export const membership = (wsId, userId) => get('SELECT role FROM members WHERE workspace_id=? AND user_id=?', wsId, userId);
export const workspacesOf = (userId) => all('SELECT w.id,w.name,m.role FROM members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.user_id=? ORDER BY m.joined_at', userId);

export function findInvite(token) {
  if (!token) return null;
  const inv = get('SELECT i.*, w.name AS workspace_name, u.name AS inviter_name FROM invites i JOIN workspaces w ON w.id=i.workspace_id LEFT JOIN users u ON u.id=i.invited_by WHERE i.token_hash=?', sha256(String(token)));
  if (!inv || inv.accepted_at || inv.revoked_at || inv.expires_at < now()) return null;
  return inv;
}

/** Adds the user to the invited workspace. The invite email must match the user's email. */
export function acceptInvite(user, token) {
  const inv = findInvite(token);
  if (!inv) throw new HttpError(404, 'invite_invalid', 'This invite link is invalid or has expired');
  if (normEmail(inv.email) !== normEmail(user.email)) throw new HttpError(403, 'email_mismatch', `This invite was sent to ${inv.email}. Log in with that email address to accept it.`);
  tx(() => {
    if (!membership(inv.workspace_id, user.id)) run('INSERT INTO members (workspace_id,user_id,role,joined_at,last_active_at) VALUES (?,?,?,?,?)', inv.workspace_id, user.id, inv.role, now(), now());
    run('UPDATE invites SET accepted_at=? WHERE id=?', now(), inv.id);
  });
  logActivity(inv.workspace_id, { id: user.id, name: user.name }, 'Security', 'Member joined', `${user.name} joined as ${inv.role}`);
  publish(inv.workspace_id, 'member.joined', { member: { id: user.id, name: user.name, email: user.email, role: inv.role } }, { actor: { id: user.id, name: user.name } });
  broadcast(inv.workspace_id, 'team', {});
  return inv;
}
