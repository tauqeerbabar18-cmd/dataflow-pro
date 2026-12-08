-- DataFlow Pro schema (SQLite). Timestamps are unix epoch milliseconds.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  totp_secret TEXT,                    -- AES-GCM encrypted
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  recovery_codes TEXT NOT NULL DEFAULT '[]',   -- sha256 hashes
  prefs TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                 -- sha256(cookie token)
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT,
  csrf TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  ip TEXT, ua TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE TABLE tokens (                  -- email verification + password reset
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('verify','reset')),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id),
  settings TEXT NOT NULL DEFAULT '{}',
  seq INTEGER NOT NULL DEFAULT 0,      -- record code counter
  created_at INTEGER NOT NULL
);
CREATE TABLE members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','editor','reviewer','viewer')),
  joined_at INTEGER NOT NULL,
  last_active_at INTEGER,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL CHECK (role IN ('admin','editor','reviewer','viewer')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  accepted_at INTEGER,
  revoked_at INTEGER
);
CREATE TABLE records (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  code TEXT NOT NULL,                  -- DF-00001, unique per workspace, used in the API/UI
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'Customer' CHECK (category IN ('Customer','Supplier','Inventory')),
  status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Complete','In review','Draft','Flagged')),
  owner_id TEXT,
  notes TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,  -- optimistic locking
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,                  -- soft delete (Trash)
  UNIQUE (workspace_id, code)
);
CREATE INDEX idx_records_ws ON records(workspace_id, deleted_at, updated_at);
CREATE INDEX idx_records_email ON records(workspace_id, email);
CREATE TABLE record_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  code TEXT NOT NULL,
  actor TEXT,
  source TEXT,
  changes TEXT NOT NULL,               -- {field:[old,new]}
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_history_rec ON record_history(workspace_id, code);
CREATE TABLE activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT,
  actor TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_activity_ws ON activity(workspace_id, created_at);
CREATE TABLE imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT, file TEXT NOT NULL, total INTEGER NOT NULL, created INTEGER NOT NULL,
  updated INTEGER NOT NULL, skipped INTEGER NOT NULL, invalid INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'Completed', created_at INTEGER NOT NULL
);
CREATE TABLE integrations (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('slack','google')),
  config TEXT NOT NULL,                -- JSON; secrets inside are AES-GCM encrypted
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, kind)
);
CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE webhooks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  secret_enc TEXT NOT NULL,
  events TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE webhook_deliveries (
  id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  event TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','success','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  response_code INTEGER,
  response_body TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  delivered_at INTEGER
);
CREATE INDEX idx_deliveries_wh ON webhook_deliveries(webhook_id, created_at);
CREATE TABLE automations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  trigger TEXT NOT NULL,               -- JSON {type, filter, schedule, where}
  actions TEXT NOT NULL,               -- JSON array
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at INTEGER,
  last_run_at INTEGER,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE automation_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  status TEXT NOT NULL,                -- success | partial | failed
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  run_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed')),
  locked_at INTEGER,
  last_error TEXT,
  dedupe_key TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_jobs_due ON jobs(status, run_at);
CREATE TABLE cleaner_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by TEXT, created_at INTEGER NOT NULL,
  mode TEXT NOT NULL,                  -- rules | ai
  summary TEXT NOT NULL,
  suggestions TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', -- open | applied | undone
  applied_at INTEGER,
  undo TEXT
);
CREATE TABLE snapshots (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                  -- auto | manual | pre-restore | pre-cleaner
  note TEXT NOT NULL DEFAULT '',
  record_count INTEGER NOT NULL,
  created_by TEXT, created_at INTEGER NOT NULL,
  data BLOB NOT NULL                   -- gzip(JSON)
);
CREATE TABLE backups (                 -- instance-level database backups
  id TEXT PRIMARY KEY,
  file TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
  remote_key TEXT, status TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  to_addr TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
  status TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL, sent_at INTEGER
);
