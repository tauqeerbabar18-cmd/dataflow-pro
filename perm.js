// Role-based access control. Every API route declares the permission it needs; the router enforces it.
const P = {
  viewer: ['records.read', 'activity.read'],
  reviewer: ['records.read', 'activity.read', 'records.status'],
  editor: ['records.read', 'activity.read', 'records.status', 'records.write', 'records.delete', 'import', 'cleaner.run', 'cleaner.apply', 'export'],
  admin: ['records.read', 'activity.read', 'records.status', 'records.write', 'records.delete', 'import', 'cleaner.run', 'cleaner.apply', 'export',
    'automations.manage', 'integrations.manage', 'team.manage', 'backup.manage', 'settings.write'],
  owner: ['records.read', 'activity.read', 'records.status', 'records.write', 'records.delete', 'import', 'cleaner.run', 'cleaner.apply', 'export',
    'automations.manage', 'integrations.manage', 'team.manage', 'backup.manage', 'settings.write', 'workspace.delete', 'team.owner'],
};
export const ROLES = ['owner', 'admin', 'editor', 'reviewer', 'viewer'];
export const INVITABLE = ['admin', 'editor', 'reviewer', 'viewer'];
export const can = (role, perm) => !!(P[role] && P[role].includes(perm));
export const permsFor = (role) => P[role] || [];
