#!/usr/bin/env node
// Creates a consistent backup of the whole database now (same code path as the scheduled backup).
// Usage: node scripts/backup.js   (uploads to S3 too when S3_* variables are set)
import { migrate } from '../server/db.js';
import { runInstanceBackup } from '../server/backup.js';

migrate();
try {
  const b = await runInstanceBackup();
  console.log(`Backup created: ${b.file} (${b.size} bytes, sha256 ${b.sha256})`);
  console.log(b.status === 'uploaded' ? `Uploaded to ${b.remote}` : b.status === 'upload_failed' ? `S3 upload FAILED: ${b.error}` : 'Stored locally (S3 not configured)');
  process.exit(b.status === 'upload_failed' ? 2 : 0);
} catch (e) { console.error('Backup failed:', e.message); process.exit(1); }
