const crypto = require('crypto');
const db = require('./db');

const SESSION_MS = 8 * 3600 * 1000, MAX_TRIES = 5, WINDOW_MS = 15 * 60 * 1000;
const sessions = new Map(), tries = new Map();
const hash = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');

function ensureAdmin() {
  if (db.prepare('SELECT COUNT(*) c FROM admin_users').get().c > 0) return null;
  const user = process.env.ADMIN_USER || 'admin';
  const generated = !process.env.ADMIN_PASSWORD, pw = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  const salt = crypto.randomBytes(16).toString('hex');
  db.prepare('INSERT INTO admin_users VALUES (?,?,?)').run(user, salt, hash(pw, salt));
  return { user, password: generated ? pw : null }; // password is only returned (to print once) when it was generated
}

function login(username, password, ip) {
  const now = Date.now(), t = tries.get(ip) || { n: 0, from: now };
  if (now - t.from > WINDOW_MS) { t.n = 0; t.from = now; }
  if (t.n >= MAX_TRIES) { const e = new Error('Too many login attempts. Try again in 15 minutes.'); e.status = 429; throw e; }
  const u = typeof username === 'string' ? db.prepare('SELECT * FROM admin_users WHERE username=?').get(username) : null;
  const given = Buffer.from(hash(String(password || ''), u ? u.salt : 'x'.repeat(32)), 'hex');
  const ok = u && crypto.timingSafeEqual(given, Buffer.from(u.hash, 'hex'));
  if (!ok) { t.n++; tries.set(ip, t); const e = new Error('Invalid username or password.'); e.status = 401; throw e; }
  tries.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { user: u.username, exp: now + SESSION_MS });
  return { token, user: u.username, expiresInMs: SESSION_MS };
}
const logout = token => sessions.delete(token);

function requireAdmin(req, res, next) {
  const m = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || ''), s = m && sessions.get(m[1]);
  if (!s || s.exp < Date.now()) { if (m) sessions.delete(m[1]); const e = new Error('Admin login required.'); e.status = 401; return next(e); }
  req.admin = s.user; req.token = m[1]; next();
}
module.exports = { ensureAdmin, login, logout, requireAdmin };
