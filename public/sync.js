// Client sync engine: IndexedDB mirror + outbox + pull cursor + SSE.
// Every local change is applied to IndexedDB immediately, queued in the outbox
// with its base version, then flushed when online. Server rejects stale-base
// writes with the current server copy -> surfaced to the UI as a conflict.
import { idb } from './idb.js';

const listeners = { change: [], status: [], conflict: [] };
const emit = (evt, data) => listeners[evt].forEach((f) => f(data));

export const sync = {
  token: null,
  online: navigator.onLine,
  flushing: false,
  es: null,
  pollTimer: null,
  flushTimer: null,

  on(evt, fn) { listeners[evt].push(fn); },

  // ---- session ----
  async restoreSession() {
    const sess = await idb.get('kv', 'session');
    if (sess) this.token = sess.value.token;
    return !!this.token;
  },
  async saveSession(token, email) {
    this.token = token;
    await idb.put('kv', { key: 'session', value: { token, email } });
  },
  async logout(skipServer = false) {
    if (!skipServer) { try { await this.api('POST', '/api/logout'); } catch (_) { /* offline is fine */ } }
    this.token = null;
    if (this.es) { this.es.close(); this.es = null; }
    await idb.del('kv', 'session');
    for (const store of ['notes', 'folders', 'outbox']) await idb.clear(store);
    await idb.del('kv', 'cursor');
  },

  async api(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) {
      emit('status', { authExpired: true });
      throw new Error('unauthorized');
    }
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
    return res.json();
  },

  // ---- local mutation (optimistic + outbox) ----
  async localChange(kind, id, data, deleted = false) {
    const store = kind === 'folder' ? 'folders' : 'notes';
    const existing = await idb.get(store, id);
    const baseVersion = existing ? existing.version : 0;
    const merged = existing
      ? { ...existing, ...data, deleted: deleted ? 1 : 0, _dirty: true }
      : { id, version: 0, ...data, deleted: deleted ? 1 : 0, _dirty: true };
    await idb.put(store, merged);
    // Coalesce: a queued, not-yet-sent op for the same row is replaced by this newer one
    // (keeping its base version), so fast typing sends the latest text, not every keystroke.
    // An op already on the wire is left alone; its reply fixes up our base version (see flush).
    let base = baseVersion;
    for (const q of await idb.all('outbox')) {
      if (q.kind === kind && q.id === id && !this.inflight.has(q.opId)) { base = q.base_version; await idb.del('outbox', q.opId); }
    }
    await idb.put('outbox', { kind, id, base_version: base, ...data, deleted });
    emit('change', { kind, id });
    this.scheduleFlush();
    return merged;
  },

  async setState(key, value) {
    const cur = await idb.get('kv', 'state:' + key);
    const baseVersion = cur ? cur.version : 0;
    await idb.put('kv', { key: 'state:' + key, value, version: baseVersion, _dirty: true });
    await idb.put('outbox', { kind: 'state', key, base_version: baseVersion, value });
    this.scheduleFlush();
  },
  async getState(key) {
    const row = await idb.get('kv', 'state:' + key);
    return row ? row.value : undefined;
  },

  // ---- flush outbox ----
  scheduleFlush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => this.flush(), 60);
  },
  inflight: new Set(), // opIds currently being sent
  async flush() {
    if (this.flushing || !this.token) return;
    this.flushing = true;
    emit('status', { syncing: true });
    try {
      let ops = await idb.all('outbox');
      while (ops.length) {
        // Push in FIFO order; state ops for the same key collapse to the newest.
        ops = collapseStateOps(ops);
        const batch = ops.slice(0, 50);
        for (const o of batch) this.inflight.add(o.opId);
        let results;
        try { ({ results } = await this.api('POST', '/api/push', { ops: batch })); } finally { for (const o of batch) this.inflight.delete(o.opId); }
        for (let i = 0; i < batch.length; i++) {
          const op = batch[i];
          const r = results[i] || {};
          await idb.del('outbox', op.opId);
          if (r.ok) {
            if (op.kind === 'state') {
              const row = await idb.get('kv', 'state:' + op.key);
              if (row) { row.version = r.version; delete row._dirty; await idb.put('kv', row); }
            } else {
              const store = op.kind === 'folder' ? 'folders' : 'notes';
              const row = await idb.get(store, op.id);
              // edits made while this op was in flight are queued behind it: rebase them on the new version
              const later = (await idb.all('outbox')).filter((o) => o.kind === op.kind && o.id === op.id);
              for (const o of later) { o.base_version = r.version; await idb.put('outbox', o); }
              if (row && row._dirty) { row.version = r.version; if (!later.length) delete row._dirty; await idb.put(store, row); }
            }
          } else if (r.conflict) {
            await this.handleConflict(op, r);
          } else {
            // unknown failure: requeue at the back
            await idb.put('outbox', op);
          }
        }
        ops = await idb.all('outbox');
        if (ops.length && ops.every((o) => batch.some((b) => b.opId === o.opId))) break; // no progress
      }
      await this.pull();
    } catch {
      // offline or server down: stay queued
      this.setOnline(false);
    } finally {
      this.flushing = false;
      const left = await idb.all('outbox');
      emit('status', { syncing: false, pending: left.length });
    }
  },

  async handleConflict(op, r) {
    // Two devices made the very same change (e.g. both tidied the same duplicate folder): nothing to resolve.
    if (op.kind !== 'state' && r.server && sameData(op, r.server)) {
      const store = op.kind === 'folder' ? 'folders' : 'notes';
      await idb.put(store, { ...r.server });
      emit('change', { kind: op.kind, id: op.id });
      return;
    }
    const conflict = { kind: op.kind, id: op.id, key: op.key, local: op, server: r.server, at: Date.now() };
    const existing = (await this.getState('conflicts')) || [];
    const filtered = existing.filter((c) => !(c.kind === conflict.kind && (c.id === conflict.id || c.key === conflict.key)));
    filtered.push(conflict);
    // Store conflicts locally only (not pushed back to the server).
    await idb.put('kv', { key: 'state:conflicts', value: filtered, version: 0, _localOnly: true });
    // Adopt the server copy for the entity; the local edit survives in the conflict record.
    if (op.kind !== 'state' && r.server) {
      const store = op.kind === 'folder' ? 'folders' : 'notes';
      await idb.put(store, { ...r.server });
    }
    emit('conflict', conflict);
    emit('change', { kind: op.kind, id: op.id });
  },

  // Resolve a conflict: keep mine = force-push with the server version as base;
  // keep theirs = drop the local edit entirely.
  async resolveConflict(conflict, keepMine) {
    const conflicts = ((await this.getState('conflicts')) || []).filter(
      (c) => !(c.kind === conflict.kind && (c.id === conflict.id || c.key === conflict.key))
    );
    await idb.put('kv', { key: 'state:conflicts', value: conflicts, version: 0, _localOnly: true });
    if (!keepMine) { emit('change', { kind: conflict.kind, id: conflict.id }); return; }
    if (conflict.kind === 'state') {
      await this.setState(conflict.key, conflict.local.value);
    } else {
      const store = conflict.kind === 'folder' ? 'folders' : 'notes';
      const serverRow = conflict.server || (await idb.get(store, conflict.id));
      const data = { ...conflict.local };
      delete data.kind; delete data.id; delete data.base_version; delete data.opId; delete data.deleted;
      const merged = { ...(serverRow || { id: conflict.id, version: 0 }), ...data, _dirty: true };
      await idb.put(store, merged);
      await idb.put('outbox', {
        kind: conflict.kind, id: conflict.id, base_version: serverRow ? serverRow.version : 0,
        ...data, deleted: conflict.local.deleted,
      });
      this.scheduleFlush();
    }
    emit('change', { kind: conflict.kind, id: conflict.id });
  },

  // ---- pull ----
  async pull() {
    const cur = await idb.get('kv', 'cursor');
    const since = cur ? cur.value : 0;
    const data = await this.api('GET', '/api/pull?since=' + since);
    const pending = new Set((await idb.all('outbox')).filter((o) => o.kind !== 'state').map((o) => o.kind + ':' + o.id));
    for (const f of data.folders) {
      if (!pending.has('folder:' + f.id)) await idb.put('folders', f);
    }
    for (const n of data.notes) {
      if (!pending.has('note:' + n.id)) await idb.put('notes', n);
    }
    for (const [key, entry] of Object.entries(data.state)) {
      const row = await idb.get('kv', 'state:' + key);
      if (!row || !row._dirty) await idb.put('kv', { key: 'state:' + key, value: entry.value, version: entry.version });
    }
    await idb.put('kv', { key: 'cursor', value: data.seq });
    this.pulledOnce = true; // the server answered, so local folders reflect the account
    emit('change', { kind: 'pull' });
  },

  // ---- connectivity ----
  setOnline(v) {
    if (this.online === v) return;
    this.online = v;
    emit('status', { online: v });
    if (v) this.scheduleFlush();
  },
  start() {
    window.addEventListener('online', () => this.setOnline(true));
    window.addEventListener('offline', () => this.setOnline(false));
    this.connectEvents();
    this.pollTimer = setInterval(() => {
      if (this.online && this.token && !this.flushing) this.pull().catch(() => this.setOnline(false));
    }, 15000);
    this.scheduleFlush();
  },
  connectEvents() {
    if (this.es) this.es.close();
    // EventSource cannot set headers, so pass the token as a query param shim:
    // the server accepts ?access_token= via a tiny middleware-free trick below.
    this.es = new EventSource('/api/events?token=' + encodeURIComponent(this.token));
    this.es.onmessage = () => this.pull().catch(() => {});
    this.es.onerror = () => { /* browser auto-retries; polling is the backstop */ };
  },
};

const DATA_KEYS = ['name', 'icon', 'folder_id', 'title', 'content', 'private', 'pinned'];
function sameData(op, server) {
  if (!!op.deleted !== !!server.deleted) return false;
  return DATA_KEYS.every((k) => op[k] === undefined || (op[k] ?? null) === (server[k] ?? null) || (k === 'private' || k === 'pinned' ? !!op[k] === !!server[k] : false));
}

// Keep only the newest state op per key within a batch (older ones are moot).
function collapseStateOps(ops) {
  const lastIdx = new Map();
  ops.forEach((o, i) => { if (o.kind === 'state') lastIdx.set(o.key, i); });
  return ops.filter((o, i) => o.kind !== 'state' || lastIdx.get(o.key) === i);
}
