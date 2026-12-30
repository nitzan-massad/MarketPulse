# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm install
npm run dev            # vite dev server (base "/")
npm run build          # tsc && vite build -> dist/ (base "/")
npm run preview
npm test               # === node ci/run-tests.mjs — CI runs it before the scrape on every trigger (and in tests.yml)
npm run check:data     # data-reading checks + tsc — CI runs it after every scrape
npx tsc --noEmit       # typecheck only (tests.yml runs this too)
```

Running one check:

```bash
node ci/test-keep.mjs          # any ci/test-*.mjs runs standalone
node ci/keep.mjs               # keep.mjs's built-in self-check
CHECK=1 node ci/scrape-sectors.mjs   # the sector parser's fixture self-check
# src/*.check.ts must be compiled first — each file's header comment carries its exact
# `npx tsc … && node /tmp/…` line; or just run `npm test`, which compiles them all in one pass.
```

**Node versions differ by task.** Tests/CI need **≥ 22.18** (`ci/test-consensus-direction.mjs`
imports `src/consensus.ts`, which needs native TS type stripping; on Node 20 it cannot run at
all). Every workflow pins **24** except `firebase-rules.yml` (20) — keep them in step. The Vite **dev server** wants **20–22**;
Node 26 can crash `fsevents` on macOS (tests are fine on 26).

Keys for `npm run dev` live in `.env.local` (gitignored): `VITE_FINNHUB_KEY`,
`VITE_TWELVEDATA_KEY`, `VITE_FMP_KEY` (all optional — absent key degrades a feature, never
breaks the build). Production injects them from the `FINNHUB_KEY` / `TWELVEDATA_KEY` /
`FMP_KEY` Actions secrets.

## Architecture

A single-page React 18 + TS + Vite dashboard over a **point-in-time data snapshot**, plus
live quotes and per-user state. No backend of our own.

**Three layers, and the boundary between them matters:**

1. **Pipeline (`ci/`, Node ESM, effectively no deps)** — scrapes the upstream provider and Finviz (plain fetch
   first, FlareSolverr only on a Cloudflare challenge, fail-fast on a firewall block:
   `ci/src-fetch.mjs`) and writes the data files. Upstream URLs and payload key names are not in
   the repo: they come from the `SRC_BASE` / `SRC_MAP` Actions secrets via `ci/source.mjs`
   (`srcUrl(kind)`, `src(name)`; neutral `provider.example` defaults when unset). Runs in `.github/workflows/site.yml` every 4h, started by the Worker's cron (the only timer).
   `ci/keep.mjs` is the shared brain (keep-set expiry, row mapping, enrich queue, scale
   guards); `scripts/refresh-data.mjs` is the *local* Playwright equivalent and **must stay in
   step** — the two held copies of this logic once, drifted, and silently re-introduced a
   fixed bug. `ci/test-enrich.mjs` fails if either re-inlines it. **One deliberate exception:**
   `@resvg/resvg-js` (ci/post-compose.mjs) — Node has no built-in font engine, so rasterising
   real text onto the generated post images needs a real one. See `ci/README.md`.
2. **Data (bundled + fetched)** — `src/data/stocks.json` (~350 rows) is `import`ed, so it ships
   in the JS bundle; `src/data/{seen,meta,sectors,pinned}.json` likewise. Per-ticker payloads are
   too big to bundle and are **lazy-fetched from `public/`** at
   `${import.meta.env.BASE_URL}forecasts/<T>.json`, `bullbear/<T>.json`, plus `reviews-recent.json`
   and `desc.json`. Always route those fetches through `BASE_URL` (now "/", but it was `/MarketPulse/` on
   GitHub Pages).
3. **App (`src/`)** — `App.tsx` holds all filter/sort/nav state and feeds four sections
   (`StockTable`, `BestOfBest`, `NewArrivals`, `Watchlist`) plus `StockModal`. Pure logic sits in
   dependency-free modules, each with a paired `src/<name>.check.ts` (hooks like
   `useLiveQuotes` export their pure parts for this) — keep it that way, that pairing is what makes it testable
   without React or Firebase. `consensus.ts` is covered from both sides: `consensusNull.check.ts`
   plus `ci/test-consensus-direction.mjs`.

The snapshot's `px`/`chg`/`mc` come from CNBC (Finnhub for the few it lacks) and `up` is computed from
`pt` and `px`, all in `ci/prices.mjs`, never from the provider. Nor are `n`/`ln`/`sec`/`desc`: `ci/profiles.mjs`
(CNBC, SEC, FinanceDatabase; a saved name never changes) and `ci/company-profile.mjs` (AI paragraphs from annual
filings, live only when `APPLY_AI_DESCRIPTIONS` in `site.yml` is `"true"`). See `ci/README.md` → Company profile.

**Live data & per-user state.** Prices are **CNBC-first, Finnhub fallback**. `useLiveQuotes`
polls the Worker's `/quotes` (`worker/cnbc.js` parses CNBC's display strings; 20s per-isolate
cache, app origin only) for the watchlist + on-screen rows; Finnhub — the Worker's `/live` relay WS (a
key allows ONE socket, so browsers must never connect to Finnhub directly) plus REST prevClose
seeds — carries only symbols CNBC lacks, or everything after 2 failed CNBC polls. `quotes.ts`
holds the pure rules (session clock, staleness, source switch, one-source-per-symbol merge).
Traps: CNBC's `previous_day_closing` equals `last` off-hours (prior close = `last - change`),
and open/high/low read `0.00` off-hours. `StockModal` takes quote + fundamentals from CNBC with
Finnhub per missing field (sector, 3-month volume, quarterly EPS stay Finnhub), chart bars from
the Worker's `/bars` (`worker/bars.js`: CNBC, server-owned windows, regular hours only, weekly
stamps shifted Sunday→Monday; Twelve Data only as a fallback), and FMP only for descriptions of
off-universe tickers. The modal opens on the CNBC quote the page already holds (`quoteStore`, fed
by the table's poll and a search prefetch); off-hours open/high/low come from the closed
session's daily bar (`/bars?range=OHLC&day=`), Finnhub's `/quote` only as a fallback. Daily+ bars stop at yesterday — `chartBars.ts` `withLive` adds today from
the quote. P/E history needs **split-only** closes (`splitOnlyCloses`: CNBC's `adjusted` also
removes spin-offs). The Worker deploys by hand: `cd worker && npx wrangler deploy`.

**Push notifications.** Preview: the bell's "Turn on" row shows only to the accounts in `accountFlags.ts` (`push`).
Everything in `notifications/<uid>` is also pushed to the user's devices
(`pushsubs/<uid>/<id>`, turned on from the bell: `usePush.ts`, `push.ts`; shown by `public/sw.js`,
which must never get a `fetch` handler). The sender is the Worker's hourly cron, not GitHub Actions
(owner ruling): `worker/pushSender.js` finds new reviews and landed tracking requests itself, then
pushes every unread entry newer than its `pushed` stamp, 20 devices per Durable Object alarm (free
plan: 50 requests per call). A new notification type is pushed as is; its text and icon go in
`pushText` (`worker/push.js`). Allowed push hosts are listed twice, `ENDPOINT` there and the
`pushsubs` rule, and a test compares them. Secrets: `VAPID_PRIVATE_KEY` (losing or changing it
invalidates every subscription) and `FIREBASE_SERVICE_ACCOUNT`.

Watchlist, thumb marks, saved filters, notifications and review-seen sets persist to Firebase
RTDB under `<path>/<uid>` — every path is enumerated in `database.rules.json`, so **adding a new
RTDB path means adding a rule** (`firebase-rules.yml` auto-deploys it on push to `main` — no approval; the environment has no required reviewers). The Firebase web
config in `src/watchlist.ts` is public by design. On localhost, `DEV_AUTH` swaps in a fake user
and localStorage — no real auth, no Firebase writes.

## Non-obvious rules

- **Never name the upstream data provider** — not in code, comments, docs, fixtures, commit
  messages or PR text. Say "the provider" / "upstream"; hosts, paths and payload keys go through
  `ci/source.mjs` (secrets), never literals. Product labels are **Pulse Score**, **AI Outlook**,
  **Upside / Risks**. A local pre-commit hook enforces this.
- **Pushing to `main` *is* the deploy.** The pipeline lives entirely in this repo; there is no
  external CI system. Never edit the workflow through the GitHub web UI. See `AGENTS.md`.
  `site.yml` deploys `dist/` to Firebase Hosting (https://marketpulse-app.web.app, via the
  `FIREBASE_TOKEN` secret). `redirect.yml` deploys `redirect/` to GitHub Pages only when it
  changes (Pages keeps the last deploy), so the old github.io URL forwards there. The worker's `ORIGIN` must match the Firebase site.
- **Never hand-edit** `src/data/*.json`, `public/forecasts/`, `public/bullbear/`,
  `public/reviews-recent.json` — CI overwrites them. `src/data/pinned.json` is the one exception
  (hand-maintained list of never-expiring tickers). Users' "Track this stock" requests go to
  `src/data/tracked.json` instead and expire like any other row — see `ci/track-requests.mjs`.
- **Never key staleness off file mtime.** `actions/checkout` restamps every file, which froze all
  forecasts for 9 days while CI ran ~40 times. Age comes from the committed
  `public/forecasts/_asOf.json` sidecar, or the `asOf` field inside each bullbear file.
- **Rotation queues order by `ea`/`ba` (attempt stamps), never `ls`.** `ls` is deliberately frozen
  for exactly the off-pull tickers being rotated, so ordering on it re-picks the same rows forever.
- **`ai` is 0–100 on both sources — never rescale it.** A stray `/10` shipped two rows on the
  wrong scale for 58 commits. `ci/test-ai-scale.mjs` guards it and cannot be silenced by
  "being careful" with its `floor` argument (lowering `floor` *weakens* the check).
- **An explicit `null` from the provider is data, not a gap.** `ss: null` means "no Pulse Score" and
  must render `—`; only an *absent* key means "payload reshaped, carry the previous value".
  Same shape of rule for `con: null` — such a row is kept by the filter and painted with no
  rating class, never as a Hold. **One deliberate exception (legacy-pull parity, owner ruling):** an
  *off-pull* row whose source explicitly says "no coverage" is written `con: "Neutral"`, 0/0/0, as
  the legacy pull wrote it (`NO_COVERAGE_ROW` in `ci/keep.mjs`); in-pull no-coverage stays `con: null`.
  Don't "fix" it; `noAnalystCoverage` (`src/trackState.ts`) recognises both.
- **`site.yml` gates code and data separately.** `npm test` runs pre-scrape on every trigger;
  the post-scrape "DATA GATE" (`npm run check:data`: the data-reading checks plus `tsc`, list in
  `package.json` — **add a new data-reading check there**, `ci/test-*.mjs` or `src/*.check.ts`) gates the snapshot this run just produced (the data checks read
  `src/data/*.json` off disk, so before the scrape they only vet the previous commit). Neither is
  `continue-on-error`; every scrape step above them is. The last step, the **Health gate**, turns
  a run red on a degraded source *after* the data shipped. See `ci/README.md` → Gates.
- **The DATA GATE also blocks on data LOSS vs the previous commit** (`ci/test-no-data-loss.mjs`:
  a vanished ticker, a STRICT field going null, too many rows losing pt/up/con/ss/AI, a shrunk
  forecast file) — and it blocks *every* data file, not just the bad one. A legitimate loss would
  freeze the site, so recovery is: read the `DATA LOSS:` lines, then dispatch `site.yml` once with
  `accept_data_loss=true` (manual only; scheduled runs never accept). Prefer that to editing
  `LIMITS`, which changes every future run; re-tune `LIMITS` only on `ci/replay-data-loss.mjs` evidence.
- **Tests are discovered by pattern** (`ci/test-*.mjs`, `src/*.check.ts`, `ci/keep.mjs`) — drop a
  file in and it runs, no runner edit. No test framework, no test dependency. A check that exits 0
  with no output, or has no assertion in its source, is reported **FAIL** — a gutted test is worse
  than none.
- **Price-alert logic is LOCKED** (`src/alertEngine.ts` + `alertEngine.check.ts`): the ±5%
  threshold, the ratchet (ref resets to the alert price), the re-fire guard, and what a row shows
  (big % since the last alert, gray "−30% since 10/03", or "since tracked" when `addAt` is unknown). Never change it — or edit a check
  expectation to make a change pass — without a direct instruction from the repo owner.
- Mark deliberate simplifications with a `ponytail:` comment naming the ceiling and the upgrade
  path (see `useLiveQuotes.ts` for the house style).
- CSS is one global `src/index.css`, tokens on `:root`. The palette is light "Steel Navy" —
  **`--gold` is navy `#1b3f73`**, not gold.

## Deeper reference

- `ci/README.md` — the pipeline in full: every source URL and verified payload shape, the
  keep/pin/sticky rules, the enrich queue's cost bound, the forecast paywall fallback, and the
  bug each guard exists to prevent. **Read it before touching `ci/`.**
- `docs/superpowers/` — specs + plans (notification bell, Twelve Data replacement).
- `design/` — static HTML/SVG explorations (icons, whales). Not part of the build.
