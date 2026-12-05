// Cross-browser check via Playwright (Firefox + WebKit): register, sync to a
// second context, offline queue + reconnect, axe on workspace, mobile layout.
// Run: node test/xbrowser.test.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { firefox, webkit } from 'playwright';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4245;
const BASE = `http://127.0.0.1:${PORT}`;
const shotDir = path.join(root, 'test', 'shots');
fs.mkdirSync(shotDir, { recursive: true });

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`);
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.rmSync(path.join(root, 'test', '.xbrowser.db'), { force: true });
const srv = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
  env: { ...process.env, PORT: String(PORT), DB: path.join(root, 'test', '.xbrowser.db') },
  stdio: 'ignore',
});
await sleep(1000);

const axePath = require.resolve('axe-core/axe.min.js');

async function register(page, email) {
  await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 });
  await page.fill('#auth-email', email);
  await page.fill('#auth-password', 'secret1');
  await page.click('#btn-register');
  await page.waitForSelector('#home-screen:not(.hidden), #workspace:not(.hidden)', { timeout: 15000 });
  if (await page.$('#home-screen:not(.hidden)')) { await page.click('#btn-open-all'); await page.waitForSelector('#workspace:not(.hidden)', { timeout: 15000 }); }
}
async function login(page, email) {
  await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 });
  await page.fill('#auth-email', email);
  await page.fill('#auth-password', 'secret1');
  await page.click('#btn-login');
  await page.waitForSelector('#home-screen:not(.hidden), #workspace:not(.hidden)', { timeout: 15000 });
  if (await page.$('#home-screen:not(.hidden)')) { await page.click('#btn-open-all'); await page.waitForSelector('#workspace:not(.hidden)', { timeout: 15000 }); }
}

for (const [engineName, engine] of [['firefox', firefox], ['webkit', webkit]]) {
  let browser;
  try {
    browser = await engine.launch();
  } catch (e) {
    console.log(`SKIP  ${engineName}: launch failed - ${String(e).split('\n')[0].slice(0, 160)}`);
    continue;
  }
  try {
    const email = `xb${engineName}${Date.now()}@statesync.dev`;
    const ctxA = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: 'allow' });
    const A = await ctxA.newPage();
    A.on('dialog', (d) => d.accept('XB folder'));
    const consoleErrors = [];
    A.on('console', (m) => { if (m.type() === 'error' && !/net::|NS_ERROR|Failed to load resource/.test(m.text())) consoleErrors.push(m.text()); });
    A.on('pageerror', (e) => consoleErrors.push(String(e)));

    await register(A, email);
    check(`${engineName}: register + workspace`, true);
    await A.click('#btn-new-folder');
    await sleep(600);
    await A.click('#btn-new-note');
    await A.waitForSelector('#editor:not(.hidden)', { timeout: 10000 });
    await A.fill('#note-title', 'XB note');
    await A.fill('#note-content', 'Cross-browser body.');
    await sleep(1800);
    check(`${engineName}: note saved`, (await A.textContent('#sync-status')) === 'synced');

    // device B: fresh context, same account, resume
    const ctxB = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: 'allow' });
    const B = await ctxB.newPage();
    B.on('dialog', (d) => d.accept());
    await login(B, email);
    await sleep(1500);
    const bTitle = await B.inputValue('#note-title').catch(() => '');
    const bBody = await B.inputValue('#note-content').catch(() => '');
    check(`${engineName}: second device resumes note`, bTitle === 'XB note' && bBody.includes('Cross-browser'), `${bTitle}|${bBody.slice(0, 40)}`);

    // live sync B -> A
    await B.click('#note-content');
    await B.type('#note-content', ' from-B');
    await sleep(1800);
    check(`${engineName}: live sync second->first`, (await A.inputValue('#note-content')).includes('from-B'));

    // offline queue + reconnect on A
    await ctxA.setOffline(true);
    await A.click('#note-content');
    await A.type('#note-content', ' offline-A');
    await sleep(600);
    await ctxA.setOffline(false);
    await sleep(2500);
    await B.reload({ waitUntil: 'domcontentloaded' });
    await sleep(2000);
    const bBody2 = await B.inputValue('#note-content').catch(() => '');
    check(`${engineName}: offline edit syncs after reconnect`, bBody2.includes('offline-A'), bBody2.slice(-60));

    // axe + mobile overflow
    await A.addScriptTag({ path: axePath });
    const violations = await A.evaluate(async () => {
      const r = await window.axe.run(document, { resultTypes: ['violations'] });
      return r.violations.map((v) => v.id);
    });
    check(`${engineName}: axe workspace clean`, violations.length === 0, violations.join(','));
    await A.setViewportSize({ width: 390, height: 844 });
    await sleep(500);
    const overflow = await A.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${engineName}: no horizontal overflow (mobile 390px)`, overflow <= 0, `overflow=${overflow}px`);
    await A.screenshot({ path: path.join(shotDir, `xb-${engineName}-mobile.png`) });
    check(`${engineName}: no console/page errors`, consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
    await ctxA.close(); await ctxB.close();
  } catch (e) {
    check(`${engineName}: suite completed`, false, String(e).split('\n')[0].slice(0, 200));
  }
  await browser.close();
}

srv.kill('SIGKILL');
fs.rmSync(path.join(root, 'test', '.xbrowser.db'), { force: true });
console.log(failures ? `XBROWSER FAILURES: ${failures}` : 'XBROWSER: all checks passed');
process.exit(failures ? 1 : 0);
