// End-to-end sync protocol test: two simulated devices, one account.
// Covers: auth, cross-device propagation, working-state sync, offline-style
// conflicting edits + resolution, and delete tombstones.
// Run: node test/sync.test.mjs
process.env.DB = ':memory:';
process.env.PORT = '0';

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4137;
const BASE = `http://127.0.0.1:${PORT}`;

let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`);
  if (!cond) failures++;
}

const client = (token) => ({
  async call(method, p, body) {
    const res = await fetch(BASE + p, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  },
  push: (ops) => client(token).call('POST', '/api/push', { ops }),
  pull: (since = 0) => client(token).call('GET', '/api/pull?since=' + since),
});

// start server with a temp db file (not :memory:, child process)
const dbFile = path.join(root, 'test', '.test.db');
const srv = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
  env: { ...process.env, PORT: String(PORT), DB: dbFile },
  stdio: 'ignore',
});
await new Promise((r) => setTimeout(r, 800));

try {
  // --- auth ---
  const email = `test${Date.now()}@example.com`;
  const reg = await fetch(BASE + '/api/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'secret1', device: 'laptop' }),
  }).then((r) => r.json());
  check('register returns token', !!reg.token);
  const bad = await fetch(BASE + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'wrong', device: 'phone' }),
  });
  check('wrong password rejected', bad.status === 401);
  const login = await fetch(BASE + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'secret1', device: 'phone' }),
  }).then((r) => r.json());
  check('login on second device returns token', !!login.token && login.userId === reg.userId);

  const A = client(reg.token);    // "laptop"
  const B = client(login.token);  // "phone"
  const noAuth = await client('nope').pull();
  check('bad token rejected', noAuth.status === 401);

  // --- create + cross-device propagation ---
  const folderId = crypto.randomUUID();
  let r = await A.push([{ kind: 'folder', id: folderId, base_version: 0, name: 'Hackathon', deleted: false }]);
  check('A creates folder', r.body.results[0].ok && r.body.results[0].version === 1);

  const noteId = crypto.randomUUID();
  r = await A.push([{ kind: 'note', id: noteId, base_version: 0, folder_id: folderId, title: 'Ideas', content: 'first draft', deleted: false }]);
  check('A creates note v1', r.body.results[0].ok && r.body.results[0].version === 1);

  let pullB = await B.pull(0);
  check('B pulls folder + note', pullB.body.folders.length === 1 && pullB.body.notes.length === 1);
  check('B sees the note content', pullB.body.notes[0].content === 'first draft');
  const cursorB = pullB.body.seq;

  // incremental pull returns nothing new
  pullB = await B.pull(cursorB);
  check('incremental pull is empty at cursor', pullB.body.notes.length === 0 && pullB.body.folders.length === 0);

  // --- working state sync ---
  await A.push([{ kind: 'state', key: 'openNoteId', base_version: 0, value: noteId }]);
  await A.push([{ kind: 'state', key: 'scroll:' + noteId, base_version: 0, value: 240 }]);
  pullB = await B.pull(cursorB);
  check('B receives synced open note', pullB.body.state['openNoteId']?.value === noteId);
  check('B receives synced scroll position', pullB.body.state['scroll:' + noteId]?.value === 240);
  check('state has versions', pullB.body.state['openNoteId']?.version === 1);

  // --- offline-style conflict: both edit the same note from base v1 ---
  r = await B.push([{ kind: 'note', id: noteId, base_version: 1, title: 'Ideas', content: 'phone edit', deleted: false }]);
  check('B edit lands (v2)', r.body.results[0].ok && r.body.results[0].version === 2);
  r = await A.push([{ kind: 'note', id: noteId, base_version: 1, title: 'Ideas', content: 'laptop edit while offline', deleted: false }]);
  const conflict = r.body.results[0];
  check('A stale-base edit rejected as conflict', !conflict.ok && conflict.conflict === true);
  check('conflict carries server copy', conflict.server?.content === 'phone edit' && conflict.server?.version === 2);

  // resolve: keep mine = resubmit with server version as base
  r = await A.push([{ kind: 'note', id: noteId, base_version: conflict.server.version, title: 'Ideas', content: 'laptop edit while offline', deleted: false }]);
  check('A keep-mine resolution lands (v3)', r.body.results[0].ok && r.body.results[0].version === 3);
  pullB = await B.pull(cursorB);
  const finalNote = pullB.body.notes.find((n) => n.id === noteId && n.version === 3);
  check('B converges on resolved version', finalNote?.content === 'laptop edit while offline');
  check('updated_by tracks the device', finalNote?.updated_by === 'laptop');

  // --- delete tombstone ---
  r = await A.push([{ kind: 'note', id: noteId, base_version: 3, deleted: true }]);
  check('A deletes note (v4 tombstone)', r.body.results[0].ok);
  pullB = await B.pull(0);
  const tomb = pullB.body.notes.find((n) => n.id === noteId);
  check('B sees tombstone', tomb.deleted === 1 && tomb.version === 4);

  // --- state LWW with matching base ---
  await A.push([{ kind: 'state', key: 'theme', base_version: 0, value: 'dark' }]);
  r = await B.push([{ kind: 'state', key: 'theme', base_version: 0, value: 'light' }]);
  check('stale state write conflicts too', r.body.results[0].conflict === true);
  r = await B.push([{ kind: 'state', key: 'theme', base_version: 1, value: 'light' }]);
  check('state write with right base lands', r.body.results[0].ok === true);

  // --- SSE endpoint ---
  const sse = await fetch(BASE + '/api/events?token=' + encodeURIComponent(reg.token));
  check('SSE endpoint streams', sse.status === 200 && (sse.headers.get('content-type') || '').includes('text/event-stream'));
  sse.body.cancel();

  // --- static shell ---
  const home = await fetch(BASE + '/');
  check('app shell served', home.status === 200 && (await home.text()).includes('StateSync'));
} finally {
  srv.kill();
  await once(srv, 'exit').catch(() => {});
  const fs = await import('node:fs');
  fs.rmSync(dbFile, { force: true });
}

console.log(failures ? `\n${failures} FAILURES` : '\nAll tests passed');
process.exit(failures ? 1 : 0);
