// Extra auth: Google ID-token sign-in, phone OTP (demo mode), TOTP 2FA.
// Only free providers: Google needs a free OAuth client ID (GOOGLE_CLIENT_ID
// env). Phone OTP is a DEMO-ONLY flow: the code is shown on screen, which
// means anyone can log in as any phone number. It is therefore enabled only
// outside production (local dev/demo). Set STATESYNC_ALLOW_DEMO_OTP=1 to force
// it on (e.g. a throwaway demo deploy with synthetic data only).
const crypto = require('crypto');

// ---------- base32 + TOTP (RFC 6238) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  let bits = 0, value = 0; const out = [];
  for (const c of str.replace(/=+$/, '').toUpperCase()) {
    const idx = B32.indexOf(c);
    if (idx < 0) continue;
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function totpCode(secretB32, timeStep = Math.floor(Date.now() / 30000)) {
  const key = base32Decode(secretB32);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(timeStep));
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[19] & 0xf;
  const code = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(code % 1000000).padStart(6, '0');
}
function totpOk(secretB32, code) {
  const t = Math.floor(Date.now() / 30000);
  return [t - 1, t, t + 1].some((s) => totpCode(secretB32, s) === String(code || '').trim());
}
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

// ---------- OIDC ID-token verification (Google + Apple) ----------
const jwksCache = new Map();
async function getJwk(jwksUri, kid) {
  const hit = jwksCache.get(jwksUri);
  if (hit && hit.exp > Date.now()) return hit.keys.find((k) => k.kid === kid);
  const res = await fetch(jwksUri);
  if (!res.ok) throw new Error('could not load identity provider keys');
  const data = await res.json();
  jwksCache.set(jwksUri, { keys: data.keys, exp: Date.now() + 3600e3 });
  return data.keys.find((k) => k.kid === kid);
}
async function verifyIdToken(token, { issuers, audience, jwksUri }) {
  const [h, p, s] = String(token || '').split('.');
  if (!h || !p || !s) throw new Error('malformed token');
  const header = JSON.parse(Buffer.from(h, 'base64url').toString());
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
  const jwk = await getJwk(jwksUri, header.kid);
  if (!jwk) throw new Error('unknown signing key');
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'));
  if (!ok) throw new Error('bad signature');
  if (!issuers.includes(payload.iss)) throw new Error('bad issuer');
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audience || !aud.includes(audience)) throw new Error('bad audience');
  if (!payload.exp || payload.exp * 1000 < Date.now()) throw new Error('token expired');
  return payload;
}

module.exports = function attachAuthExt(app, db, { startSession, auth }) {
  const q = {
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    userByGoogle: db.prepare('SELECT * FROM users WHERE google_sub = ?'),
    userByPhone: db.prepare('SELECT * FROM users WHERE phone = ?'),
    insertUser: db.prepare('INSERT INTO users(id, email, pass_hash, created_at, google_sub, apple_sub, phone) VALUES(?,?,?,?,?,?,?)'),
    linkGoogle: db.prepare('UPDATE users SET google_sub = ? WHERE id = ?'),
    upsertOtp: db.prepare('INSERT INTO otps(phone, code_hash, expires_at) VALUES(?,?,?) ON CONFLICT(phone) DO UPDATE SET code_hash=excluded.code_hash, expires_at=excluded.expires_at'),
    otp: db.prepare('SELECT * FROM otps WHERE phone = ?'),
    dropOtp: db.prepare('DELETE FROM otps WHERE phone = ?'),
    setTotpSecret: db.prepare('UPDATE users SET totp_secret = ? WHERE id = ?'),
    enableTotp: db.prepare("UPDATE users SET totp_enabled = 1, backup_hashes = ? WHERE id = ?"),
    disableTotp: db.prepare("UPDATE users SET totp_enabled = 0, totp_secret = NULL, backup_hashes = NULL WHERE id = ?"),
    userById: db.prepare('SELECT * FROM users WHERE id = ?'),
    setBackups: db.prepare('UPDATE users SET backup_hashes = ? WHERE id = ?'),
  };
  const mfaTokens = new Map(); // token -> { userId, device, exp }

  const googleId = process.env.GOOGLE_CLIENT_ID || '';
  const demoOtpAllowed = process.env.NODE_ENV !== 'production' || process.env.STATESYNC_ALLOW_DEMO_OTP === '1';
  app.get('/api/auth/config', (_req, res) => {
    res.json({ google: !!googleId, googleClientId: googleId || null, apple: false, appleClientId: null, phoneOtp: demoOtpAllowed, phoneOtpDevMode: demoOtpAllowed });
  });

  app.get('/api/auth/me', auth, (req, res) => {
    const u = q.userById.get(req.userId);
    res.json({ email: u.email, phone: u.phone || null, google: !!u.google_sub, totp_enabled: !!u.totp_enabled });
  });

  async function oauthLogin(res, { provider, payload, device }) {
    const sub = payload.sub;
    const email = payload.email || null;
    let user = q.userByGoogle.get(sub);
    if (!user && email) user = q.userByEmail.get(email);
    if (!user) {
      const id = crypto.randomUUID();
      q.insertUser.run(id, email || `${provider}:${sub}`, `oauth:${crypto.randomBytes(16).toString('hex')}`, Date.now(),
        provider === 'google' ? sub : null, provider === 'apple' ? sub : null, null);
      user = q.userById.get(id);
    } else if (!user.google_sub) q.linkGoogle.run(sub, user.id);
    return res.json(startSession(user.id, device));
  }

  app.post('/api/auth/google', async (req, res) => {
    if (!googleId) return res.status(400).json({ error: 'Google sign-in is not configured on this server' });
    try {
      const payload = await verifyIdToken((req.body || {}).id_token, {
        issuers: ['accounts.google.com', 'https://accounts.google.com'], audience: googleId,
        jwksUri: 'https://www.googleapis.com/oauth2/v3/certs',
      });
      await oauthLogin(res, { provider: 'google', payload, device: (req.body || {}).device });
    } catch (e) { res.status(401).json({ error: `Google sign-in failed: ${e.message}` }); }
  });

  app.post('/api/auth/otp/request', async (req, res) => {
    if (!demoOtpAllowed) return res.status(403).json({ error: 'phone sign-in is disabled on this server' });
    const phone = String((req.body || {}).phone || '').replace(/[^\d+]/g, '');
    if (phone.length < 8) return res.status(400).json({ error: 'enter a valid phone number with country code' });
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    q.upsertOtp.run(phone, sha256(code), Date.now() + 5 * 60e3);
    res.json({ ok: true, dev: true, dev_code: code });
  });

  app.post('/api/auth/otp/verify', (req, res) => {
    if (!demoOtpAllowed) return res.status(403).json({ error: 'phone sign-in is disabled on this server' });
    const { phone, code, device } = req.body || {};
    const row = phone && q.otp.get(String(phone).replace(/[^\d+]/g, ''));
    if (!row || row.expires_at < Date.now()) return res.status(401).json({ error: 'wrong or expired code' });
    if (row.code_hash !== sha256(String(code || '').trim())) {
      if (row.attempts >= 4) { q.dropOtp.run(row.phone); return res.status(401).json({ error: 'too many tries, request a new code' }); }
      db.prepare('UPDATE otps SET attempts = attempts + 1 WHERE phone = ?').run(row.phone);
      return res.status(401).json({ error: 'wrong or expired code' });
    }
    q.dropOtp.run(row.phone);
    let user = q.userByPhone.get(row.phone);
    if (!user) {
      const id = crypto.randomUUID();
      q.insertUser.run(id, `phone:${row.phone}`, `otp:${crypto.randomBytes(16).toString('hex')}`, Date.now(), null, null, row.phone);
      user = q.userById.get(id);
    }
    res.json(startSession(user.id, device));
  });

  // ---------- TOTP 2FA ----------
  app.post('/api/2fa/setup', auth, (req, res) => {
    const secret = base32Encode(crypto.randomBytes(20));
    q.setTotpSecret.run(secret, req.userId);
    const u = q.userById.get(req.userId);
    res.json({ secret, otpauth_url: `otpauth://totp/StateSync:${encodeURIComponent(u.email)}?secret=${secret}&issuer=StateSync` });
  });
  app.post('/api/2fa/enable', auth, (req, res) => {
    const u = q.userById.get(req.userId);
    if (!u.totp_secret) return res.status(400).json({ error: 'run setup first' });
    if (!totpOk(u.totp_secret, (req.body || {}).code)) return res.status(401).json({ error: 'wrong code' });
    const backups = Array.from({ length: 8 }, () => crypto.randomBytes(4).toString('hex'));
    q.enableTotp.run(JSON.stringify(backups.map(sha256)), req.userId);
    res.json({ ok: true, backup_codes: backups });
  });
  app.post('/api/2fa/disable', auth, (req, res) => {
    const u = q.userById.get(req.userId);
    if (!u.totp_enabled || !totpOk(u.totp_secret, (req.body || {}).code)) return res.status(401).json({ error: 'wrong code' });
    q.disableTotp.run(req.userId);
    res.json({ ok: true });
  });
  // Called by /api/login in index.js when the account has 2FA on.
  function beginMfa(user, device) {
    const token = crypto.randomBytes(24).toString('hex');
    mfaTokens.set(token, { userId: user.id, device, exp: Date.now() + 5 * 60e3 });
    return { mfa_required: true, mfa_token: token };
  }
  app.post('/api/auth/mfa', (req, res) => {
    const { mfa_token, code } = req.body || {};
    const m = mfa_token && mfaTokens.get(mfa_token);
    if (!m || m.exp < Date.now()) return res.status(401).json({ error: 'sign-in timed out, log in again' });
    const u = q.userById.get(m.userId);
    const input = String(code || '').trim();
    const backups = JSON.parse(u.backup_hashes || '[]');
    const bi = backups.indexOf(sha256(input));
    if (totpOk(u.totp_secret, input)) {
      mfaTokens.delete(mfa_token);
      return res.json(startSession(u.id, m.device));
    }
    if (bi >= 0) { // backup code: single use
      backups.splice(bi, 1);
      q.setBackups.run(JSON.stringify(backups), u.id);
      mfaTokens.delete(mfa_token);
      return res.json(startSession(u.id, m.device));
    }
    res.status(401).json({ error: 'wrong code' });
  });

  return { beginMfa, totpOk };
};
