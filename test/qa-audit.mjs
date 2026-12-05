// Quality audit: axe-core accessibility (auth + workspace, desktop + mobile),
// console/page errors through a full flow, offline shell + queue, mobile
// horizontal overflow, and Lighthouse (desktop + mobile) on the auth page.
// Run: node test/qa-audit.mjs   (requires system Chrome, axe-core, lighthouse)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';
import lighthouse from 'lighthouse';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4241;
const BASE = `http://127.0.0.1:${PORT}`;
const dbFile = path.join(root, 'test', '.qa-audit.db');
const shotDir = path.join(root, 'test', 'shots');
fs.rmSync(dbFile, { force: true });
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
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 860 });
page.on('dialog', async (d) => { await d.accept(d.type() === 'prompt' ? 'QA folder' : undefined); });

const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_INTERNET_DISCONNECTED')) consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(String(e)));

const axePath = require.resolve('axe-core/axe.min.js');
const runAxe = async (label) => {
  await page.addScriptTag({ path: axePath });
  const res = await page.evaluate(async () => {
    const r = await window.axe.run(document, { resultTypes: ['violations'] });
    return r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target[0]).join(', ')}`);
  });
  check(`axe: ${label}`, res.length === 0, res.slice(0, 6).join(' | '));
  return res;
};

const email = `qa${Date.now()}@statesync.dev`;

// --- auth view: axe + desktop overflow ---
await page.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
await sleep(2800); // intro splash + entrance animations settle
await runAxe('auth view (desktop)');
let overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('no horizontal overflow on auth (desktop 1280)', overflow <= 0, `overflow=${overflow}px`);

// --- login, build workspace ---
await page.type('#auth-email', email);
await page.type('#auth-password', 'secret1');
await page.click('#btn-register');
await page.waitForSelector('#home-screen:not(.hidden), #workspace:not(.hidden)', { timeout: 15000 });
if (await page.$('#home-screen:not(.hidden)')) { await sleep(1000); await runAxe('home (desktop)'); await page.click('#btn-open-all'); await page.waitForSelector('#workspace:not(.hidden)', { timeout: 15000 }); }
await page.click('#btn-new-folder');
await sleep(600);
await page.click('#btn-new-note');
await page.waitForSelector('#editor:not(.hidden)', { timeout: 10000 });
await page.type('#note-title', 'QA note');
await page.click('#note-content');
await page.type('#note-content', 'Quality audit body text.');
await sleep(1800);
await runAxe('workspace (desktop)');
overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('no horizontal overflow on workspace (desktop 1280)', overflow <= 0, `overflow=${overflow}px`);

// --- offline: SW shell + IndexedDB content + outbox queue ---
const swReady = await page.evaluate(async () => {
  if (!('serviceWorker' in navigator)) return 'no-sw';
  const reg = await navigator.serviceWorker.getRegistration();
  return reg && reg.active ? 'active' : 'not-active';
});
check('service worker active', swReady === 'active', swReady);
const cdp = await page.createCDPSession();
await cdp.send('Network.enable');
await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
await sleep(2500);
const offlineState = await page.evaluate(() => ({
  ws: !!document.querySelector('#workspace'),
  title: document.querySelector('#note-title')?.value || '',
  body: document.querySelector('#note-content')?.value || '',
}));
check('offline reload: workspace renders from SW', offlineState.ws, JSON.stringify(offlineState));
check('offline reload: open note content restored', offlineState.title === 'QA note' && offlineState.body.includes('Quality audit'), JSON.stringify(offlineState));
await page.screenshot({ path: path.join(shotDir, 'qa-offline.png') });
// queue an edit while offline, go back online, confirm sync
await page.click('#note-content');
await page.type('#note-content', ' offline-edit');
await sleep(600);
await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await sleep(2500);
// verify the offline edit reached the server: fresh context, same account
const ctx2 = await browser.createBrowserContext();
const page2 = await ctx2.newPage();
page2.on('dialog', async (d) => { await d.accept(); });
await page2.goto(BASE, { waitUntil: 'networkidle0', timeout: 60000 });
await page2.type('#auth-email', email);
await page2.type('#auth-password', 'secret1');
await page2.click('#btn-login');
await page2.waitForSelector('#home-screen:not(.hidden), #workspace:not(.hidden)', { timeout: 15000 });
if (await page2.$('#home-screen:not(.hidden)')) { await page2.click('#btn-open-all'); await page2.waitForSelector('#workspace:not(.hidden)', { timeout: 15000 }); }
await sleep(1500);
const seen = await page2.evaluate(() => (document.querySelector('#note-content')?.value || '') + '|' + (document.querySelector('#note-list')?.textContent || ''));
check('offline edit synced after reconnect (seen on second device)', seen.includes('offline-edit'), seen.slice(0, 120));
await ctx2.close();

// --- mobile viewport: axe + overflow + usable UI ---
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
await sleep(800);
await runAxe('workspace (mobile 390px)');
overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('no horizontal overflow (mobile 390px)', overflow <= 0, `overflow=${overflow}px`);
await page.screenshot({ path: path.join(shotDir, 'qa-mobile.png') });

// --- console errors over the whole flow ---
check('no console/page errors in flow', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));

await browser.close();

// --- Lighthouse (desktop + mobile) on the auth page ---
const lhRun = process.env.QA_ONLY_DESKTOP ? [['desktop', 'desktop']] : [['desktop', 'desktop'], ['mobile', 'mobile']];
if (process.env.QA_SKIP_LH) { console.log('QA: lighthouse skipped'); srv.kill('SIGKILL'); fs.rmSync(dbFile, { force: true }); process.exit(failures ? 1 : 0); }
const chrome = spawn('/usr/bin/google-chrome', ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--remote-debugging-port=9223', 'about:blank'], { stdio: 'ignore' });
await sleep(1500);
for (const [label, formFactor] of lhRun) {
  try {
    const res = await lighthouse(BASE, {
      port: 9223, output: 'json', logLevel: 'error', formFactor,
      onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
      screenEmulation: formFactor === 'mobile' ? { mobile: true, width: 390, height: 844, deviceScaleFactor: 3, disabled: false } : { mobile: false, width: 1350, height: 940, deviceScaleFactor: 1, disabled: false },
    });
    const c = Object.fromEntries(Object.entries(res.lhr.categories).map(([k, v]) => [k, Math.round(v.score * 100)]));
    console.log(`Lighthouse ${label}: ${JSON.stringify(c)}`);
    check(`lighthouse ${label}: accessibility >= 90`, c.accessibility >= 90, String(c.accessibility));
    check(`lighthouse ${label}: best-practices >= 80`, c['best-practices'] >= 80, String(c['best-practices']));
    fs.writeFileSync(path.join(shotDir, `lighthouse-${label}.json`), JSON.stringify(res.lhr));
  } catch (e) {
    check(`lighthouse ${label} ran`, false, String(e).slice(0, 200));
  }
}
chrome.kill('SIGKILL');
srv.kill('SIGKILL');
fs.rmSync(dbFile, { force: true });
console.log(failures ? `QA FAILURES: ${failures}` : 'QA: all checks passed');
process.exit(failures ? 1 : 0);
