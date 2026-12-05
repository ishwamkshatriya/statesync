// Native dialogs are dismissed (as in sandboxed previews). New folder, new category,
// delete note and delete folder must still work through the in-app dialog.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4241, BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (n, c) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}`); if (!c) failures++; };
const srv = spawn(process.execPath, [path.join(root, 'server', 'index.js')], { env: { ...process.env, PORT: String(PORT), DB: path.join(root, 'test', '.dialogs-test.db') }, stdio: 'ignore' });
await sleep(800);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
try {
  const page = await (await browser.createBrowserContext()).newPage();
  await page.setViewport({ width: 1280, height: 860 });
  let native = 0;
  page.on('dialog', async (d) => { native++; await d.dismiss(); });
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.type('#auth-email', `d${Date.now()}@x.dev`);
  await page.type('#auth-password', 'secret1');
  await page.click('#btn-register');
  await page.waitForSelector('#home-screen:not(.hidden), #workspace:not(.hidden)');
  await sleep(500);
  // new category from home
  const add = await page.$('.lane-add');
  check('home has New category', !!add);
  await add.click();
  await page.type('#ask-input', 'Ideas');
  await page.click('#ask-ok');
  await sleep(700);
  check('category created', await page.$$eval('.lane', (l) => l.some((x) => x.textContent.includes('Ideas'))));
  await page.$$eval('.lane', (l) => l.find((x) => x.textContent.includes('Ideas')).click());
  await page.waitForSelector('#workspace:not(.hidden)');
  // note
  await page.click('#btn-new-note');
  await page.waitForSelector('#editor:not(.hidden)');
  await page.type('#note-title', 'Temp');
  await sleep(1500);
  check('note listed', await page.$eval('#note-list', (e) => e.textContent.includes('Temp')));
  await page.$eval('#note-list [title="Delete note"]', (b) => b.click());
  await page.waitForSelector('#ask-modal:not(.hidden)');
  await page.click('#ask-ok');
  await sleep(700);
  check('note deleted', await page.$eval('#note-list', (e) => !e.textContent.includes('Temp')));
  // folder
  await page.$eval('#folder-list [title="Delete folder"]', (b) => b.click());
  await page.waitForSelector('#ask-modal:not(.hidden)');
  await page.click('#ask-ok');
  await sleep(700);
  check('folder deleted', await page.$eval('#folder-list', (e) => !e.textContent.includes('Ideas')));
  check('no native dialogs used', native === 0);
} catch (e) { console.log('FAIL', e.message); failures++; }
await browser.close(); srv.kill();
process.exit(failures ? 1 : 0);
