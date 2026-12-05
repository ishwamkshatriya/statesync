// Backup/restore against a fake GitHub contents API: accounts survive a wiped disk.
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (n, c, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  ' + x}`); if (!c) failures++; };

// fake GitHub: GET/PUT /repos/o/r/contents/statesync.db, requires the bearer token
let stored = null, sha = null, puts = 0, badAuth = 0;
const gh = http.createServer((req, res) => {
  if (req.headers.authorization !== 'Bearer test-token') { badAuth++; res.writeHead(401).end(); return; }
  if (req.method === 'GET') {
    if (!stored) { res.writeHead(404).end('{}'); return; }
    if ((req.headers.accept || '').includes('raw')) { res.writeHead(200).end(stored); return; }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ sha }));
    return;
  }
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const b = JSON.parse(body);
    if (stored && b.sha !== sha) { res.writeHead(409).end('{}'); return; }
    stored = Buffer.from(b.content, 'base64'); sha = createHash('sha1').update(stored).digest('hex'); puts++;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ content: { sha } }));
  });
});
await new Promise((r) => gh.listen(4390, r));

const PORT = 4391, BASE = `http://127.0.0.1:${PORT}`;
const dbFile = path.join(root, 'test', '.backup-test.db');
const env = { ...process.env, PORT: String(PORT), DB: dbFile, GH_BACKUP_TOKEN: 'test-token', GH_BACKUP_REPO: 'o/r', GH_API_BASE: 'http://127.0.0.1:4390', GH_BACKUP_INTERVAL_MS: '300' };
const run = () => spawn(process.execPath, [path.join(root, 'server', 'boot.js')], { env, stdio: 'ignore' });
const wipe = () => { for (const f of [dbFile, dbFile + '-wal', dbFile + '-shm']) fs.rmSync(f, { force: true }); };
const post = async (url, body, tok) => (await fetch(BASE + url, { method: 'POST', headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(body) })).json();
const exited = (p) => new Promise((r) => p.on('exit', r));
try {
  wipe();
  let srv = run(); await sleep(1200);
  const reg = await post('/api/register', { email: 'keep@x.dev', password: 'secret1' });
  await post('/api/push', { ops: [{ kind: 'folder', id: 'f1', base_version: 0, name: 'Persist me' }, { kind: 'note', id: 'n1', base_version: 0, title: 'T', content: 'hello', folder_id: 'f1' }] }, reg.token);
  await sleep(1500);
  check('snapshot uploaded after changes', puts >= 1 && stored && stored.subarray(0, 15).toString() === 'SQLite format 3');
  const putsBefore = puts; await sleep(1000);
  check('no upload when nothing changed', puts === putsBefore);
  // a change right before shutdown is saved by the SIGTERM flush
  await post('/api/push', { ops: [{ kind: 'note', id: 'n2', base_version: 0, title: 'Last second', content: 'bye', folder_id: 'f1' }] }, reg.token);
  srv.kill('SIGTERM'); await exited(srv);
  check('SIGTERM flush saved the last change', puts > putsBefore);

  // disk wiped (redeploy): boot restores from the snapshot
  wipe();
  srv = run(); await sleep(1500);
  const login = await post('/api/login', { email: 'keep@x.dev', password: 'secret1' });
  check('same account logs in after wipe', !!login.token);
  const pull = await (await fetch(BASE + '/api/pull?since=0', { headers: { authorization: `Bearer ${login.token}` } })).json();
  check('folder and both notes restored', pull.folders.some((f) => f.name === 'Persist me') && ['n1', 'n2'].every((id) => pull.notes.some((n) => n.id === id)));
  srv.kill('SIGTERM'); await exited(srv);

  // a corrupt snapshot must not stop the server: it starts empty
  stored = Buffer.from('not a database'.repeat(20)); wipe();
  srv = run(); await sleep(1500);
  const r2 = await post('/api/register', { email: 'fresh@x.dev', password: 'secret1' });
  check('corrupt snapshot ignored, server still works', !!r2.token);
  srv.kill('SIGTERM'); await exited(srv);
  check('only the right token was used', badAuth === 0);

  // without env vars the server runs with no backup at all
  const before = puts; wipe();
  const plain = spawn(process.execPath, [path.join(root, 'server', 'boot.js')], { env: { ...process.env, PORT: String(PORT), DB: dbFile }, stdio: 'ignore' });
  await sleep(1200); await post('/api/register', { email: 'plain@x.dev', password: 'secret1' }); await sleep(800);
  check('no env vars -> no backup traffic', puts === before);
  plain.kill('SIGTERM'); await exited(plain);
} catch (e) { console.log('FAIL', e.stack); failures++; }
wipe(); gh.close();
process.exit(failures ? 1 : 0);
