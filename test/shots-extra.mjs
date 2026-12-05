import { spawn } from 'node:child_process';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
const root = process.cwd();
const srv = spawn(process.execPath, [path.join(root,'server','index.js')], { env: {...process.env, PORT:'4251', DB: path.join(root,'test','.shots.db')}, stdio:'ignore'});
await new Promise(r=>setTimeout(r,800));
const b = await puppeteer.launch({executablePath:'/usr/bin/google-chrome', headless:'new', args:['--no-sandbox','--disable-dev-shm-usage']});
const p = await (await b.createBrowserContext()).newPage();
await p.setViewport({width:1280,height:860});
await p.goto('http://127.0.0.1:4251', {waitUntil:'networkidle0'});
await new Promise(r=>setTimeout(r,1500));
await p.screenshot({path:'test/shots/auth-screen.png'});
await p.type('#auth-email',`shots${Date.now()}@x.dev`); await p.type('#auth-password','secret1');
await p.click('#btn-register');
await p.waitForSelector('#home-screen:not(.hidden), #workspace:not(.hidden)');
if (await p.$('#home-screen:not(.hidden)')) {
  await new Promise(r=>setTimeout(r,1200));
  await p.screenshot({path:'test/shots/home.png'});
  await p.click('#btn-open-all');
  await p.waitForSelector('#workspace:not(.hidden)');
}
await new Promise(r=>setTimeout(r,1800));
await p.screenshot({path:'test/shots/empty-state.png'});
await b.close(); srv.kill();
console.log('done');
