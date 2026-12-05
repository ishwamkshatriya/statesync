// Recycle bin: delete -> bin (content kept) -> restore; delete forever; empty bin;
// bin state syncs to a second device; drift eases (no jump); card lifts on hover.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4242, BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (n, c) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}`); if (!c) failures++; };
const srv = spawn(process.execPath, [path.join(root, 'server', 'index.js')], { env: { ...process.env, PORT: String(PORT), DB: path.join(root, 'test', '.bin-test.db') }, stdio: 'ignore' });
await sleep(800);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const email = `b${Date.now()}@x.dev`;
const dev = async () => { const p = await (await browser.createBrowserContext()).newPage(); await p.setViewport({ width: 1280, height: 860 }); p.on('dialog', (d) => d.dismiss()); return p; };
const ok = async (p) => { await p.waitForSelector('#ask-modal:not(.hidden)'); await p.click('#ask-ok'); await sleep(500); };
const binText = (p) => p.$eval('#bin-list', (e) => e.textContent);
try {
  const page = await dev();
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.type('#auth-email', email); await page.type('#auth-password', 'secret1');
  await page.click('#btn-register');
  await page.waitForSelector('#home-screen:not(.hidden), #workspace:not(.hidden)');
  if (await page.$('#home-screen:not(.hidden)')) { await page.click('#btn-open-all'); await page.waitForSelector('#workspace:not(.hidden)'); }
  await page.click('#btn-new-note'); await page.waitForSelector('#editor:not(.hidden)');
  await page.type('#note-title', 'Keep me'); await page.click('#note-content'); await page.type('#note-content', 'body text');
  await sleep(1600);
  await page.click('#btn-new-note'); await sleep(300);
  await page.type('#note-title', 'Kill me'); await sleep(1600);
  // delete first listed note matching title
  const delNote = async (title) => page.evaluate((t) => {
    const li = [...document.querySelectorAll('#note-list li')].find((x) => x.textContent.includes(t));
    li.querySelector('[title="Delete note"]').click();
  }, title);
  await delNote('Kill me'); await ok(page);
  check('note gone from list', await page.$eval('#note-list', (e) => !e.textContent.includes('Kill me')));
  await page.$eval('#btn-bin', (b) => b.click()); await page.waitForSelector('#bin-modal:not(.hidden)');
  check('note in bin', (await binText(page)).includes('Kill me'));
  // second device sees the bin too
  const B = await dev();
  await B.goto(BASE, { waitUntil: 'networkidle0' });
  await B.type('#auth-email', email); await B.type('#auth-password', 'secret1'); await B.click('#btn-login');
  await B.waitForSelector('#home-screen:not(.hidden), #workspace:not(.hidden)'); await sleep(1500);
  await B.evaluate(() => document.querySelector(document.querySelector('#home-screen:not(.hidden)') ? '#btn-home-bin' : '#btn-bin').click());
  await sleep(500);
  check('bin synced to device B', (await binText(B)).includes('Kill me'));
  // restore
  await page.evaluate(() => [...document.querySelectorAll('#bin-list li button')].find((b) => b.textContent === 'Restore').click());
  await sleep(500);
  check('bin empty after restore', (await binText(page)).includes('empty'));
  await page.click('#bin-close'); await sleep(300);
  check('note restored with title', await page.$eval('#note-list', (e) => e.textContent.includes('Kill me')));
  // delete again, delete forever
  await delNote('Kill me'); await ok(page);
  await page.$eval('#btn-bin', (b) => b.click()); await sleep(300);
  await page.evaluate(() => [...document.querySelectorAll('#bin-list li button')].find((b) => b.textContent === 'Delete forever').click());
  await ok(page);
  check('deleted forever', (await binText(page)).includes('empty'));
  // empty bin with two items
  await delNote('Keep me'); await ok(page);
  await page.$eval('#btn-bin', (b) => b.click()); await sleep(300);
  check('keep me in bin', (await binText(page)).includes('Keep me'));
  await page.click('#bin-empty'); await ok(page);
  check('empty bin works', (await binText(page)).includes('empty'));
  await page.click('#bin-close');
  // home: hover lift + eased drift
  await page.click('#btn-home'); await sleep(900);
  await page.mouse.move(640, 400); await sleep(300);
  const lane = await page.$('.lane');
  const box = await lane.boundingBox();
  const y0 = box.y;
  await page.mouse.move(box.x + 40, box.y + 40); await sleep(600);
  const y1 = (await lane.boundingBox()).y;
  check('card lifts on hover', y1 < y0 - 5);
  // drift: after one big pointer jump, position should change gradually
  const probe = () => page.evaluate(() => { const s = document.querySelector('.home-stage'); const l = document.getElementById('lanes'); return s.scrollWidth > s.clientWidth ? s.scrollLeft : new window.DOMMatrix(window.getComputedStyle(l).transform).m41; });
  await page.mouse.move(10, 400); await sleep(1200);
  const a = await probe();
  await page.mouse.move(1270, 400); await sleep(40);
  const b = await probe(); await sleep(1500);
  const c = await probe();
  console.log('drift samples', a.toFixed(1), b.toFixed(1), c.toFixed(1));
  check('drift eases (not instant, still arrives)', Math.abs(c - a) > 5 && Math.abs(b - a) < Math.abs(c - a) * 0.6);
  // category modal animation + auto icon + manual pick + edit + tilt
  await page.click('.lane-add'); await page.waitForSelector('#cat-modal:not(.hidden)');
  const anim = await page.$eval('#cat-modal .ask-card', (e) => window.getComputedStyle(e).animationName);
  check('category modal animates', anim === 'popIn');
  const selKey = () => page.$eval('#cat-grid button.sel', (b) => b.title);
  await page.type('#cat-name', 'Daily log'); await sleep(100);
  check('auto icon: daily log -> calendar', (await selKey()) === 'calendar');
  await page.$eval('#cat-name', (i) => { i.value = ''; });
  await page.type('#cat-name', 'Reservations'); await sleep(100);
  check('auto icon: reservations -> ticket', (await selKey()) === 'ticket');
  await page.$eval('#cat-grid button[title="music"]', (b) => b.click());
  await page.type('#cat-name', ' x'); await sleep(100);
  check('manual pick sticks when name changes', (await selKey()) === 'music');
  await page.$eval('#cat-grid button[title="plane"]', (b) => b.click());
  await page.keyboard.press('Enter'); await sleep(700);
  check('category created', await page.$$eval('.lane', (l) => l.some((x) => x.textContent.includes('Reservations x'))));
  // edit icon on the lane
  await page.evaluate(() => [...document.querySelectorAll('.lane')].find((x) => x.textContent.includes('Reservations x')).querySelector('.lane-edit').click());
  await page.waitForSelector('#cat-modal:not(.hidden)');
  check('edit dialog shows saved icon', (await selKey()) === 'plane');
  await page.$eval('#cat-grid button[title="heart"]', (b) => b.click());
  await page.click('#cat-ok'); await sleep(700);
  // second device receives the icon via the server
  const C = await dev();
  await C.goto(BASE, { waitUntil: 'networkidle0' });
  await C.type('#auth-email', email); await C.type('#auth-password', 'secret1'); await C.click('#btn-login');
  await C.waitForSelector('#home-screen:not(.hidden), #workspace:not(.hidden)'); await sleep(1500);
  if (await C.$('#workspace:not(.hidden)')) await C.$eval('#btn-home', (b) => b.click());
  await sleep(600);
  const laneTitle = await C.evaluate(() => { const l = [...document.querySelectorAll('.lane')].find((x) => x.textContent.includes('Reservations x')); return l ? l.querySelector('.ico-tile svg path')?.getAttribute('d') : null; });
  check('icon synced to device C (heart path)', !!laneTitle && laneTitle.startsWith('M12 20s'));
  // 3D tilt
  const l0 = await page.$('.lane'); const bb = await l0.boundingBox();
  await page.mouse.move(bb.x + bb.width * 0.9, bb.y + bb.height * 0.1); await sleep(400);
  const vars = await l0.evaluate((e) => [e.style.getPropertyValue('--rx'), e.style.getPropertyValue('--ry')]);
  const tf = await l0.evaluate((e) => window.getComputedStyle(e).transform);
  console.log('tilt', vars.join(' '), tf.slice(0, 40));
  check('lane tilts toward pointer (rotateY>0, rotateX>0)', parseFloat(vars[1]) > 3 && parseFloat(vars[0]) > 2 && tf.startsWith('matrix3d'));
} catch (e) { console.log('FAIL', e.message); failures++; }
await browser.close(); srv.kill();
process.exit(failures ? 1 : 0);
