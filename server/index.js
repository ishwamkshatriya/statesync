// StateSync server - auth, sync protocol, SSE push, static hosting.
// Usage: node server/index.js  (PORT env, default 3000; DB env, default ./statesync.db)
const path = require('path');

const crypto = require('crypto');
const express = require('express');
const { openDb } = require('./db');

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB || path.join(__dirname, '..', 'statesync.db');

const { db, bump } = openDb(DB_PATH);
const app = express();
app.use(express.json({ limit: '1mb' }));

// ---------- password hashing (node:crypto scrypt, no deps) ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(pw, stored) {
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), candidate);
}

// ---------- auth ----------
const q = {
  userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
  insertUser: db.prepare('INSERT INTO users(id, email, pass_hash, created_at) VALUES(?,?,?,?)'),
  insertSession: db.prepare('INSERT INTO sessions(token, user_id, device, created_at) VALUES(?,?,?,?)'),
  session: db.prepare('SELECT * FROM sessions WHERE token = ?'),
  dropSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
};

function createAccount(email, password, device) {
  const id = crypto.randomUUID();
  q.insertUser.run(id, email, hashPassword(password), Date.now());
  return startSession(id, device);
}
function startSession(userId, device) {
  const token = crypto.randomBytes(32).toString('hex');
  q.insertSession.run(token, userId, device || 'unknown device', Date.now());
  return { token, userId };
}
const SESSION_TTL = 30 * 24 * 3600e3; // sessions expire after 30 days
function auth(req, res, next) {
  // EventSource cannot set headers, so /api/events may pass ?token= instead.
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.query.token;
  const sess = token && q.session.get(token);
  if (!sess || sess.created_at < Date.now() - SESSION_TTL) return res.status(401).json({ error: 'unauthorized' });
  req.userId = sess.user_id;
  req.device = sess.device;
  next();
}

app.post('/api/register', (req, res) => {
  const { email, password, device } = req.body || {};
  if (!email || !password || password.length < 6)
    return res.status(400).json({ error: 'email and a password of 6+ characters are required' });
  if (q.userByEmail.get(email)) return res.status(409).json({ error: 'account already exists' });
  res.json(createAccount(email, password, device));
});
const loginAttempts = new Map(); // email -> { count, resetAt }
const loginLimited = (email) => {
  const m = loginAttempts.get(email);
  if (!m || m.resetAt < Date.now()) return false;
  return m.count >= 10;
};
const loginFailed = (email) => {
  const m = loginAttempts.get(email);
  if (!m || m.resetAt < Date.now()) loginAttempts.set(email, { count: 1, resetAt: Date.now() + 5 * 60e3 });
  else m.count++;
};
let authExt = null;
app.post('/api/login', (req, res) => {
  const { email, password, device } = req.body || {};
  if (email && loginLimited(email)) return res.status(429).json({ error: 'too many tries, wait a few minutes' });
  const user = email && q.userByEmail.get(email);
  if (!user || !verifyPassword(password || '', user.pass_hash)) {
    if (email) loginFailed(email);
    return res.status(401).json({ error: 'wrong email or password' });
  }
  loginAttempts.delete(email);
  if (user.totp_enabled && authExt) return res.json(authExt.beginMfa(user, device));
  res.json(startSession(user.id, device));
});
authExt = require('./auth-ext')(app, db, { startSession, auth });
app.post('/api/logout', auth, (req, res) => {
  q.dropSession.run((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  res.json({ ok: true });
});

// ---------- sync: pull ----------
const pullStmts = {
  folders: db.prepare('SELECT * FROM folders WHERE user_id = ? AND seq > ? ORDER BY seq'),
  notes: db.prepare('SELECT * FROM notes WHERE user_id = ? AND seq > ? ORDER BY seq'),
  state: db.prepare('SELECT * FROM kvstate WHERE user_id = ? AND seq > ? ORDER BY seq'),
  counter: db.prepare('SELECT seq FROM counters WHERE user_id = ?'),
};

app.get('/api/pull', auth, (req, res) => {
  const since = Math.max(0, parseInt(req.query.since, 10) || 0);
  const folders = pullStmts.folders.all(req.userId, since).map(strip);
  const notes = pullStmts.notes.all(req.userId, since).map(strip);
  const stateRows = pullStmts.state.all(req.userId, since);
  const state = {};
  for (const r of stateRows) state[r.key] = { value: JSON.parse(r.value), version: r.version };
  const seq = (pullStmts.counter.get(req.userId) || { seq: 0 }).seq;
  res.json({ seq, folders, notes, state });
});
function strip(row) {
  const { user_id, ...rest } = row;
  return rest;
}

// ---------- sync: push ----------
const getStmts = {
  folder: db.prepare('SELECT * FROM folders WHERE user_id = ? AND id = ?'),
  note: db.prepare('SELECT * FROM notes WHERE user_id = ? AND id = ?'),
  state: db.prepare('SELECT * FROM kvstate WHERE user_id = ? AND key = ?'),
};

function applyOp(userId, device, op) {
  const kind = op.kind;
  if (kind === 'state') {
    const cur = getStmts.state.get(userId, op.key);
    const curVersion = cur ? cur.version : 0;
    if ((op.base_version || 0) !== curVersion)
      return { ok: false, conflict: true, key: op.key, server: cur && { value: JSON.parse(cur.value), version: cur.version } };
    const seq = bump(userId);
    const version = curVersion + 1;
    db.prepare(
      `INSERT INTO kvstate(user_id, key, value, version, seq, updated_at) VALUES(?,?,?,?,?,?)
       ON CONFLICT(user_id, key) DO UPDATE SET value=excluded.value, version=excluded.version, seq=excluded.seq, updated_at=excluded.updated_at`
    ).run(userId, op.key, JSON.stringify(op.value), version, seq, Date.now());
    return { ok: true, key: op.key, version, seq };
  }

  const cur = getStmts[kind].get(userId, op.id);
  const curVersion = cur ? cur.version : 0;
  if ((op.base_version || 0) !== curVersion)
    return { ok: false, conflict: true, id: op.id, server: cur ? strip(cur) : null };

  const seq = bump(userId);
  const version = curVersion + 1;
  const now = Date.now();
  if (kind === 'folder') {
    // icon is a short key from the client's icon set; keep the old one when an op does not send it
    const iconVal = op.icon !== undefined ? (op.icon === null ? null : String(op.icon).slice(0, 24)) : (cur ? cur.icon ?? null : null);
    db.prepare(
      `INSERT INTO folders(user_id, id, name, icon, version, seq, updated_at, deleted) VALUES(?,?,?,?,?,?,?,?)
       ON CONFLICT(user_id, id) DO UPDATE SET name=excluded.name, icon=excluded.icon, version=excluded.version, seq=excluded.seq, updated_at=excluded.updated_at, deleted=excluded.deleted`
    ).run(userId, op.id, String(op.name ?? ''), iconVal, version, seq, now, op.deleted ? 1 : 0);
  } else {
    const folderId = op.folder_id !== undefined ? op.folder_id : (cur ? cur.folder_id : null);
    db.prepare(
      `INSERT INTO notes(user_id, id, folder_id, title, content, version, seq, updated_at, deleted, private, pinned, updated_by)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(user_id, id) DO UPDATE SET folder_id=excluded.folder_id, title=excluded.title, content=excluded.content,
         version=excluded.version, seq=excluded.seq, updated_at=excluded.updated_at, deleted=excluded.deleted,
         private=excluded.private, pinned=excluded.pinned, updated_by=excluded.updated_by`
    ).run(userId, op.id, folderId, String(op.title ?? ''), String(op.content ?? ''), version, seq, now, op.deleted ? 1 : 0,
      op.private ? 1 : (op.private === undefined && cur ? cur.private : 0),
      op.pinned ? 1 : (op.pinned === undefined && cur ? cur.pinned : 0), device);
  }
  return { ok: true, id: op.id, version, seq };
}

// SSE subscribers per user
const sseClients = new Map(); // userId -> Set<res>
function notify(userId) {
  const seq = (pullStmts.counter.get(userId) || { seq: 0 }).seq;
  const set = sseClients.get(userId);
  if (!set) return;
  for (const res of set) res.write(`data: ${JSON.stringify({ seq })}\n\n`);
}

app.post('/api/push', auth, (req, res) => {
  const ops = Array.isArray(req.body && req.body.ops) ? req.body.ops : [];
  const results = ops.map((op) => {
    try {
      return applyOp(req.userId, req.device, op);
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  });
  if (results.some((r) => r.ok)) notify(req.userId);
  res.json({ results });
});

app.get('/api/events', auth, (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write('retry: 2000\n\n');
  let set = sseClients.get(req.userId);
  if (!set) sseClients.set(req.userId, (set = new Set()));
  set.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(ping);
    set.delete(res);
  });
});

// ---------- static ----------
app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

function start() {
  const backup = require('./backup').start(db); // no-op unless GH_BACKUP_* env vars are set
  const server = app.listen(PORT, () => console.log(`StateSync listening on http://localhost:${PORT}`));
  // Hosts send SIGTERM before a restart, redeploy or idle spin-down: save one last snapshot.
  process.on('SIGTERM', async () => {
    const t = setTimeout(() => process.exit(0), 20000);
    try { await backup.flush(); } finally { clearTimeout(t); server.close(); process.exit(0); }
  });
}
if (require.main === module) start();
module.exports = { app, db, start };
