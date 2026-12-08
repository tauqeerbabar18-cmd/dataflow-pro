import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { cfg } from './config.js';

export const db = new DatabaseSync(cfg.dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');

// Versioned migrations: add new SQL strings to the end of this array; never edit old ones.
const MIGRATIONS = [fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')];
export function migrate() {
  const cur = db.prepare('PRAGMA user_version').get().user_version;
  for (let v = cur; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try { db.exec(MIGRATIONS[v]); db.exec(`PRAGMA user_version = ${v + 1}`); db.exec('COMMIT'); }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  }
}
migrate();

const cache = new Map();
const st = (sql) => { let s = cache.get(sql); if (!s) { s = db.prepare(sql); cache.set(sql, s); } return s; };
const fix = (p) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? +v : v));
export const get = (sql, ...p) => st(sql).get(...fix(p));
export const all = (sql, ...p) => st(sql).all(...fix(p));
export const run = (sql, ...p) => { const r = st(sql).run(...fix(p)); return { changes: Number(r.changes), id: Number(r.lastInsertRowid) }; };

let depth = 0;
/** Runs fn inside a transaction (nested calls use savepoints). Everything inside must be synchronous. */
export function tx(fn) {
  const name = `sp${depth}`;
  db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${name}`);
  depth++;
  try {
    const r = fn();
    depth--; db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${name}`);
    return r;
  } catch (e) {
    depth--;
    try { db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`); } catch { /* already rolled back */ }
    throw e;
  }
}
