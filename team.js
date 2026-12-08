import { cfg } from './config.js';
import { get, all, run, tx } from './db.js';
import { HttpError, bad, forbidden, notFound, now, rid, sha256, normEmail, emailOk } from './util.js';
import { INVITABLE, can } from './perm.js';
import { sendMail } from './mailer.js';
import { sseConnect, presence, listActivity, logActivity, broadcast } from './events.js';
import { acceptInvite, findInvite, cleanSettings, createWorkspace, settingsOf, membership } from './workspace.js';
import { mePayload, authenticate } from './auth.js';

const RANK = { viewer: 1, reviewer: 2, editor: 3, admin: 4, owner: 5 };

export function registerTeamRoutes(r) {
  r.get('/api/health', { auth: false }, () => ({ ok: true, time: Date.now() }));

  r.get('/api/events', { perm: 'records.read' }, (c) => { sseConnect(c.req, c.res, c.ws.id, c.user.id); c.handled = true; });

  r.get('/api/activity', { perm: 'activity.read' }, (c) => ({ activity: listActivity(c.ws.id, { type: c.query.type, since: +c.query.since || undefined, limit: Math.min(+c.query.limit || 200, 500) }) }));

  r.get('/api/team', { perm: 'records.read' }, (c) => {
    const online = new Set(presence(c.ws.id));
    const members = all('SELECT u.id,u.name,u.email,m.role,m.joined_at,m.last_active_at FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? ORDER BY m.joined_at', c.ws.id).map((m) => ({ ...m, online: online.has(m.id) }));
    const invites = can(c.role, 'team.manage')
      ? all('SELECT id,email,role,created_at,expires_at FROM invites WHERE workspace_id=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>? ORDER BY created_at DESC', c.ws.id, now()) : [];
    return { members, invites };
  });

  r.post('/api/team/invites', { perm: 'team.manage', rl: ['invite', 30, 3600000] }, async (c) => {
    const email = normEmail(c.body.email), role = String(c.body.role || 'editor');
    if (!emailOk(email)) throw new HttpError(422, 'validation_failed', 'Enter a valid email', { fields: { email: 'Enter a valid email like name@company.com' } });
    if (!INVITABLE.includes(role)) throw new HttpError(422, 'validation_failed', 'Invalid role', { fields: { role: 'Choose a role' } });
    if (role === 'admin' && c.role !== 'owner') throw forbidden('Only the owner can invite admins');
    if (get('SELECT 1 FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? AND u.email=?', c.ws.id, email)) throw new HttpError(409, 'already_member', 'This person is already on the team', { fields: { email: 'Already a member' } });
    run('UPDATE invites SET revoked_at=? WHERE workspace_id=? AND email=? AND accepted_at IS NULL AND revoked_at IS NULL', now(), c.ws.id, email);
    const token = rid(32), id = rid(10);
    run('INSERT INTO invites (id,workspace_id,email,role,token_hash,invited_by,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?)', id, c.ws.id, email, role, sha256(token), c.user.id, now(), now() + 7 * 86400000);
    const link = `${cfg.baseUrl}/?invite=${token}`;
    const mail = await sendMail({ to: email, subject: `${c.user.name} invited you to ${c.ws.name} on DataFlow Pro`, text: `${c.user.name} invited you to join "${c.ws.name}" as ${role}.\n\nAccept the invite:\n${link}\n\nThis link works for 7 days and only for ${email}.` });
    logActivity(c.ws.id, c.actor, 'Security', 'Invite sent', `${email} as ${role}`);
    broadcast(c.ws.id, 'team', {});
    c.status = 201;
    return { id, email, role, emailed: mail.sent, link };
  });
  r.delete('/api/team/invites/:id', { perm: 'team.manage' }, (c) => {
    run('UPDATE invites SET revoked_at=? WHERE id=? AND workspace_id=?', now(), c.params.id, c.ws.id);
    broadcast(c.ws.id, 'team', {});
    return { ok: true };
  });

  r.get('/api/invites/:token', { auth: false, rl: ['invlook', 30, 60000] }, (c) => {
    const inv = findInvite(c.params.token); if (!inv) throw notFound('This invite link is invalid or has expired');
    return { email: inv.email, role: inv.role, workspace: inv.workspace_name, inviter: inv.inviter_name, hasAccount: !!get('SELECT 1 FROM users WHERE email=?', inv.email) };
  });
  r.post('/api/invites/accept', { noWs: true }, (c) => {
    acceptInvite(c.user, c.body.token);
    const inv = findInvite; void inv;
    const row = get('SELECT workspace_id FROM members WHERE user_id=? ORDER BY joined_at DESC LIMIT 1', c.user.id);
    run('UPDATE sessions SET workspace_id=? WHERE id=?', row.workspace_id, c.session.id);
    return mePayload(authenticate(c.req));
  });

  r.patch('/api/team/members/:userId', { perm: 'team.manage' }, (c) => {
    const role = String(c.body.role || ''), target = membership(c.ws.id, c.params.userId);
    if (!target) throw notFound('Member not found');
    if (!RANK[role]) throw bad('Invalid role');
    if (target.role === 'owner' && c.role !== 'owner') throw forbidden("Only the owner can change the owner's role");
    if (role === 'owner' || target.role === 'owner' || role === 'admin' || target.role === 'admin') { if (c.role !== 'owner') throw forbidden('Only the owner can grant or change admin and owner roles'); }
    if (c.params.userId === c.user.id && role !== 'owner' && target.role === 'owner') throw bad('Transfer ownership to another member first');
    tx(() => {
      if (role === 'owner') { // ownership transfer: current owner becomes admin
        run("UPDATE members SET role='admin' WHERE workspace_id=? AND user_id=?", c.ws.id, c.user.id);
        run('UPDATE workspaces SET owner_id=? WHERE id=?', c.params.userId, c.ws.id);
      }
      run('UPDATE members SET role=? WHERE workspace_id=? AND user_id=?', role, c.ws.id, c.params.userId);
    });
    const u = get('SELECT name FROM users WHERE id=?', c.params.userId);
    logActivity(c.ws.id, c.actor, 'Security', role === 'owner' ? 'Ownership transferred' : 'Role changed', `${u.name} is now ${role}`);
    broadcast(c.ws.id, 'team', {});
    return { ok: true };
  });

  r.delete('/api/team/members/:userId', { perm: 'records.read' }, (c) => {
    const self = c.params.userId === c.user.id, target = membership(c.ws.id, c.params.userId);
    if (!target) throw notFound('Member not found');
    if (target.role === 'owner') throw bad('The owner cannot be removed. Transfer ownership first.');
    if (!self) { if (!can(c.role, 'team.manage')) throw forbidden("Your role can't remove members"); if (target.role === 'admin' && c.role !== 'owner') throw forbidden('Only the owner can remove admins'); }
    const u = get('SELECT name FROM users WHERE id=?', c.params.userId);
    tx(() => {
      run('DELETE FROM members WHERE workspace_id=? AND user_id=?', c.ws.id, c.params.userId);
      run('UPDATE records SET owner_id=NULL WHERE workspace_id=? AND owner_id=?', c.ws.id, c.params.userId);
      run('UPDATE sessions SET workspace_id=NULL WHERE user_id=? AND workspace_id=?', c.params.userId, c.ws.id);
    });
    logActivity(c.ws.id, c.actor, 'Security', self ? 'Member left' : 'Member removed', u.name);
    broadcast(c.ws.id, 'team', {});
    return { ok: true };
  });

  r.get('/api/workspace', { perm: 'records.read' }, (c) => ({ id: c.ws.id, name: c.ws.name, role: c.role, settings: c.ws.settings }));
  r.patch('/api/workspace', { perm: 'settings.write' }, (c) => {
    if (c.body.name !== undefined) {
      const n = String(c.body.name).trim();
      if (n.length < 2 || n.length > 80) throw new HttpError(422, 'validation_failed', 'Enter a workspace name', { fields: { name: 'Use 2 to 80 characters' } });
      run('UPDATE workspaces SET name=? WHERE id=?', n, c.ws.id);
    }
    if (c.body.settings) run('UPDATE workspaces SET settings=? WHERE id=?', JSON.stringify(cleanSettings(c.body.settings, c.ws.settings)), c.ws.id);
    logActivity(c.ws.id, c.actor, 'Settings', 'Workspace settings updated', '');
    return mePayload(authenticate(c.req));
  });

  r.post('/api/workspaces', { noWs: true, rl: ['wscreate', 10, 3600000] }, (c) => {
    const name = String(c.body.name || '').trim();
    if (name.length < 2 || name.length > 80) throw new HttpError(422, 'validation_failed', 'Enter a workspace name', { fields: { name: 'Use 2 to 80 characters' } });
    const id = createWorkspace(c.user.id, name);
    run('UPDATE sessions SET workspace_id=? WHERE id=?', id, c.session.id);
    c.status = 201;
    return mePayload(authenticate(c.req));
  });
  r.post('/api/workspaces/switch', { noWs: true }, (c) => {
    if (!membership(String(c.body.id), c.user.id)) throw forbidden('You are not a member of that workspace');
    run('UPDATE sessions SET workspace_id=? WHERE id=?', String(c.body.id), c.session.id);
    return mePayload(authenticate(c.req));
  });
}

export { settingsOf };
