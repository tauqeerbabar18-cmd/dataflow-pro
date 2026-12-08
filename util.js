import crypto from 'node:crypto';

export class HttpError extends Error {
  constructor(status, code, message, extra) { super(message); this.status = status; this.code = code; this.extra = extra; }
}
export const bad = (message, code = 'invalid_request', extra) => new HttpError(400, code, message, extra);
export const forbidden = (message = 'You do not have permission to do that') => new HttpError(403, 'forbidden', message);
export const notFound = (what = 'Not found') => new HttpError(404, 'not_found', what);

export const now = () => Date.now();
export const rid = (n = 16) => crypto.randomBytes(n).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const normEmail = (e) => String(e || '').trim().toLowerCase();
export const emailOk = (e) => /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 254;
export const parseJson = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

export const titleCase = (s) => String(s).trim().replace(/\s+/g, ' ').toLowerCase().replace(/(^|\s|-|')\S/g, (c) => c.toUpperCase());

/** Returns a normalized phone string or null when the number cannot be read. Pakistan numbers are grouped as +92 3XX XXXXXXX. */
export function normPhone(p) {
  const raw = String(p || '').trim();
  if (!raw) return '';
  let d = raw.replace(/\D/g, '');
  const plus = raw.startsWith('+');
  if (!plus && d.startsWith('00')) d = d.slice(2);
  else if (!plus && d.startsWith('0')) d = '92' + d.slice(1);
  if (d.startsWith('92')) { if (d.length !== 12) return null; return `+92 ${d.slice(2, 5)} ${d.slice(5)}`; }
  if (!plus && d.length < 11) return null;
  if (d.length < 8 || d.length > 15) return null;
  return '+' + d;
}

export const CATEGORIES = ['Customer', 'Supplier', 'Inventory'];
export const STATUSES = ['Complete', 'In review', 'Draft', 'Flagged'];

/** Validates + normalizes record input. Throws 422 with per-field messages. */
export function cleanRecord(input, { partial = false, memberIds = null, lenient = false } = {}) {
  const out = {}, errors = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
  const str = (k, max) => { const v = String(input[k] ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim(); if (v.length > max) errors[k] = `Must be ${max} characters or fewer`; return v; };
  if (has('name') || !partial) { const v = str('name', 120); out.name = v; }
  if (has('email') || !partial) { const v = str('email', 254).toLowerCase(); if (v && !emailOk(v) && !lenient) errors.email = 'Enter a valid email like name@company.com'; out.email = v; }
  if (has('phone') || !partial) { const v = str('phone', 40); const n = normPhone(v); if (v && n === null && !lenient) errors.phone = 'Enter a valid phone number, e.g. +92 300 1234567'; out.phone = n ?? v; }
  if (has('company') || !partial) out.company = str('company', 120);
  if (has('category')) { const v = String(input.category || ''); if (!CATEGORIES.includes(v)) errors.category = 'Choose Customer, Supplier or Inventory'; out.category = v; }
  if (has('status')) { const v = String(input.status || ''); if (!STATUSES.includes(v)) errors.status = 'Invalid status'; out.status = v; }
  if (has('owner_id')) {
    const v = input.owner_id || null;
    if (v && memberIds && !memberIds.has(v)) errors.owner_id = 'Owner must be a member of this workspace';
    out.owner_id = v;
  }
  if (has('notes')) { const v = String(input.notes ?? '').slice(0, 5000); out.notes = v; }
  if (has('priority')) out.priority = input.priority ? 1 : 0;
  if (Object.keys(errors).length) throw new HttpError(422, 'validation_failed', 'Some fields need attention', { fields: errors });
  return out;
}

export function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // spreadsheet formula injection guard
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function parseCookies(h) {
  const out = {};
  for (const part of String(h || '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}

/** Replace {{a.b}} placeholders with values from ctx. Unknown placeholders become empty. */
export function template(str, ctx) {
  return String(str || '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, path) => {
    let v = ctx; for (const k of path.split('.')) v = v == null ? v : v[k];
    return v == null ? '' : String(v);
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
