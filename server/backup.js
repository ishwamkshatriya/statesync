// Optional persistence for hosts with an ephemeral disk (e.g. Render free tier).
// If GH_BACKUP_TOKEN and GH_BACKUP_REPO ("owner/repo", PRIVATE) are set:
//   - on boot, restore the SQLite file from the repo before the DB is opened
//   - while running, save a consistent copy (VACUUM INTO) shortly after every change
//   - on shutdown (SIGTERM), save once more
// Without those env vars nothing here runs. The sync code never touches this file.
const fs = require('fs');
const os = require('os');
const path = require('path');

const TOKEN = process.env.GH_BACKUP_TOKEN || '';
const REPO = process.env.GH_BACKUP_REPO || '';
const API = process.env.GH_API_BASE || 'https://api.github.com';
const FILE = process.env.GH_BACKUP_PATH || 'statesync.db';
const EVERY_MS = Number(process.env.GH_BACKUP_INTERVAL_MS || 10000);
const enabled = !!(TOKEN && REPO);

const url = `${API}/repos/${REPO}/contents/${FILE}`;
const headers = (extra = {}) => ({
  Authorization: `Bearer ${TOKEN}`, 'User-Agent': 'statesync-backup', 'X-GitHub-Api-Version': '2022-11-28', ...extra,
});
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0');
let sha = null; // blob sha of the snapshot we last read or wrote (GitHub needs it to update)

async function currentSha() {
  const r = await fetch(url, { headers: headers({ Accept: 'application/vnd.github+json' }) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('sha lookup ' + r.status);
  return (await r.json()).sha;
}

async function restore(dbPath) {
  if (!enabled) return false;
  if (fs.existsSync(dbPath)) return false; // never overwrite a live local database
  try {
    const meta = await fetch(url, { headers: headers({ Accept: 'application/vnd.github+json' }) });
    if (meta.status === 404) { console.log('[backup] no snapshot yet, starting empty'); return false; }
    if (!meta.ok) throw new Error('lookup ' + meta.status);
    const info = await meta.json();
    const raw = await fetch(url, { headers: headers({ Accept: 'application/vnd.github.raw+json' }) });
    if (!raw.ok) throw new Error('download ' + raw.status);
    const buf = Buffer.from(await raw.arrayBuffer());
    if (buf.length < 100 || !buf.subarray(0, 16).equals(SQLITE_MAGIC)) throw new Error('snapshot is not a SQLite file');
    fs.writeFileSync(dbPath, buf);
    sha = info.sha;
    console.log(`[backup] restored ${buf.length} bytes`);
    return true;
  } catch (e) {
    console.error('[backup] restore failed, starting empty:', e.message);
    return false;
  }
}

function start(db) {
  if (!enabled) return { flush: async () => {} };
  let lastChanges = -1;
  let busy = false;
  const changes = () => Number(db.prepare('SELECT total_changes() AS c').get().c);

  async function snapshot(force = false) {
    if (busy) return;
    const c = changes();
    if (!force && c === lastChanges) return;
    busy = true;
    const tmp = path.join(os.tmpdir(), `statesync-snap-${process.pid}.db`);
    try {
      fs.rmSync(tmp, { force: true });
      db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
      const content = fs.readFileSync(tmp).toString('base64');
      for (let attempt = 0; attempt < 2; attempt++) {
        if (sha === null || attempt > 0) sha = await currentSha();
        const body = { message: 'statesync snapshot', content, ...(sha ? { sha } : {}) };
        const r = await fetch(url, { method: 'PUT', headers: headers({ Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
        if (r.ok) { sha = (await r.json()).content.sha; lastChanges = c; break; }
        if (r.status !== 409 && r.status !== 422) throw new Error('upload ' + r.status);
      }
    } catch (e) {
      console.error('[backup] snapshot failed (will retry):', e.message);
    } finally {
      fs.rmSync(tmp, { force: true });
      busy = false;
    }
  }

  const timer = setInterval(() => snapshot(), EVERY_MS);
  timer.unref();
  return { flush: async () => { while (busy) await new Promise((r) => setTimeout(r, 100)); await snapshot(); } };
}

module.exports = { restore, start, enabled };
