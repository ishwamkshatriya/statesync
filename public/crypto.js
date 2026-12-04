// Client-side PIN crypto for private notes.
// PBKDF2(SHA-256) derives an AES-GCM key from the PIN; the server only ever
// stores ciphertext for private notes. The synced "pin" state entry holds
// {salt, verifier, iterations} so the same PIN unlocks on every device.
// Losing the PIN means losing the private notes - there is no recovery.

const ITERATIONS = 120000;

export const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function derivePinKey(pin, saltB64, iterations = ITERATIONS) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: unb64(saltB64), iterations }, base, 256
  );
  const keyBytes = new Uint8Array(bits);
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { key, keyBytes };
}

export async function verifierFor(keyBytes) {
  return b64(await crypto.subtle.digest('SHA-256', keyBytes));
}

export function newSalt() {
  return b64(crypto.getRandomValues(new Uint8Array(16)));
}

export async function encryptPayload(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj))
  );
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv);
  out.set(new Uint8Array(ct), 12);
  return b64(out);
}

export async function decryptPayload(key, b64s) {
  const raw = unb64(b64s);
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12)
  );
  return JSON.parse(new TextDecoder().decode(pt));
}

export { ITERATIONS };
