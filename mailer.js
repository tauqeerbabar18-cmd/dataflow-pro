import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { cfg } from './config.js';
import { run } from './db.js';
import { now } from './util.js';

class Conn {
  constructor(sock) {
    this.sock = sock; this.buf = ''; this.waiter = null; this.err = null;
    sock.on('data', (d) => { this.buf += d.toString('utf8'); this.check(); });
    sock.on('error', (e) => this.fail(e));
    sock.on('close', () => this.fail(new Error('SMTP connection closed')));
    sock.setTimeout(20000, () => this.fail(new Error('SMTP timeout')));
  }
  fail(e) { this.err = this.err || e; if (this.waiter) { const w = this.waiter; this.waiter = null; w.rej(this.err); } }
  check() {
    if (!this.waiter) return;
    const end = this.buf.lastIndexOf('\r\n'); if (end < 0) return;
    const lines = this.buf.slice(0, end).split('\r\n');
    const last = lines[lines.length - 1];
    if (/^\d{3}( |$)/.test(last)) { this.buf = this.buf.slice(end + 2); const w = this.waiter; this.waiter = null; w.res({ code: +last.slice(0, 3), text: lines.join('\n') }); }
  }
  read() { return new Promise((res, rej) => { if (this.err) return rej(this.err); this.waiter = { res, rej }; this.check(); }); }
  async cmd(line, ok) {
    this.sock.write(line + '\r\n');
    const r = await this.read();
    if (!ok.includes(r.code)) throw new Error(`SMTP ${r.code}: ${r.text.split('\n').pop()}`);
    return r;
  }
}

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const header = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const addrOf = (s) => (s.match(/<([^>]+)>/) || [null, s])[1].trim();

async function smtpSend({ to, subject, text }) {
  const u = new URL(cfg.smtpUrl);
  const secure = u.protocol === 'smtps:';
  const port = +u.port || (secure ? 465 : 587);
  const host = u.hostname;
  const starttls = !secure && u.searchParams.get('starttls') !== 'false';
  let sock = await new Promise((res, rej) => {
    const s = secure ? tls.connect({ host, port, servername: host }, () => res(s)) : net.connect({ host, port }, () => res(s));
    s.once('error', rej);
  });
  let c = new Conn(sock);
  try {
    await c.read();
    let ehlo = await c.cmd('EHLO dataflow.local', [250]);
    if (starttls) {
      await c.cmd('STARTTLS', [220]);
      sock.removeAllListeners('data'); sock.removeAllListeners('close'); sock.removeAllListeners('error');
      sock = tls.connect({ socket: sock, servername: host });
      await new Promise((res, rej) => { sock.once('secureConnect', res); sock.once('error', rej); });
      c = new Conn(sock);
      ehlo = await c.cmd('EHLO dataflow.local', [250]);
    }
    if (u.username) {
      const user = decodeURIComponent(u.username), pass = decodeURIComponent(u.password);
      if (/AUTH[^\n]*PLAIN/i.test(ehlo.text)) await c.cmd('AUTH PLAIN ' + b64(`\0${user}\0${pass}`), [235]);
      else { await c.cmd('AUTH LOGIN', [334]); await c.cmd(b64(user), [334]); await c.cmd(b64(pass), [235]); }
    }
    await c.cmd(`MAIL FROM:<${addrOf(cfg.mailFrom)}>`, [250]);
    await c.cmd(`RCPT TO:<${to}>`, [250, 251]);
    await c.cmd('DATA', [354]);
    const body = (text.replace(/\r?\n/g, '\r\n'));
    const msg = [
      `From: ${cfg.mailFrom}`, `To: ${to}`, `Subject: ${header(subject)}`, `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@dataflow>`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
      b64(body).replace(/(.{76})/g, '$1\r\n'),
    ].join('\r\n');
    sock.write(msg + '\r\n.\r\n');
    const r = await c.read();
    if (r.code !== 250) throw new Error(`SMTP ${r.code}: ${r.text.split('\n').pop()}`);
    await c.cmd('QUIT', [221]).catch(() => {});
  } finally { sock.destroy(); }
}

/** Sends an email. Always records it in the outbox so admins can audit delivery. Returns {sent, status}. */
export async function sendMail({ to, subject, text }) {
  const row = run('INSERT INTO outbox (to_addr,subject,body,status,created_at) VALUES (?,?,?,?,?)', to, subject, text, 'pending', now());
  if (!cfg.smtp.enabled) {
    run("UPDATE outbox SET status='skipped', error='SMTP_URL is not configured' WHERE id=?", row.id);
    if (!cfg.prod) console.log(`[mail:skipped] to=${to} subject="${subject}"\n${text}\n`);
    return { sent: false, status: 'skipped' };
  }
  try {
    await smtpSend({ to, subject, text });
    run("UPDATE outbox SET status='sent', sent_at=? WHERE id=?", now(), row.id);
    return { sent: true, status: 'sent' };
  } catch (e) {
    run("UPDATE outbox SET status='failed', error=? WHERE id=?", String(e.message).slice(0, 300), row.id);
    console.error('[mail] failed:', e.message);
    return { sent: false, status: 'failed', error: e.message };
  }
}
