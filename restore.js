#!/usr/bin/env node
// Restores the whole database from a backup file. STOP THE SERVER FIRST.
// Usage: node scripts/restore.js <backup.sqlite.gz> [--yes]
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { cfg } from '../server/config.js';

const [file, flag] = process.argv.slice(2);
if (!file) { console.error('Usage: node scripts/restore.js <backup.sqlite.gz> [--yes]'); process.exit(1); }
const raw = zlib.gunzipSync(fs.readFileSync(file));
if (raw.subarray(0, 15).toString() !== 'SQLite format 3') { console.error('This file is not a DataFlow Pro database backup.'); process.exit(1); }
const tmp = path.join(os.tmpdir(), `dfp-restore-${Date.now()}.sqlite`);
fs.writeFileSync(tmp, raw, { mode: 0o600 });
const chk = new DatabaseSync(tmp);
const integrity = chk.prepare('PRAGMA integrity_check').get().integrity_check;
const counts = ['users', 'workspaces', 'records'].map((t) => `${t}: ${chk.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n}`).join(', ');
chk.close();
if (integrity !== 'ok') { fs.rmSync(tmp); console.error('Backup failed the integrity check:', integrity); process.exit(1); }
console.log(`Backup is valid (${counts}).`);
if (flag !== '--yes') { fs.rmSync(tmp); console.log(`Re-run with --yes to replace ${cfg.dbPath}. The current database is kept as a .before-restore copy.`); process.exit(0); }
if (fs.existsSync(cfg.dbPath)) fs.copyFileSync(cfg.dbPath, `${cfg.dbPath}.before-restore-${Date.now()}`);
for (const ext of ['-wal', '-shm']) fs.rmSync(cfg.dbPath + ext, { force: true });
fs.copyFileSync(tmp, cfg.dbPath); fs.rmSync(tmp);
console.log('Database restored. Start the server again.');
