# Push Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Every in-app notification also reaches the user's phone or computer when MarketPulse is closed.

**Architecture:** Standard Web Push. A tiny service worker shows the notification; each device's subscription is stored in RTDB. An hourly cron on the existing Cloudflare Worker detects new reviews and landed tracking requests as the app does, writes them to the same `notifications/<uid>` store, then pushes every unread entry not pushed yet. GitHub Actions is not involved in sending.

**Tech Stack:** Web Push + VAPID, a WebCrypto push library, Cloudflare Workers cron, Firebase RTDB.

**Spec:** none; the decisions below are the spec.

## Decisions

| Topic | Decision | Why |
|---|---|---|
| Sender | Cron on the existing Cloudflare Worker, every hour (owner ruling 2026-12-22). Not GitHub Actions (owner ruling 2026-12-22: too flaky) | A failed site run cannot block sending. New reviews still appear only after a data refresh, which stays on GitHub |
| One pipeline | Anything in the notification center is pushed the same way; the sender never filters by type | A new type needs no push work, only optional nicer text |
| Price alerts | Out of scope (owner ruling 2026-12-22): paused in the app, not planned soon | If they return, add their detection to the Worker; sending already handles any type |
| What gets pushed | Unread entries in `notifications/<uid>` | An entry written by an open laptop tab still reaches the phone; one already read is not pushed |
| Grouping | One push per user per run | A busy run must not buzz ten times |
| Icon | Set per push in the payload: one per type (rating, tracked), same art as the bell rows; unknown type uses `icon-192.png`. Android status bar uses `badge-96.png` | iPhone and Safari show the app icon regardless |
| Opt-in | A row in the bell panel, never a prompt on load | iOS requires a tap; prompts on load get blocked |

## Global Constraints

- Never name the upstream data provider (code, comments, commits).
- `src/alertEngine.ts` and its check are LOCKED: do not touch.
- Work on `main`, no PRs. **Ask the owner before every push.** Local `main` is behind: `git pull --rebase` first.
- Node >= 22.18. Tests are plain scripts: `ci/test-*.mjs`, `src/*.check.ts`; each must print output and assert.
- `sw.js` must have no `fetch` handler: caching would serve stale data.
- iOS needs 16.4+ and the app opened from the Home Screen.

## Review Focus

- Shared device: after sign-out, the device must stop receiving the previous user's alerts (Task 2).
- First opt-in: old unread notifications must not arrive as a burst (Task 3, `at > sub.at`).
- Laptop tab open: the phone must still be pushed (Task 3, client-written entry).
- Dead subscription (404/410): removed, and must not stop other devices (Task 3).
- Forged endpoint: the Worker must only call real push services (Tasks 1 and 3).

---

### Task 1: Keys, database rule, service worker

**Files:** Create `public/sw.js`, `public/badge-96.png`, `ci/test-sw.mjs`. Modify `database.rules.json`.

**Produces:**
- RTDB `pushsubs/<uid>/<id>` = `{ endpoint, keys: { p256dh, auth }, at }`; `id` = first 32 hex chars of SHA-256(endpoint); `at` = epoch ms of opt-in.
- Push payload JSON: `{ title, body, url, icon, tag }`.
- Icons in `public/push/`: `review.png`, `tracked.png` (192px).
- Worker secret `VAPID_PRIVATE_KEY`; the public key goes in `src/push.ts` (Task 2).

- [x] **Step 1:** Generate the VAPID pair with `npx web-push generate-vapid-keys --json`. The private key is in `.env.local` (`VAPID_PRIVATE_KEY`); store it with `wrangler secret put` at deploy (never print or commit it). Losing it invalidates every subscription.
- [x] **Step 2:** Write `ci/test-sw.mjs`: run `public/sw.js` in `node:vm` with a fake `self`. Assert: a `push` event calls `showNotification("T", { body: "B", icon: "/push/review.png", badge: "/badge-96.png", data: { url: "/s/AAPL" } })`; a push with no icon uses `/icon-192.png`; a push with no data still shows title `MarketPulse` (iOS revokes silent pushes); `notificationclick` closes it, then focuses and navigates an open window, else calls `openWindow(url)`; no `fetch` listener is registered.
- [x] **Step 3:** Run `node ci/test-sw.mjs`; expect FAIL (no file). Implement `public/sw.js`; expect PASS.
- [x] **Step 4:** Add the `pushsubs` rule: owner-only read/write like `watchlist`, with `$id` validated as having `endpoint`, `keys`, `at`, and `endpoint` matching
  `/^https:\/\/(fcm\.googleapis\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)\//`.
- [x] **Step 5:** `npm test` passes. Commit `feat: service worker and storage rule for push`.

### Task 2: Opt-in in the bell panel

**Files:** Create `src/push.ts`, `src/push.check.ts`, `src/usePush.ts`. Modify `src/components/NotificationBell.tsx`, `src/App.tsx`, `src/watchlist.ts` (`signOut`), `src/index.css`.

**Produces:**
- `src/push.ts` (pure): `VAPID_PUBLIC_KEY: string`; `type PushState = "unsupported" | "install" | "denied" | "off" | "on"`; `pushState(e: { ios: boolean; standalone: boolean; hasPush: boolean; permission: "default" | "granted" | "denied"; subscribed: boolean }): PushState`.
- `src/usePush.ts`: `usePush(user: User | null): { state: PushState; enable(): Promise<void>; disable(): Promise<void> }` and `dropPush(uid: string): Promise<void>`.

- [x] **Step 1:** Write `src/push.check.ts`, asserting: iOS, not standalone, no push → `install`; not iOS, no push → `unsupported`; permission denied → `denied`; granted but not subscribed → `off`; granted and subscribed → `on`.
- [x] **Step 2:** `npm test` fails on it; implement `pushState`; it passes.
- [x] **Step 3:** Implement `usePush`. `enable` calls `Notification.requestPermission()` first, directly in the tap, then registers `/sw.js`, subscribes (`userVisibleOnly: true`) and saves the row. On load, if this browser is subscribed but its row is missing, save it again; never overwrite an existing `at`. iPadOS reports as Mac: treat `MacIntel` with `maxTouchPoints > 1` as iOS. `DEV_AUTH` → `unsupported`.
- [x] **Step 4:** In `signOut`, await `dropPush(uid)` (delete the row, unsubscribe) **before** `fb.signOut`, since the rule needs auth. Cap it at 2s and ignore errors, so sign-out never hangs.
- [x] **Step 5:** Add one row under the panel header, also shown when the list is empty. Copy: `off` "Get alerts on this device" + **Turn on**; `on` "Alerts are on for this device" + **Turn off**; `install` "To get alerts on iPhone: Share → Add to Home Screen, then open MarketPulse from there"; `denied` "Alerts are blocked in your browser settings"; `unsupported` no row.
- [x] **Step 6:** `npm test` and `npx tsc --noEmit` pass. Check the row in a phone-sized browser. Commit `feat: turn on device alerts from the bell`.

### Task 3: The sender

**Files:** Create `worker/push.js` (pure planners), `worker/rtdb.js` (Google token + REST), `ci/test-worker-push.mjs`. Modify `worker/index.js` (add `scheduled`), `worker/wrangler.toml` (`[triggers] crons = ["0 * * * *"]`, plus a new SQLite Durable Object class `PushSender` in a `v2` migration), `package.json`, `CLAUDE.md`.

**Consumes:** `reviewKey`, `unmark` from `src/reviewAlerts.ts`; Task 1's shapes.

**Sending structure (free plan):** each Worker call is limited to 50 outside requests and 10 ms CPU, so sending is spread over many calls:
- The hourly `scheduled` handler only calls the `PushSender` Durable Object, which detects, writes, and stores the queue as rows of 20 devices.
- Each `alarm()` sends one row, deletes it, and sets the next alarm until the queue is empty. Detection and sending are separate alarms.
- Its own class, never `LiveRelay`: a CPU overrun here must not drop the live-quote socket.
- Alarms can run twice, so every payload carries a `tag` (the newest notification id and its time) that `sw.js` passes to `showNotification`; a repeat replaces instead of stacking.
- Go through subscribed users 6 per alarm, reading only their own paths (1 MB cap each, so one account can't exhaust the Worker's memory). Stop at once when `pushsubs` is empty, and read `reviewseen` only when `reviews-recent.json` has a new `generatedAt`.

**Produces** (pure, exported; patches are root-relative RTDB patches):
- `planReviews(uid, { watchlist, seen, notifs, recent, now, newId }) → patch`; `recent` = `items` of `reviews-recent.json` (tickers with a review in the last 7 days, with `keys` of all of them)
- `planTracked(uid, { trackreq, trackRequests, now }) → patch`
- `pushText(n) → { title, body, url, icon }`, the only place that knows notification types
- `toBatches(sends, size) → sends[][]`
- `planPush(uid, { subs, notifs, now }) → { patch, sends: [{ id, sub, payload }] } | null`

- [x] **Step 1:** Write `ci/test-worker-push.mjs`:
  - Reviews: no `seen` for a ticker → nothing (the app sets the baseline). A key not in `seen` → a `{type:"review",ticker,company,keys,at,read:false}` entry plus the key added to `reviewseen`. An existing unread review for that ticker → `keys` merged, `at` bumped, no second entry. An unwatched ticker → nothing.
  - Tracked: `tracked: true` → `notifications/<uid>/tracked-<KEY>` written and `trackreq/<uid>/<KEY>` nulled; still pending → nothing.
  - Push: unread, `at > sub.at`, `at > (pushed ?? 0)`, under 24h old → sent, with `pushed: at` in the patch. Read, already pushed, older than the opt-in, or no subs → not sent. An entry the client wrote is sent. An endpoint outside the Task 1 hosts is skipped.
  - Batches: `toBatches(sends, 20)` on 45 sends → 20, 20, 5; on none → `[]` and no alarm is set.
  - Text: review → `AAPL` / `New analyst rating` (`3 new analyst ratings` for 3 keys) / `review.png`. Tracked → `AAPL` / `Now tracking: ratings, targets and scores are available` / `tracked.png`. All open `/s/AAPL`. Unknown type → still sent: `AAPL` / `New alert` / `icon-192.png`. Several → `MarketPulse` / `New alerts: AAPL, MSFT, NVDA +2` / `icon-192.png`, opens `/watch`.
- [x] **Step 2:** Run it; expect FAIL. Implement the planners and `pushText`; expect PASS.
- [x] **Step 3:** Limits proven 2026-12-22 with a throwaway Worker (deleted): three chained alarms made 45 requests each, 135/135 succeeded, while a single alarm trying 60 failed after exactly 50, so every alarm has its own budget of 50. 40 alarms in a row encrypting 20 payloads, and 40 encrypting 45, all finished with no errors or retries. Keep batches of 20.
- [x] **Step 4:** No library: `worker/webpush.js` does it on WebCrypto, checked against the RFC 8291 example and a real push to Chrome.
- [x] **Step 5:** Implement `scheduled` and `PushSender`: write detections, then `pushed` stamps, **then** send (a crash loses one push rather than repeating it). TTL 86400, VAPID subject `https://marketpulse-app.web.app`. On 404/410 delete that sub (the app re-saves the device on next open if it is still subscribed). On 429/5xx or a network error keep the sub; log the status only and continue. Never log uids or endpoints. Return quietly if a secret is missing.
- [ ] **Step 6:** Owner supplies the service-account JSON: the original file if still saved, else a new key from the Firebase console (GitHub secrets cannot be read back); store it with `wrangler secret put FIREBASE_SERVICE_ACCOUNT`.
- [x] **Step 7:** Document it in `CLAUDE.md`. `npm test` passes. Commit `feat: push in-app notifications to devices`.

### Task 4: Verify on real devices

- [ ] **Step 1:** Ask the owner, then push `main` and run `cd worker && npx wrangler deploy`. Confirm the rules and site deploys are green, and that cron CPU time in the Cloudflare dashboard stays under 10 ms. If it does not, ask the owner about the paid Workers plan.
- [ ] **Step 2:** Turn alerts on for an iPhone (Home Screen), an Android phone and desktop Chrome. Request an untracked stock, then close the app everywhere and wait for the hourly run. Expect one push per device; a tap opens `/s/<TICKER>`.
- [ ] **Step 3:** Sign out on one device, repeat, and confirm it stays silent.

## Known limits

- Scale: detection goes through 6 users at a time, estimated a few thousand subscribed users per hour; sending is also limited by the daily Durable Object quota shared with live quotes. If that quota runs out, live quotes stop too until 00:00 UTC.
- Reviews: pushed within an hour of a data refresh, which itself runs about every 3h on GitHub. Tracked stocks: up to 1h.
- Several new reviews for one ticker in the same refresh are one push with a count (`keys` in `reviews-recent.json` lists every review of the last 7 days).
- An open tab and the Worker can detect the same event at once and list it twice in the bell. Rare; fix with a fixed entry id if it happens.
