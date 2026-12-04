// StateSync UI: folders + notes + synced working state.
// Working state (open note, selected folder, scroll position, theme) syncs
// through the same outbox/pull pipeline, so a second device resumes exactly
// where this one left off.
import { sync } from './sync.js';
import { idb } from './idb.js';
import { derivePinKey, verifierFor, newSalt, encryptPayload, decryptPayload, ITERATIONS } from './crypto.js';

const $ = (sel) => document.querySelector(sel);
const els = {
  auth: $('#auth-screen'), workspace: $('#workspace'),
  email: $('#auth-email'), password: $('#auth-password'), authError: $('#auth-error'),
  connBadge: $('#conn-badge'), syncStatus: $('#sync-status'),
  folderList: $('#folder-list'), noteList: $('#note-list'),
  empty: $('#empty-state'), editor: $('#editor'), lockedPanel: $('#locked-panel'),
  pinModal: $('#pin-modal'), pinTitle: $('#pin-title'), pinSub: $('#pin-sub'),
  pinInput: $('#pin-input'), pinInput2: $('#pin-input2'), pinError: $('#pin-error'), pinSubmit: $('#pin-submit'),
  title: $('#note-title'), content: $('#note-content'), meta: $('#note-meta'),
  conflictBanner: $('#conflict-banner'), conflictModal: $('#conflict-modal'),
  conflictMine: $('#conflict-mine'), conflictTheirs: $('#conflict-theirs'),
};

let current = { folderId: null, noteId: null };
let lastInputAt = 0; // last keystroke in the editor; protects in-flight typing
let pinKey = null;          // AES-GCM key, memory only - locks again on reload
let pinMeta = null;         // {salt, verifier, iterations} from synced state
const plain = new Map();    // noteId -> {t, c, v} decrypted cache for this session
const PRIVATE_TITLE = '🔒 Private note';
let notes = new Map();
let folders = new Map();
let saveTimers = {};
let activeConflict = null;

// ---------- helpers ----------
const debounce = (key, fn, ms) => {
  clearTimeout(saveTimers[key]);
  saveTimers[key] = setTimeout(fn, ms);
};
const fmtTime = (ts) => new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

// ---------- auth ----------
async function doAuth(path) {
  els.authError.textContent = '';
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: els.email.value.trim(),
        password: els.password.value,
        device: `${navigator.platform || 'device'} · ${(navigator.userAgent.match(/(Chrome|Firefox|Safari|Edg)[\/\d]*/) || ['browser'])[0]}`,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'failed');
    if (data.mfa_required) {
      pendingMfa = data.mfa_token;
      $('#mfa-row').classList.remove('hidden');
      els.authError.textContent = 'This account has 2FA. Enter your authenticator or backup code.';
      return;
    }
    await sync.saveSession(data.token, els.email.value.trim());
    enterWorkspace();
  } catch (e) {
    els.authError.textContent = e.message;
  }
}
let pendingMfa = null;
$('#btn-mfa').onclick = async () => {
  els.authError.textContent = '';
  try {
    const res = await fetch('/api/auth/mfa', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mfa_token: pendingMfa, code: $('#mfa-input').value.trim() }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'failed');
    await sync.saveSession(data.token, els.email.value.trim());
    enterWorkspace();
  } catch (e) { els.authError.textContent = e.message; }
};

// ---------- OAuth (Google / Apple) + phone OTP ----------
async function oauthLogin(path, idToken) {
  els.authError.textContent = '';
  try {
    const res = await fetch(path, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id_token: idToken, device: navigator.userAgent.split(') ')[0].slice(0, 60) }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'failed');
    await sync.saveSession(data.token, els.email.value.trim() || 'oauth');
    enterWorkspace();
  } catch (e) { els.authError.textContent = e.message; }
}
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src; el.onload = resolve; el.onerror = reject;
    document.head.appendChild(el);
  });
}
async function initAuthProviders() {
  let cfg;
  try { cfg = await (await fetch('/api/auth/config')).json(); } catch (_) { return; }
  if (cfg.google) $('#oauth-row').classList.remove('hidden');
  if (!cfg.phoneOtp) { $('#phone-row').classList.add('hidden'); const d = $('#phone-row').previousElementSibling; if (d && d.classList.contains('divider')) d.classList.add('hidden'); }
  if (cfg.google) {
    $('#google-btn').classList.remove('hidden');
    try {
      await loadScript('https://accounts.google.com/gsi/client');
      google.accounts.id.initialize({ client_id: cfg.googleClientId, callback: (r) => oauthLogin('/api/auth/google', r.credential) });
      google.accounts.id.renderButton($('#google-btn'), { theme: 'filled_black', size: 'large', width: 260 });
    } catch (_) { $('#google-btn').classList.add('hidden'); }
  }
}
initAuthProviders();

$('#btn-send-code').onclick = async () => {
  els.authError.textContent = '';
  try {
    const res = await fetch('/api/auth/otp/request', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: $('#phone-input').value.trim() }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'failed');
    $('#otp-input').classList.remove('hidden');
    $('#btn-verify-otp').classList.remove('hidden');
    const hint = $('#otp-hint');
    hint.classList.remove('hidden');
    hint.textContent = data.dev ? `Dev mode (no SMS provider configured): your code is ${data.dev_code}` : 'Code sent by SMS.';
  } catch (e) { els.authError.textContent = e.message; }
};
$('#btn-verify-otp').onclick = async () => {
  els.authError.textContent = '';
  try {
    const res = await fetch('/api/auth/otp/verify', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: $('#phone-input').value.trim(), code: $('#otp-input').value.trim(), device: 'phone-otp' }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'failed');
    await sync.saveSession(data.token, $('#phone-input').value.trim());
    enterWorkspace();
  } catch (e) { els.authError.textContent = e.message; }
};

// ---------- 2FA settings ----------
function tfaShow(step) {
  for (const id of ['tfa-step-setup', 'tfa-step-backup', 'tfa-step-disable'])
    $('#' + id).classList.toggle('hidden', id !== step);
  $('#tfa-modal').classList.remove('hidden');
}
$('#btn-2fa').onclick = async () => {
  try {
    const me = await (await sync.api('GET', '/api/auth/me')).json();
    if (me.totp_enabled) { tfaShow('tfa-step-disable'); return; }
    const r = await sync.api('POST', '/api/2fa/setup');
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'setup failed');
    $('#tfa-secret').textContent = data.secret;
    const qrEl = $('#tfa-qr');
    qrEl.innerHTML = '';
    if (window.qrcode) {
      const qr = window.qrcode(0, 'M');
      qr.addData(data.otpauth_url); qr.make();
      qrEl.innerHTML = qr.createSvgTag(4, 0);
    }
    tfaShow('tfa-step-setup');
  } catch (e) { alert(e.message); }
};
$('#tfa-enable').onclick = async () => {
  $('#tfa-error').textContent = '';
  try {
    const r = await sync.api('POST', '/api/2fa/enable', { code: $('#tfa-code').value.trim() });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'failed');
    $('#tfa-backups').textContent = data.backup_codes.join('\n');
    tfaShow('tfa-step-backup');
  } catch (e) { $('#tfa-error').textContent = e.message; }
};
$('#tfa-disable').onclick = async () => {
  $('#tfa-disable-error').textContent = '';
  try {
    const r = await sync.api('POST', '/api/2fa/disable', { code: $('#tfa-disable-code').value.trim() });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'failed');
    $('#tfa-modal').classList.add('hidden');
  } catch (e) { $('#tfa-disable-error').textContent = e.message; }
};
$('#tfa-cancel').onclick = () => $('#tfa-modal').classList.add('hidden');
$('#tfa-cancel2').onclick = () => $('#tfa-modal').classList.add('hidden');
$('#tfa-done').onclick = () => $('#tfa-modal').classList.add('hidden');
$('#btn-login').onclick = () => doAuth('/api/login');
$('#btn-register').onclick = () => doAuth('/api/register');
els.password.addEventListener('keydown', (e) => { if (e.key === 'Enter') doAuth('/api/login'); });
$('#btn-logout').onclick = async () => { await sync.logout(); location.reload(); };

// ---------- rendering ----------
async function refreshData() {
  const [ns, fs] = await Promise.all([idb.all('notes'), idb.all('folders')]);
  notes = new Map(ns.filter((n) => !n.deleted).map((n) => [n.id, n]));
  folders = new Map(fs.filter((f) => !f.deleted).map((f) => [f.id, f]));
  if (pinKey) {
    for (const n of notes.values()) {
      if (n.private && (!plain.has(n.id) || plain.get(n.id).v !== n.version)) {
        try { plain.set(n.id, { ...(await decryptPayload(pinKey, n.content)), v: n.version }); }
        catch (_) { /* key no longer matches (PIN changed elsewhere) */ }
      }
    }
  }
  renderFolders();
  renderNotes();
  renderEditor();
  renderConflictBanner();
}

// Display helpers: private notes render from the decrypted session cache,
// or as placeholders while locked.
const displayTitle = (n) => (n.private ? (plain.get(n.id)?.t ?? PRIVATE_TITLE) : (n.title || 'Untitled'));
const displayContent = (n) => (n.private ? (plain.get(n.id)?.c ?? '') : n.content);

function renderFolders() {
  els.folderList.innerHTML = '';
  const all = document.createElement('li');
  all.textContent = '📄 All notes';
  all.className = current.folderId === null ? 'active' : '';
  all.onclick = () => selectFolder(null);
  els.folderList.appendChild(all);
  for (const f of [...folders.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    const li = document.createElement('li');
    li.className = f.id === current.folderId ? 'active' : '';
    const name = document.createElement('span');
    name.textContent = '📁 ' + f.name;
    const del = document.createElement('button');
    del.className = 'item-del';
    del.textContent = '×';
    del.title = 'Delete folder';
    del.onclick = (e) => { e.stopPropagation(); deleteFolder(f.id); };
    li.append(name, del);
    li.onclick = () => selectFolder(f.id);
    els.folderList.appendChild(li);
  }
}

function renderNotes() {
  els.noteList.innerHTML = '';
  const list = [...notes.values()]
    .filter((n) => current.folderId === null || n.folder_id === current.folderId)
    .sort((a, b) => (b.pinned - a.pinned) || (b.updated_at - a.updated_at));
  for (const n of list) {
    const li = document.createElement('li');
    li.className = n.id === current.noteId ? 'active' : '';
    const left = document.createElement('span');
    left.textContent = (n._dirty ? '● ' : '') + displayTitle(n);
    if (n._dirty) left.className = 'unsaved-dot';
    const right = document.createElement('span');
    right.className = 'note-sub';
    right.textContent = fmtTime(n.updated_at);
    const pin = document.createElement('button');
    pin.className = 'item-del item-pin' + (n.pinned ? ' pinned' : '');
    pin.textContent = '📌';
    pin.title = n.pinned ? 'Unpin' : 'Pin to top';
    pin.onclick = (e) => { e.stopPropagation(); togglePin(n); };
    const lock = document.createElement('button');
    lock.className = 'item-del item-lock' + (n.private ? ' is-private' : '');
    lock.textContent = n.private ? '🔒' : '🔓';
    lock.title = n.private ? 'Remove privacy' : 'Make private (PIN)';
    lock.onclick = (e) => { e.stopPropagation(); togglePrivate(n); };
    const del = document.createElement('button');
    del.className = 'item-del';
    del.textContent = '×';
    del.title = 'Delete note';
    del.onclick = (e) => { e.stopPropagation(); deleteNote(n.id); };
    li.append(left, right, pin, lock, del);
    li.onclick = () => selectNote(n.id);
    els.noteList.appendChild(li);
  }
}

function renderEditor() {
  const n = current.noteId && notes.get(current.noteId);
  els.empty.classList.toggle('hidden', !!n);
  els.workspace.classList.toggle('note-open', !!n);
  els.lockedPanel.classList.add('hidden');
  if (!n) { els.editor.classList.add('hidden'); return; }
  const lockedOut = n.private && !pinKey;
  els.lockedPanel.classList.toggle('hidden', !lockedOut);
  els.editor.classList.toggle('hidden', lockedOut);
  if (lockedOut) return;
  // Never clobber in-flight typing: skip while the note has pending local
  // edits or the user typed within the last 1.5s. Otherwise an incoming
  // synced version renders live, even into a focused field.
  if (forceEditorSync || (!n._dirty && Date.now() - lastInputAt > 1500)) {
    forceEditorSync = false;
    els.title.value = n.private ? (plain.get(n.id)?.t ?? '') : n.title;
    els.content.value = displayContent(n);
  }
  els.meta.textContent = `edited ${fmtTime(n.updated_at)}${n.updated_by ? ' · ' + n.updated_by : ''}${n._dirty ? ' · saving…' : ''}`;
  restoreScroll(n.id);
}

function renderConflictBanner() {
  sync.getState('conflicts').then((conflicts) => {
    activeConflict = (conflicts || []).find((c) => c.kind === 'note' && c.id === current.noteId) || null;
    els.conflictBanner.classList.toggle('hidden', !activeConflict);
  });
}

// ---------- selection + working state ----------
function selectFolder(id) {
  current.folderId = id;
  renderFolders(); renderNotes();
  queueState('selectedFolderId', id);
}
let forceEditorSync = false; // set on note switch: fields must follow the newly opened note
const btnBack = $('#btn-back');
if (btnBack) btnBack.addEventListener('click', async () => { await selectNote(null); });

async function selectNote(id) {
  saveScroll(); // persist scroll of the note we're leaving
  current.noteId = id;
  lastInputAt = 0;
  forceEditorSync = true;
  renderNotes(); renderEditor(); renderConflictBanner();
  queueState('openNoteId', id);
}
function queueState(key, value) {
  debounce('state:' + key, () => sync.setState(key, value), 400);
}

// ---------- editing ----------
els.title.addEventListener('input', () => {
  const id = current.noteId;
  if (!id) return;
  lastInputAt = Date.now();
  debounce('note:' + id, () => saveOpenNote(id), 800);
});

// Persist the open editor; private notes are encrypted before they leave the
// device (IndexedDB and the server only ever hold ciphertext for them).
async function saveOpenNote(id) {
  const n = notes.get(id);
  if (n && n.private && pinKey) {
    const payload = { t: els.title.value, c: els.content.value };
    const ct = await encryptPayload(pinKey, payload);
    plain.set(id, { ...payload, v: (n.version || 0) + 1 });
    await sync.localChange('note', id, { title: PRIVATE_TITLE, content: ct, folder_id: n.folder_id, private: 1 });
  } else {
    await sync.localChange('note', id, { title: els.title.value, content: els.content.value, folder_id: current.folderId });
  }
}
els.content.addEventListener('input', () => {
  const id = current.noteId;
  if (!id) return;
  lastInputAt = Date.now();
  const row = notes.get(id);
  if (row) { row.title = els.title.value; row.content = els.content.value; row._dirty = true; row.updated_at = Date.now(); renderNotes(); els.meta.textContent = 'saving…'; }
  debounce('note:' + id, () => saveOpenNote(id), 800);
});
els.content.addEventListener('scroll', () => {
  const id = current.noteId;
  if (!id) return;
  debounce('scroll', () => sync.setState('scroll:' + id, els.content.scrollTop), 500);
});
async function restoreScroll(noteId) {
  const pos = await sync.getState('scroll:' + noteId);
  if (typeof pos === 'number') els.content.scrollTop = pos;
}
async function saveScroll() {
  if (current.noteId) await sync.setState('scroll:' + current.noteId, els.content.scrollTop);
}

// ---------- pin / private ----------
async function togglePin(n) {
  await sync.localChange('note', n.id, {
    title: n.title, content: n.content, folder_id: n.folder_id,
    private: n.private ? 1 : 0, pinned: n.pinned ? 0 : 1,
  });
  refreshData();
}

async function ensurePin() {
  if (pinKey) return true;
  pinMeta = pinMeta || (await sync.getState('pin'));
  const pin = await openPinModal(pinMeta ? 'unlock' : 'setup');
  if (!pin) return false;
  if (pinMeta) {
    const { key, keyBytes } = await derivePinKey(pin, pinMeta.salt, pinMeta.iterations);
    if ((await verifierFor(keyBytes)) !== pinMeta.verifier) return 'wrong';
    pinKey = key;
  } else {
    const salt = newSalt();
    const { key, keyBytes } = await derivePinKey(pin, salt, ITERATIONS);
    pinMeta = { salt, verifier: await verifierFor(keyBytes), iterations: ITERATIONS };
    await sync.setState('pin', pinMeta);
    pinKey = key;
  }
  $('#btn-lock-now').classList.remove('hidden');
  return true;
}

async function togglePrivate(n) {
  const ok = await ensurePin();
  if (ok === 'wrong') { alert('Wrong PIN.'); return; }
  if (!ok) return;
  if (n.private) {
    const p = plain.get(n.id) || { t: '', c: '' };
    plain.delete(n.id);
    await sync.localChange('note', n.id, { title: p.t, content: p.c, folder_id: n.folder_id, private: 0, pinned: n.pinned ? 1 : 0 });
  } else {
    const isOpen = current.noteId === n.id && !els.editor.classList.contains('hidden');
    const payload = isOpen ? { t: els.title.value, c: els.content.value } : { t: n.title, c: n.content };
    const ct = await encryptPayload(pinKey, payload);
    plain.set(n.id, { ...payload, v: (n.version || 0) + 1 });
    await sync.localChange('note', n.id, { title: PRIVATE_TITLE, content: ct, folder_id: n.folder_id, private: 1, pinned: n.pinned ? 1 : 0 });
  }
  refreshData();
}

// ---------- PIN modal ----------
let pinResolver = null;
function openPinModal(mode) {
  return new Promise((resolve) => {
    pinResolver = resolve;
    els.pinTitle.textContent = mode === 'setup' ? 'Set a PIN' : 'Enter your PIN';
    els.pinSub.textContent = mode === 'setup'
      ? 'This PIN locks your private notes on every device. If you forget it, the notes cannot be recovered.'
      : 'Private notes unlock on this device only until you close the tab.';
    els.pinInput2.classList.toggle('hidden', mode !== 'setup');
    els.pinInput.value = ''; els.pinInput2.value = ''; els.pinError.textContent = '';
    els.pinModal.classList.remove('hidden');
    els.pinInput.focus();
  });
}
function closePinModal(result) {
  els.pinModal.classList.add('hidden');
  if (pinResolver) { pinResolver(result); pinResolver = null; }
}
els.pinSubmit.onclick = () => {
  const pin = els.pinInput.value;
  if (pin.length < 4) { els.pinError.textContent = 'At least 4 characters.'; return; }
  if (!els.pinInput2.classList.contains('hidden') && pin !== els.pinInput2.value) {
    els.pinError.textContent = 'PINs do not match.'; return;
  }
  closePinModal(pin);
};
$('#pin-cancel').onclick = () => closePinModal(null);
els.pinInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') els.pinSubmit.click(); });
$('#btn-unlock').onclick = async () => {
  const ok = await ensurePin();
  if (ok === 'wrong') alert('Wrong PIN.');
  refreshData();
};
$('#btn-lock-now').onclick = () => {
  pinKey = null; plain.clear();
  refreshData();
};

// ---------- create / delete ----------
$('#btn-new-folder').onclick = async () => {
  const name = prompt('Folder name:');
  if (!name) return;
  const id = crypto.randomUUID();
  await sync.localChange('folder', id, { name, updated_at: Date.now() });
  selectFolder(id);
};
$('#btn-new-note').onclick = async () => {
  const id = crypto.randomUUID();
  await sync.localChange('note', id, { title: '', content: '', folder_id: current.folderId, updated_at: Date.now() });
  selectNote(id);
  els.title.focus();
};
async function deleteFolder(id) {
  if (!confirm('Delete this folder? Notes inside move to All notes.')) return;
  await sync.localChange('folder', id, {}, true);
  for (const n of notes.values()) {
    if (n.folder_id === id) await sync.localChange('note', n.id, { ...n, folder_id: null });
  }
  if (current.folderId === id) selectFolder(null);
  refreshData();
}
async function deleteNote(id) {
  if (!confirm('Delete this note?')) return;
  await sync.localChange('note', id, {}, true);
  if (current.noteId === id) { current.noteId = null; queueState('openNoteId', null); }
  refreshData();
}

// ---------- conflict modal ----------
$('#btn-conflict-view').onclick = () => {
  if (!activeConflict) return;
  els.conflictMine.textContent = (activeConflict.local.title ? activeConflict.local.title + '\n\n' : '') + (activeConflict.local.content || '');
  els.conflictTheirs.textContent = activeConflict.server
    ? (activeConflict.server.title ? activeConflict.server.title + '\n\n' : '') + activeConflict.server.content
    : '(deleted on the other device)';
  els.conflictModal.classList.remove('hidden');
};
$('#btn-keep-mine').onclick = async () => {
  await sync.resolveConflict(activeConflict, true);
  els.conflictModal.classList.add('hidden');
  refreshData();
};
$('#btn-keep-theirs').onclick = async () => {
  await sync.resolveConflict(activeConflict, false);
  els.conflictModal.classList.add('hidden');
  refreshData();
};

// ---------- theme ----------
$('#btn-theme').onclick = async () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  await sync.setState('theme', next);
};

// ---------- status / sync wiring ----------
sync.on('change', () => refreshData());
sync.on('conflict', () => renderConflictBanner());
sync.on('status', ({ online, syncing, pending, authExpired }) => {
  if (authExpired) { alert('Session expired - please log in again.'); location.reload(); return; }
  if (online !== undefined) {
    els.connBadge.textContent = online ? 'online' : 'offline';
    els.connBadge.className = 'badge ' + (online ? 'online' : 'offline');
  }
  if (pending) {
    els.syncStatus.textContent = pending + ' change' + (pending > 1 ? 's' : '') + ' pending';
    els.syncStatus.className = 'sync-status pending';
  } else if (syncing) {
    els.syncStatus.textContent = 'syncing…';
    els.syncStatus.className = 'sync-status busy';
  } else {
    els.syncStatus.textContent = 'synced';
    els.syncStatus.className = 'sync-status';
  }
});

// ---------- boot ----------
async function enterWorkspace() {
  els.auth.classList.add('hidden');
  els.workspace.classList.remove('hidden');
  sync.start();
  await refreshData();
  await sync.pull().catch(() => {});
  await refreshData();
  // Resume working state synced from any device.
  const [openId, folderId, theme] = await Promise.all([
    sync.getState('openNoteId'), sync.getState('selectedFolderId'), sync.getState('theme'),
  ]);
  pinMeta = await sync.getState('pin');
  $('#btn-lock-now').classList.toggle('hidden', !pinMeta);
  document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
  current.folderId = folderId ?? null;
  current.noteId = openId && notes.has(openId) ? openId : null;
  renderFolders(); renderNotes(); renderEditor(); renderConflictBanner();
}

(async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  const ok = await sync.restoreSession();
  if (ok) enterWorkspace();
  else els.auth.classList.remove('hidden');
})();
