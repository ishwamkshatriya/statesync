// StateSync server - SQLite storage layer (node:sqlite, no native deps)
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  pass_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  device TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS counters(
  user_id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS folders(
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id, id)
);
CREATE TABLE IF NOT EXISTS notes(
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  folder_id TEXT,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  version INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  private INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  PRIMARY KEY(user_id, id)
);
CREATE TABLE IF NOT EXISTS otps(
  phone TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS kvstate(
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  version INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, key)
);
CREATE INDEX IF NOT EXISTS idx_notes_user_seq ON notes(user_id, seq);
CREATE INDEX IF NOT EXISTS idx_folders_user_seq ON folders(user_id, seq);
CREATE INDEX IF NOT EXISTS idx_kvstate_user_seq ON kvstate(user_id, seq);
`;

function migrateUsers(db) {
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  const add = (name, def) => { if (!cols.includes(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${def}`); };
  add('google_sub', 'TEXT');
  add('apple_sub', 'TEXT');
  add('phone', 'TEXT');
  add('totp_secret', 'TEXT');
  add('totp_enabled', 'INTEGER NOT NULL DEFAULT 0');
  add('backup_hashes', 'TEXT');
}

function migrateFolders(db) {
  const cols = db.prepare('PRAGMA table_info(folders)').all().map((c) => c.name);
  if (!cols.includes('icon')) db.exec('ALTER TABLE folders ADD COLUMN icon TEXT');
}

function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  migrateUsers(db);
  migrateFolders(db);

  // Bump the per-user change counter. Every mutation tags its row with the
  // new value so clients can pull "everything with seq > my cursor".
  const bumpStmt = db.prepare(
    `INSERT INTO counters(user_id, seq) VALUES(?, 1)
     ON CONFLICT(user_id) DO UPDATE SET seq = seq + 1
     RETURNING seq`
  );
  const bump = (userId) => bumpStmt.get(userId).seq;

  return { db, bump };
}

module.exports = { openDb };
