// Auth features test: email/password, phone OTP (dev mode), TOTP 2FA,
// OAuth endpoints rejecting bad tokens, MFA challenge flow.
// Run: node test/auth.test.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4247;
const BASE = `http://127.0.0.1:${PORT}`;
const dbFile = path.join(root, 'test', '.auth-test.db');
fs.rmSync(dbFile, { force: true });

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`);
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = async (p, body, token) => {
  const res = await fetch(BASE + p, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
};
const get = async (p, token) => {
  const res = await fetch(BASE + p, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.status, data: await res.json() };
};

const srv = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
  env: { ...process.env, PORT: String(PORT), DB: dbFile },
  stdio: 'ignore',
});
await sleep(800);

const email = `auth${Date.now()}@statesync.dev`;

// email/password basics
let r = await post('/api/register', { email, password: 'secret1', device: 'test' });
check('register works', r.status === 200 && !!r.data.token);
r = await post('/api/register', { email, password: 'secret1', device: 'test' });
check('duplicate register rejected', r.status === 409);
r = await post('/api/login', { email, password: 'wrong', device: 'test' });
check('wrong password rejected', r.status === 401);
r = await post('/api/login', { email, password: 'secret1', device: 'test' });
check('login works (no 2FA yet)', r.status === 200 && !!r.data.token && !r.data.mfa_required);
const token = r.data.token;

// TOTP 2FA setup + enable + MFA login + backup codes
r = await post('/api/2fa/setup', {}, token);
check('2FA setup returns secret', r.status === 200 && /^[A-Z2-7]{20,}$/.test(r.data.secret), JSON.stringify(r.data));
const secret = r.data.secret;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32dec(str) {
  let bits = 0, value = 0; const out = [];
  for (const c of str) { const i = B32.indexOf(c); value = (value << 5) | i; bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
const totp = (t = Math.floor(Date.now() / 30000)) => {
  const h = crypto.createHmac('sha1', b32dec(secret)).update((() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(t)); return b; })()).digest();
  const o = h[19] & 0xf;
  return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1000000).padStart(6, '0');
};
r = await post('/api/2fa/enable', { code: '000000' }, token);
check('2FA enable rejects wrong code', r.status === 401);
r = await post('/api/2fa/enable', { code: totp() }, token);
check('2FA enable works, backup codes returned', r.status === 200 && Array.isArray(r.data.backup_codes) && r.data.backup_codes.length === 8);
const backup = r.data.backup_codes[0];
r = await get('/api/auth/me', token);
check('me shows totp_enabled', r.status === 200 && r.data.totp_enabled === true);
r = await post('/api/login', { email, password: 'secret1', device: 'test2' });
check('login now requires MFA', r.status === 200 && r.data.mfa_required === true && !!r.data.mfa_token);
const mfaToken = r.data.mfa_token;
r = await post('/api/auth/mfa', { mfa_token: mfaToken, code: '000000' });
check('MFA rejects wrong code', r.status === 401);
r = await post('/api/auth/mfa', { mfa_token: mfaToken, code: backup });
check('backup code works (single use)', r.status === 200 && !!r.data.token);
r = await post('/api/login', { email, password: 'secret1', device: 'test2' });
r = await post('/api/auth/mfa', { mfa_token: r.data.mfa_token, code: backup });
check('backup code cannot be reused', r.status === 401);
r = await post('/api/login', { email, password: 'secret1', device: 'test2' });
r = await post('/api/auth/mfa', { mfa_token: r.data.mfa_token, code: totp() });
check('MFA with authenticator code works', r.status === 200 && !!r.data.token);

// phone OTP (dev mode)
r = await post('/api/auth/otp/request', { phone: '+919999999999' });
check('OTP request returns dev code', r.status === 200 && r.data.dev === true && /^\d{6}$/.test(r.data.dev_code), JSON.stringify(r.data));
r = await post('/api/auth/otp/verify', { phone: '+919999999999', code: '000000', device: 'test' });
check('OTP wrong code rejected (or coincidental)', r.status === 401 || r.data.dev_code === '000000');
r = await post('/api/auth/otp/request', { phone: '+919999999999' });
const code = r.data.dev_code;
r = await post('/api/auth/otp/verify', { phone: '+919999999999', code, device: 'test' });
check('OTP verify creates account + session', r.status === 200 && !!r.data.token);

// OAuth endpoints exist and reject junk
r = await get('/api/auth/config');
check('auth config endpoint responds', r.status === 200 && r.data.phoneOtp === true && r.data.phoneOtpDevMode === true);
r = await post('/api/auth/google', { id_token: 'junk', device: 'test' });
check('google rejects bad token/config', r.status === 400 || r.status === 401);
{
  const res = await fetch(BASE + '/api/auth/apple', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  check('apple sign-in removed (404)', res.status === 404);
}

// production mode disables demo OTP
srv.kill('SIGKILL');
await sleep(400);
const srv2 = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
  env: { ...process.env, PORT: String(PORT), DB: dbFile, NODE_ENV: 'production' },
  stdio: 'ignore',
});
await sleep(800);
r = await get('/api/auth/config');
check('production: demo OTP off in config', r.status === 200 && r.data.phoneOtp === false);
{
  const res = await fetch(BASE + '/api/auth/otp/request', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone: '+919999999999' }) });
  check('production: OTP request refused', res.status === 403);
}
srv2.kill('SIGKILL');
fs.rmSync(dbFile, { force: true });
console.log(failures ? `AUTH FAILURES: ${failures}` : 'AUTH: all checks passed');
process.exit(failures ? 1 : 0);
