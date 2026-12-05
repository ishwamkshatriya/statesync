// Records a demo video of the StateSync UI animations (auth -> workspace ->
// create -> hover -> theme toggle). Output: test/shots/statesync-demo.webm
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const srv = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
  env: { ...process.env, PORT: '4262', DB: path.join(root, 'test', '.record.db') },
  stdio: 'ignore',
});
await sleep(900);

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1280,860'],
});
const ctx = await browser.createBrowserContext();
const page = await ctx.newPage();
await page.setViewport({ width: 1280, height: 860 });
page.on('dialog', (d) => d.accept('Hackathon'));

const out = path.join(root, 'test', 'shots', 'statesync-demo.webm');
await page.goto('http://127.0.0.1:4262', { waitUntil: 'networkidle0' });
const rec = await page.screencast({ path: out });

await sleep(3500); // auth card entrance + aurora drift
await page.type('#auth-email', `demo${Date.now()}@statesync.dev`, { delay: 45 });
await page.type('#auth-password', 'secret1', { delay: 45 });
await sleep(600);
await page.hover('#btn-register');
await sleep(500);
await page.click('#btn-register');
await page.waitForSelector('#home-screen:not(.hidden), #workspace:not(.hidden)');
if (await page.$('#home-screen:not(.hidden)')) {
  await sleep(2500); // let the lanes be seen
  await page.hover('#btn-open-all');
  await sleep(500);
  await page.click('#btn-open-all');
  await page.waitForSelector('#workspace:not(.hidden)');
}
await sleep(3000); // empty state ghost + sidebar slide-in

await page.hover('#btn-new-folder');
await sleep(400);
await page.click('#btn-new-folder'); // prompt auto-accepted: "Hackathon"
await sleep(1600);
await page.hover('#btn-new-note');
await sleep(400);
await page.click('#btn-new-note');
await page.waitForSelector('#editor:not(.hidden)');
await page.type('#note-title', 'Sync ideas', { delay: 90 });
await page.click('#note-content');
await page.type('#note-content', 'Offline first. Every device in step.', { delay: 35 });
await sleep(2200); // autosave + badge pulse back to "synced"

// hover motion over the list items
const li = await page.$('#note-list li');
if (li) { const b = await li.boundingBox(); await page.mouse.move(b.x + 10, b.y + 10, { steps: 12 }); await page.mouse.move(b.x + 90, b.y + 14, { steps: 12 }); }
await sleep(800);

// theme toggle to light and back (transition showcase)
await page.click('#btn-theme');
await sleep(1800);
await page.click('#btn-theme');
await sleep(1800);

await rec.stop();
await browser.close();
srv.kill();
fs.rmSync(path.join(root, 'test', '.record.db'), { force: true });
console.log('recorded', out, fs.statSync(out).size, 'bytes');
