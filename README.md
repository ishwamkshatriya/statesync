# StateSync Web (SNH-WD-01)

A notes app whose **working state follows you across devices**: sign in on your
laptop and your phone and you resume exactly where you left off — the note you
had open, your unsaved typing, the folder you had selected, even your scroll
position. It keeps working **offline** and makes **conflicting edits visible**
instead of silently losing one.

Built for the SpectoV National Hackathon, Web Development track.

## Quick start

```bash
npm install
npm start          # http://localhost:3000
```

Open `http://localhost:3000` in two browser windows (or a phone on the same
network via your machine's LAN IP), create one account, and log into it from
both. Everything below happens live.

Requires Node 22.5+ (uses the built-in `node:sqlite`, no native modules).
The only runtime dependency is Express.

## What it does (problem-statement mapping)

| Requirement | How StateSync covers it |
| --- | --- |
| Same account across devices | Email + password accounts; any number of sessions/devices per account |
| Resumes open note | `openNoteId` is synced state; a fresh login reopens your note |
| Resumes unsaved edits | Autosave (800 ms debounce) pushes through the outbox; offline edits queue locally and flush on reconnect |
| Resumes selected folder | `selectedFolderId` synced state |
| Resumes scroll position | Per-note `scroll:<noteId>` synced state, restored on open |
| Offline recovery | Service-worker app shell + IndexedDB mirror + persistent outbox; the UI shows `offline` / `N changes pending` |
| Conflicting edits | Server rejects stale-base writes and returns the current copy; the client shows a conflict banner with a side-by-side resolver (keep mine / keep theirs) |
| Sign-in options | Email+password (scrypt), Google and Apple sign-in (OIDC ID tokens verified against the provider's published keys, enabled when client IDs are set), phone number with a one-time code (real SMS via Twilio env config; without it the app runs a demo mode that shows the code) |
| Two-factor authentication | TOTP authenticator-app codes (RFC 6238) with QR setup and 8 single-use backup codes; required at login once enabled |
| Private notes (PIN) | Any note can be locked: title + content are encrypted on the device with AES-GCM, key derived from the PIN via PBKDF2 (120k iterations). Server and local DB hold ciphertext only. One PIN per account (synced verifier), unlocks per device until tab closes. No recovery if the PIN is forgotten |
| Pinned notes | Pin any note to the top of the list; pin state syncs like everything else |

## How the sync works

- **Server** (`server/`): Express + SQLite. Every entity (folder, note, UI
  state key) carries a `version` and a per-user change-log sequence `seq`.
  - `POST /api/push` — applies client ops only when `base_version` matches the
    current server version; otherwise returns the server copy as a conflict.
  - `GET /api/pull?since=N` — returns every change with `seq > N` (tombstones
    included), so any device converges from its cursor.
  - `GET /api/events` — Server-Sent Events; any committed push notifies all
    other logged-in devices within ~a second (15 s polling backstop).
- **Client** (`public/`): framework-free ES modules. All writes go to
  IndexedDB first (instant, offline-safe), then to a persistent outbox that
  flushes in order when online. In a conflict the server copy is adopted and
  the local edit is preserved in a conflict record until you resolve it.
- **Passwords** are scrypt-hashed (node:crypto); sessions are bearer tokens.

## Tests

```bash
npm test           # 24 protocol checks: auth, propagation, conflicts, tombstones
npm run test:browser   # full-stack: two real Chrome profiles sync live (needs system Chrome)
```

The browser suite also drops demo screenshots in `test/shots/` (two-device
resume, offline badge, conflict modal).

## Demo script (for judges)

1. Log in on the laptop, create a folder and a note, type a few lines.
2. Log in with the same account on a phone: the folder, the note, its content,
   and your scroll position are already there.
3. Type on the phone; watch it appear on the laptop within a second.
4. DevTools → Network → Offline on the laptop: badge turns red, keep typing
   (`N changes pending`). Go back online: the phone receives the edits.
5. Edit the same note on both while one is offline: on reconnect the laptop
   shows the conflict banner; resolve side by side.

## Deploying

Any Node host works (Render, Railway, a VPS): `npm install && npm start`,
set `PORT`, and optionally `DB` for the SQLite file location. Serve over HTTPS
for the service worker to engage on real devices.

## Layout

```
server/index.js   auth, push/pull sync protocol, SSE, static hosting
server/db.js      schema + per-user change counter
public/app.js     UI (folders, notes, editor, conflict resolver)
public/sync.js    client sync engine (IndexedDB mirror, outbox, pull cursor, SSE)
public/idb.js     IndexedDB wrapper
server/auth-ext.js  Google sign-in, phone OTP (demo mode), TOTP 2FA
public/crypto.js  PIN key derivation + AES-GCM payload encryption (private notes)
public/vendor/qrcode.js  QR rendering for 2FA setup (vendored qrcode-generator)
public/sw.js      service worker (offline app shell)
test/             protocol tests + two-browser end-to-end suite + demo shots
```

## Sign-in provider setup (optional)

Email+password and phone OTP demo mode work out of the box. To enable the rest, set env vars before `npm start`:

- Google sign-in: GOOGLE_CLIENT_ID (create an OAuth web client ID in Google Cloud Console - free)
- Phone OTP is demo-only (the code is shown on screen, so anyone can sign in as any number). It is enabled automatically for local dev and automatically OFF in production (NODE_ENV=production); force it on only for a throwaway synthetic-data demo with STATESYNC_ALLOW_DEMO_OTP=1
- Apple sign-in was intentionally left out: it requires a paid Apple Developer account

## Problem statement coverage (SNH-WD-01)

| Requirement | Where it lives |
| --- | --- |
| Same account across devices | Per-user change-log sync (push/pull with sequence cursors) over email+password, Google, or phone sign-in |
| Resumes working state (open note, selected folder, scroll position) | Working state synced as versioned state events; a fresh device resumes the open note, folder, scroll, and theme |
| Unsaved edits survive | Autosave with a short debounce; edits are queued locally first, so a crash or offline drop loses at most the debounce window |
| Offline recovery | Service-worker app shell + IndexedDB outbox replayed on reconnect (tested with real offline periods) |
| Conflicting edits | Server rejects stale-base writes and returns the current copy; the user resolves side by side (keep mine / keep theirs) |

Known limits: single-node server with embedded SQLite (no multi-instance scaling), manual (not automatic merge) conflict resolution, no rich text or attachments, Safari untested.

## Deploying (Render free tier)

1. Push this folder to a GitHub repo (web upload works, no git install needed).
2. On render.com, sign in with GitHub, New > Web Service > pick the repo.
3. Build command: `npm install`. Start command: `npm start`.
4. Environment variables: `NODE_ENV=production` (keeps demo phone OTP off), optionally `GOOGLE_CLIENT_ID`.
5. Free-tier limits: the app sleeps after 15 minutes idle (first visit after sleep shows a ~1 minute loading page) and the SQLite data resets on restart/redeploy. Fine for demo day; mention it if a judge asks.

### Optional: keep data across restarts (GitHub snapshot)
Free hosts wipe the disk. Set two environment variables and the server saves its SQLite
file to a **private** GitHub repo (about 10 seconds after any change and on shutdown) and
restores it on boot:
- `GH_BACKUP_REPO` = `owner/private-repo`
- `GH_BACKUP_TOKEN` = a fine-grained token limited to that repo, Contents read and write
`npm start` runs `server/boot.js`, which restores first and then starts the server. Without
the variables nothing changes. A hard crash can lose the last ~10 seconds of writes.
