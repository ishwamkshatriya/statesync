// Near-live typing, no cursor jump, no conflicts while typing fast,
// no duplicate default folders when a device starts offline, and duplicate repair.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4243, BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (n, c, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  ' + x}`); if (!c) failures++; };
const srv = spawn(process.execPath, [path.join(root, 'server', 'index.js')], { env: { ...process.env, PORT: String(PORT), DB: path.join(root, 'test', '.live-test.db') }, stdio: 'ignore' });
await sleep(800);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const email = `l${Date.now()}@x.dev`;
const dev = async () => { const p = await (await browser.createBrowserContext()).newPage(); await p.setViewport({ width: 1280, height: 860 }); p.on('dialog', (d) => d.dismiss()); return p; };
const api = async (method, url, token, body) => (await fetch(BASE + url, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) })).json();
const login = async (p, reg) => {
  await p.type('#auth-email', email); await p.type('#auth-password', 'secret1');
  await p.click(reg ? '#btn-register' : '#btn-login');
  await p.waitForSelector('#home-screen:not(.hidden), #workspace:not(.hidden)'); await sleep(900);
};
const token = async () => (await (await fetch(BASE + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'secret1' }) })).json()).token;
try {
  // ---- A registers (seeds defaults) ----
  const A = await dev(); await A.goto(BASE, { waitUntil: 'networkidle0' }); await login(A, true);
  let t = await token();
  let pull = await api('GET', '/api/pull?since=0', t);
  check('A seeded exactly 3 default folders', pull.folders.filter((f) => !f.deleted).length === 3);

  // ---- B starts with the pull blocked (server "cold"): must not seed ----
  const B = await dev();
  await B.setRequestInterception(true);
  let block = true;
  B.on('request', (r) => { if (block && r.url().includes('/api/pull')) r.abort(); else r.continue(); });
  await B.goto(BASE, { waitUntil: 'networkidle0' }); await login(B, false);
  block = false; await sleep(1500);
  pull = await api('GET', '/api/pull?since=0', t);
  const live = pull.folders.filter((f) => !f.deleted);
  check('device that could not pull did not create extra folders', live.length === 3, String(live.length));

  // ---- duplicate repair: inject duplicates the way the old bug made them ----
  const dupId = 'dup-' + Date.now();
  const mainF = live.find((f) => f.name === 'Main');
  await api('POST', '/api/push', t, { ops: [
    { kind: 'folder', id: dupId, base_version: 0, name: 'Main', deleted: false },
    { kind: 'note', id: 'note-in-dup', base_version: 0, title: 'Lives in dup', content: 'keep me', folder_id: dupId, deleted: false },
  ] });
  const C = await dev(); await C.goto(BASE, { waitUntil: 'networkidle0' }); await login(C, false); await sleep(1500);
  t = await token(); pull = await api('GET', '/api/pull?since=0', t);
  const mains = pull.folders.filter((f) => !f.deleted && f.name.toLowerCase() === 'main');
  const moved = pull.notes.find((n) => n.id === 'note-in-dup');
  check('duplicate folders merged to one', mains.length === 1, String(mains.length));
  check('note moved to surviving folder, content intact', moved && !moved.deleted && moved.folder_id === mains[0].id && moved.content === 'keep me');
  check('survivor is the original default folder', mains[0].id === mainF.id);

  // ---- near-live typing A -> B ----
  await A.reload({ waitUntil: 'load' }); await sleep(800);
  if (await A.$('#home-screen:not(.hidden)')) { await A.click('#btn-open-all'); await A.waitForSelector('#workspace:not(.hidden)'); }
  await A.click('#btn-new-note'); await A.waitForSelector('#editor:not(.hidden)');
  await A.type('#note-title', 'Live'); await sleep(900);
  await B.reload({ waitUntil: 'load' }); await sleep(800);
  if (await B.$('#home-screen:not(.hidden)')) { await B.click('#btn-open-all'); await B.waitForSelector('#workspace:not(.hidden)'); }
  await B.evaluate(() => [...document.querySelectorAll('#note-list li')].find((x) => x.textContent.includes('Live')).click());
  await B.waitForSelector('#editor:not(.hidden)');
  await A.click('#note-content');
  const text = 'the quick brown fox jumps over the lazy dog';
  await A.keyboard.type(text, { delay: 25 });
  const tEnd = Date.now();
  let lag = -1;
  while (Date.now() - tEnd < 8000) {
    if ((await B.$eval('#note-content', (e) => e.value)) === text) { lag = Date.now() - tEnd; break; }
    await sleep(25);
  }
  console.log(`B had the full text ${lag}ms after the last key`);
  check('B shows the full text within 1s of the last keystroke', lag >= 0 && lag < 1000);
  check('no conflict banner on A while typing fast', await A.$eval('#conflict-banner', (e) => e.classList.contains('hidden')));
  check('no conflict banner on B', await B.$eval('#conflict-banner', (e) => e.classList.contains('hidden')));
  await sleep(500);
  t = await token(); pull = await api('GET', '/api/pull?since=0', t);
  check('server holds final text', pull.notes.some((n) => n.content === text), JSON.stringify(pull.notes.map((n) => n.content)));

  // ---- caret does not jump on B when A edits ----
  await B.click('#note-content');
  await B.$eval('#note-content', (e) => e.setSelectionRange(9, 9));
  await sleep(700);
  await A.click('#note-content'); await A.keyboard.down('Control'); await A.keyboard.press('End'); await A.keyboard.up('Control');
  await A.keyboard.type(' and more', { delay: 20 });
  await sleep(1500);
  const bState = await B.$eval('#note-content', (e) => ({ v: e.value, s: e.selectionStart }));
  check('B received the edit', bState.v.endsWith('and more'));
  check('B caret stayed put (9)', bState.s === 9, String(bState.s));
} catch (e) { console.log('FAIL', e.stack); failures++; }
await browser.close(); srv.kill();
process.exit(failures ? 1 : 0);
