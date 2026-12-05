// Full-stack browser test with two real browser contexts ("laptop" + "phone"):
// register on A, create folder/note, verify B (fresh context, same account)
// resumes open note + folder + content, and capture screenshots.
// Run: node test/browser.test.mjs   (requires system Chrome)
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4238;
const BASE = `http://127.0.0.1:${PORT}`;
const dbFile = path.join(root, 'test', '.browser-test.db');
const shotDir = path.join(root, 'test', 'shots');
fs.mkdirSync(shotDir, { recursive: true });

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`);
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const srv = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
  env: { ...process.env, PORT: String(PORT), DB: dbFile },
  stdio: 'ignore',
});
await sleep(800);

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1280,860'],
});

const email = `demo${Date.now()}@statesync.dev`;
const password = 'secret1';

async function newDevice(name) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1280, height: 860 });
  page.on('dialog', async (d) => { console.log('[native dialog used]', d.type()); await d.dismiss(); });
  page.on('pageerror', (e) => console.log(`[${name} pageerror]`, String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') console.log(`[${name} console.error]`, m.text().slice(0, 300)); });
  return { ctx, page };
}

try {
  // ---- device A: register, build content ----
  const A = await newDevice('A');
  await A.page.goto(BASE, { waitUntil: 'networkidle0' });
  await A.page.type('#auth-email', email);
  await A.page.type('#auth-password', password);
  await A.page.click('#btn-register');
  await A.page.waitForSelector('#home-screen:not(.hidden), #workspace:not(.hidden)', { timeout: 5000 });
  if (await A.page.$('#home-screen:not(.hidden)')) { await A.page.click('#btn-open-all'); await A.page.waitForSelector('#workspace:not(.hidden)', { timeout: 5000 }); }
  check('A registers and enters workspace', true);

  await A.page.click('#btn-new-folder');
  await A.page.type('#ask-input', 'Hackathon');
  await A.page.click('#ask-ok');
  await sleep(600);
  check('A creates folder', await A.page.$eval('#folder-list', (el) => el.textContent.includes('Hackathon')));

  await A.page.click('#btn-new-note');
  await A.page.waitForSelector('#editor:not(.hidden)', { timeout: 5000 });
  await A.page.type('#note-title', 'Sync ideas');
  await A.page.click('#note-content');
  await A.page.type('#note-content', 'Ship the two-device demo. Offline first, conflicts visible.');
  await sleep(1800); // autosave debounce + flush
  check('A note saved (dirty flag cleared)', await A.page.$eval('#sync-status', (el) => el.textContent === 'synced'));
  await A.page.screenshot({ path: path.join(shotDir, 'device-a-workspace.png') });

  // ---- device B: same account, fresh profile -> everything resumes ----
  const B = await newDevice('B');
  await B.page.goto(BASE, { waitUntil: 'networkidle0' });
  await B.page.type('#auth-email', email);
  await B.page.type('#auth-password', password);
  await B.page.click('#btn-login');
  await B.page.waitForSelector('#home-screen:not(.hidden), #workspace:not(.hidden)', { timeout: 5000 });
  if (await B.page.$('#home-screen:not(.hidden)')) { await B.page.click('#btn-open-all'); await B.page.waitForSelector('#workspace:not(.hidden)', { timeout: 5000 }); }
  await sleep(2500); // initial pull + state resume
  const debugB = await B.page.evaluate(async () => {
    const { idb } = await import('./idb.js');
    return { notes: await idb.all('notes'), openId: (await idb.get('kv', 'state:openNoteId')) };
  });
  console.log('DEBUG B idb:', JSON.stringify(debugB).slice(0, 500));

  check('B sees the folder', await B.page.$eval('#folder-list', (el) => el.textContent.includes('Hackathon')));
  check('B sees the note in the list', await B.page.$eval('#note-list', (el) => el.textContent.includes('Sync ideas')));
  const editorVisible = await B.page.$eval('#editor', (el) => !el.classList.contains('hidden'));
  check('B resumes with the note OPEN (working state synced)', editorVisible);
  if (editorVisible) {
    check('B editor shows synced content', await B.page.$eval('#note-content', (el) => el.value.includes('two-device demo')));
    check('B editor shows synced title', await B.page.$eval('#note-title', (el) => el.value === 'Sync ideas'));
  }
  await B.page.screenshot({ path: path.join(shotDir, 'device-b-resumed.png') });

  // ---- live cross-device edit: B types, A sees it ----
  await B.page.click('#note-content');
  await B.page.keyboard.press('End');
  await B.page.type('#note-content', ' Added from phone.');
  await sleep(2500); // debounce + push + SSE + pull on A
  check('A receives B edit live', await A.page.$eval('#note-content', (el) => el.value.includes('Added from phone')));

  // ---- offline on A: go offline, edit, come back ----
  const cdpA = await A.page.createCDPSession();
  await cdpA.send('Network.enable');
  await cdpA.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await A.page.click('#note-content');
  await A.page.keyboard.press('End');
  await A.page.type('#note-content', ' Typed offline on laptop.');
  await sleep(1500);
  check('A shows offline badge', await A.page.$eval('#conn-badge', (el) => el.textContent === 'offline'));
  check('A queues pending change', await A.page.$eval('#sync-status', (el) => el.textContent.includes('pending')));
  await A.page.screenshot({ path: path.join(shotDir, 'device-a-offline.png') });
  await cdpA.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await sleep(2500);
  check('A flushes outbox after reconnect', await A.page.$eval('#sync-status', (el) => el.textContent === 'synced'));
  await sleep(2500);
  check('B converges after A reconnects', await B.page.$eval('#note-content', (el) => el.value.includes('Typed offline on laptop')));

  // ---- conflict banner path (forced via API against B's stale base) ----
  // B edits (v -> v+1). Then inject a stale-base edit for A's note straight
  // into A's outbox with the old version to trigger the conflict UI.
  await B.page.click('#note-content');
  await B.page.keyboard.press('End');
  await B.page.type('#note-content', ' Phone wins.');
  await sleep(2200);
  await A.page.evaluate(async () => {
    const { idb } = await import('./idb.js');
    const note = (await idb.all('notes'))[0];
    // rewind local version to simulate an edit made while the server moved on
    note.version = 1;
    note.content += ' Laptop stale edit.';
    await idb.put('notes', note);
    await idb.put('outbox', { kind: 'note', id: note.id, base_version: 1, title: note.title, content: note.content, folder_id: note.folder_id, deleted: false });
    const { sync } = await import('./sync.js');
    sync.scheduleFlush();
  });
  await sleep(2500);
  const banner = await A.page.$eval('#conflict-banner', (el) => !el.classList.contains('hidden'));
  check('A surfaces the conflict banner', banner);
  await A.page.screenshot({ path: path.join(shotDir, 'device-a-conflict.png') });

  // resolve: keep theirs (phone version)
  await A.page.click('#btn-conflict-view');
  await sleep(400);
  await A.page.screenshot({ path: path.join(shotDir, 'device-a-conflict-modal.png') });
  await A.page.click('#btn-keep-theirs');
  await sleep(2000);
  check('A adopts server version after keep-theirs', await A.page.$eval('#note-content', (el) => el.value.includes('Phone wins')));
  check('conflict banner clears', await A.page.$eval('#conflict-banner', (el) => el.classList.contains('hidden')));

  // ---- private notes (PIN) ----
  await A.page.hover('#note-list li');
  await A.page.click('#note-list li .item-lock');
  await A.page.waitForSelector('#pin-modal:not(.hidden)', { timeout: 5000 });
  check('PIN setup modal opens', await A.page.$eval('#pin-input2', (el) => !el.classList.contains('hidden')));
  await A.page.type('#pin-input', '1234');
  await A.page.type('#pin-input2', '1234');
  await A.page.click('#pin-submit');
  await sleep(2500);
  check('unlocked list shows the real title', await A.page.$eval('#note-list', (el) => el.textContent.includes('Sync ideas')));
  check('unlocked session still edits plaintext', await A.page.$eval('#note-content', (el) => el.value.includes('Phone wins')));
  const stored = await A.page.evaluate(async () => {
    const { idb } = await import('./idb.js');
    return (await idb.all('notes')).map((n) => ({ t: n.title, c: n.content.slice(0, 24), p: n.private }));
  });
  check('only ciphertext leaves the editor', stored.every((n) => n.p === 1 && !n.c.includes('Phone wins') && !n.t.includes('Sync ideas')), JSON.stringify(stored));
  await A.page.screenshot({ path: path.join(shotDir, 'device-a-private.png') });

  // reload: locked again until the PIN is entered
  await A.page.reload({ waitUntil: 'domcontentloaded' });
  await A.page.waitForSelector('#workspace:not(.hidden)', { timeout: 8000 });
  await sleep(2500);
  check('locked list hides the private title', await A.page.$eval('#note-list', (el) => !el.textContent.includes('Sync ideas')));
  await A.page.click('#note-list li');
  await sleep(800);
  check('locked panel shows after reload', await A.page.$eval('#locked-panel', (el) => !el.classList.contains('hidden')));
  check('editor hidden while locked', await A.page.$eval('#editor', (el) => el.classList.contains('hidden')));
  await A.page.screenshot({ path: path.join(shotDir, 'device-a-locked.png') });

  await A.page.click('#btn-unlock');
  await A.page.waitForSelector('#pin-modal:not(.hidden)', { timeout: 5000 });
  await A.page.type('#pin-input', '1234');
  await A.page.click('#pin-submit');
  await sleep(2500);
  check('unlock restores the plaintext', await A.page.$eval('#note-content', (el) => el.value.includes('Phone wins')));

  // ---- pin to top ----
  await A.page.click('#btn-new-note');
  await A.page.waitForSelector('#editor:not(.hidden)');
  await A.page.waitForFunction(() => document.querySelector('#note-title').value === '', { timeout: 5000 }); // editor switched to the fresh note
  await A.page.type('#note-title', 'Second note');
  await A.page.click('#note-content');
  await A.page.type('#note-content', 'newer, but not pinned');
  await sleep(2000);
  check('newest note sorts first by default', await A.page.$eval('#note-list li:first-child', (el) => el.textContent.includes('Second note')));
  await A.page.evaluate(() => {
    const li = [...document.querySelectorAll('#note-list li')].find((x) => x.textContent.includes('Sync ideas'));
    li.querySelector('.item-pin').click();
  });
  await sleep(1800);
  console.log('DEBUG post-pin list:', await A.page.$eval('#note-list', (el) => el.innerText.replace(/\n/g, ' | ')));
  console.log('DEBUG pane:', await A.page.evaluate(() => ({
    emptyHidden: document.querySelector('#empty-state').classList.contains('hidden'),
    editorHidden: document.querySelector('#editor').classList.contains('hidden'),
    lockedHidden: document.querySelector('#locked-panel').classList.contains('hidden'),
    title: document.querySelector('#note-title').value,
  })));
  check('pinned private note jumps to top', await A.page.$eval('#note-list li:first-child .item-pin', (el) => el.classList.contains('pinned')));
  await A.page.screenshot({ path: path.join(shotDir, 'device-a-pinned.png') });

  // lock-now re-locks
  await A.page.evaluate(() => {
    [...document.querySelectorAll('#note-list li')].find((x) => x.textContent.includes('Sync ideas')).click();
  });
  await sleep(600);
  await A.page.click('#btn-lock-now');
  await sleep(1000);
  check('lock-now re-locks the private note', await A.page.$eval('#locked-panel', (el) => !el.classList.contains('hidden')));

  await A.page.screenshot({ path: path.join(shotDir, 'device-a-final.png') });
} catch (e) {
  check('run completed without exception', false, String(e && e.stack || e).slice(0, 400));
} finally {
  await browser.close();
  srv.kill();
  await once(srv, 'exit').catch(() => {});
  fs.rmSync(dbFile, { force: true });
}

console.log(failures ? `\n${failures} FAILURES` : '\nAll browser tests passed');
console.log('screenshots in', shotDir);
process.exit(failures ? 1 : 0);
