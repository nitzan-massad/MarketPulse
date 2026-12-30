// User "Track this stock" requests — RTDB `trackRequests/<KEY>` → src/data/tracked.json.
// Tracked is NOT pinned: a tracked ticker expires by the same rules as any other (ci/keep.mjs).
//
//   node ci/track-requests.mjs fold    site.yml, BEFORE pin: rows the lite run published to RTDB
//                                      `trackedRows/<KEY>` join the repo (stocks/tracked/seen.json +
//                                      public/forecasts|bullbear|pe and their sidecars), and the
//                                      folded {KEY: asOf} goes to $RUNNER_TEMP for `clear`
//   node ci/track-requests.mjs pin     before the refresh: pending requests join tracked.json,
//                                      so this run's keep-set backfill fetches them (ci/keep.mjs).
//                                      Also snapshots every watchlist + `views` into keepalive.json,
//                                      and clears requests whose stock has since been dropped so
//                                      the ticker can be requested again
//   node ci/track-requests.mjs fetch   lite run only (track-requests.yml): tracked requests with
//                                      no stocks.json row get one now (analysis payload; a
//                                      null row, or one with no name or price, is a failure). The
//                                      fetched tickers go to $GITHUB_OUTPUT (`tickers`, the scrapers'
//                                      ONLY) and the failed ones too (`failed`)
//   node ci/track-requests.mjs fail    lite run, last step (always): stamps `err` on the pending
//                                      requests that failed ($FAILED) or never reached trackedRows
//                                      ($TICKERS fetched but not uploaded, e.g. a red data gate),
//                                      so the app says so; exits 1 when any did
//   node ci/track-requests.mjs upload  lite run only, after its data gate: each $TICKERS row +
//                                      payloads → `trackedRows/<KEY>` (what the app reads live) and
//                                      `trackedRevs/<KEY>/<ms>` (history, never deleted)
//   node ci/track-requests.mjs mark    after the deploy (site) / the upload (lite): requests whose
//                                      ticker now has a row on disk flip to tracked=true
//   node ci/track-requests.mjs clear   site.yml, after the deploy: deletes the folded
//                                      `trackedRows/<KEY>` — only if its asOf is still the folded one
//
// The lite run never commits: it publishes to RTDB, so it never waits behind site.yml, and the app
// merges `trackedRows` over its bundle at load. site.yml's fold is what makes it permanent, and it
// MUST run before pin: the request is already tracked=true, so pin won't re-add it, and without the
// row planUnrequest would delete the request (pin also treats trackedRows keys as rows, for the
// seconds between a fold and a lite run landing).
//
// Marking waits for a real row, not for the pin: a run whose scrape got blocked leaves the request
// pending and the next run marks it.
//
// Auth: FIREBASE_SERVICE_ACCOUNT (the service-account JSON) is exchanged for an OAuth token
// with node:crypto — admin access, so it bypasses the rules that stop users writing tracked=true
// (and that keep trackedRows read-only / trackedRevs private).
// No secret => every mode logs and exits 0; this step must never block the deploy.
import { createSign } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { hashOf } from "./classify-themes.mjs";
import { mergeRow, rowFromOutlook } from "./keep.mjs";
import { applyPrices } from "./prices.mjs";
import { applyProfiles } from "./profiles.mjs";
import { makeBreaker, health, stepDeadline } from "./src-fetch.mjs";
import { getPayload, NOT_COVERED } from "./upstream.mjs";

const DB = "https://marketpulse-df5d9-default-rtdb.europe-west1.firebasedatabase.app";
// RTDB_URL + RTDB_TOKEN: point every mode at a Firebase emulator instead (local e2e only — CI never
// sets them), e.g. RTDB_URL="http://127.0.0.1:9000?ns=marketpulse-df5d9-default-rtdb" RTDB_TOKEN=owner
// (the emulator treats "Bearer owner" as admin). The token is honoured ONLY with RTDB_URL, so it can
// never be sent to production; production still needs FIREBASE_SERVICE_ACCOUNT.
const EMU = process.env.RTDB_URL && process.env.RTDB_TOKEN ? { url: process.env.RTDB_URL, token: process.env.RTDB_TOKEN } : null;
/** `path` (may carry its own query, e.g. "x.json?shallow=true") under `base`; base's query (the
 *  emulator's `ns`) is kept on every request. */
export function rtdbUrl(path, base = DB) {
  const b = new URL(base);
  const u = new URL(path, `${b.origin}${b.pathname.replace(/\/?$/, "/")}`);
  for (const [k, v] of b.searchParams) u.searchParams.set(k, v);
  return u.href;
}
const PINNED = "src/data/pinned.json";
const TRACKED = "src/data/tracked.json";
const TLDRS = "src/data/company-tldrs.json";
const KEEPALIVE = "src/data/keepalive.json";
const STOCKS = "src/data/stocks.json";
const SEEN = "src/data/seen.json";
const FC_ASOF = "public/forecasts/_asOf.json";
const PE_INDEX = "public/pe/_asOf.json";
const FOLDED = `${process.env.RUNNER_TEMP || tmpdir()}/tracked-folded.json`; // fold → clear, same job
const FS_URL = process.env.FLARESOLVERR_URL || "http://localhost:8191/v1";
// ponytail: flat cap against request spam — every pin costs a payload fetch every run, forever.
// Per-user quotas if one account ever floods it.
const MAX_NEW_PER_RUN = 20;

/** RTDB keys can't hold "." — the client stores BRK.B as BRK_B. */
export const keyToTicker = (k) => k.replace(/_/g, ".");
export const tickerToKey = (t) => t.replace(/\./g, "_");

/** The seen.json entry a lite-run arrival gets — the shape refresh-data-ci gives a pins-only
 *  arrival: "baseline", so New Arrivals isn't flooded. */
export const seenFor = (row, iso) => ({ d: "baseline", ls: iso, ss: row.ss, ai: row.ai, con: row.con, l: ["p"], ea: iso, ba: iso });

/** One `trackedRows/<KEY>` value. Every payload is the file's JSON TEXT, not an object: RTDB drops
 *  null fields and turns arrays into objects, and `ss: null` / `con: null` are data (CLAUDE.md), so a
 *  round-trip through RTDB objects would silently change what the fold commits. */
export const trackedEntry = (row, files, trackedAt, asOf) => ({
  row: JSON.stringify(row),
  forecast: files.forecast ?? null,
  bullbear: files.bullbear ?? null,
  pe: files.pe ?? null,
  // the modal's one-line TL;DR (plain text); the fold stores it in company-tldrs.json
  tldr: files.tldr ?? null,
  trackedAt,
  asOf,
});

const PAYLOAD_DIRS = { forecast: "forecasts", bullbear: "bullbear", pe: "pe" };

/** RTDB `trackedRows` → what site.yml's fold writes. Pure: `has(dir, t)` says whether the repo
 *  already has public/<dir>/<t>.json. Only fills gaps — an existing row, file or newer tracked date
 *  wins, so a re-fold of an uncleared entry is a no-op — except that a ticker NEW to stocks.json
 *  overwrites its files: those are orphans from an earlier tenure, older than the lite run's. Sidecars are stamped like the scrapers:
 *  forecasts/_asOf.json[T] = ISO, pe/_asOf.json[T] = { a, ok:true }; bullbear carries its asOf in
 *  the file itself. Returns the new state, the files to write and the {KEY: asOf} folded. */
export function planFold(rows, { stocks, tracked, seen, fcAsOf, peIndex, has, peCache = {}, hasCache = () => false, tldrs = {} }) {
  const out = { stocks: [...stocks], tracked: { ...tracked }, seen: { ...seen }, fcAsOf: { ...fcAsOf }, peIndex: { ...peIndex }, tldrs: { ...tldrs }, files: [], folded: {} };
  const have = new Set(stocks.map((r) => r.t));
  for (const [k, e] of Object.entries(rows || {})) {
    const t = keyToTicker(k);
    let row;
    try { row = JSON.parse(e?.row); } catch { continue; }
    if (row?.t !== t || typeof e.asOf !== "string") continue; // junk: leave it in RTDB, unfolded
    const fresh = !have.has(t);
    if (fresh) {
      out.stocks.push(row);
      have.add(t);
      out.seen[t] ??= seenFor(row, e.asOf);
    }
    if (e.trackedAt && !((out.tracked[t] || "") >= e.trackedAt)) out.tracked[t] = e.trackedAt;
    // the lite run's TL;DR, keyed to the row it was written for, so site.yml doesn't ask again
    if (fresh && typeof e.tldr === "string") out.tldrs[t] = [hashOf(row), e.tldr];
    for (const [kind, dir] of Object.entries(PAYLOAD_DIRS)) {
      if (typeof e[kind] !== "string" || (!fresh && has(dir, t))) continue;
      out.files.push([`public/${dir}/${t}.json`, e[kind]]);
      if (kind === "forecast") out.fcAsOf[t] = e.asOf;
      if (kind === "pe") out.peIndex[t] = { a: e.asOf, ok: true };
    }
    // scrape-pe's inputs (5Y closes, EPS), so the folded chart keeps moving with the price
    // without re-fetching its CNBC closes
    if (typeof peCache[k] === "string" && (fresh || !hasCache(t))) out.files.push([`ci/cache/pe/${t}.json`, peCache[k]]);
    out.folded[k] = e.asOf;
  }
  return out;
}

/** Pending requests → [ticker, request ISO date] to write to tracked.json (not pinned, oldest
 *  first, capped). A re-request of a dropped ticker carries a newer date, which restarts its clock. */
export function planTracks(requests, pinned, tracked = {}, cap = MAX_NEW_PER_RUN) {
  const pins = new Set(pinned);
  return Object.entries(requests || {})
    .filter(([, r]) => r && r.tracked === false)
    .sort(([, a], [, b]) => (a.ts || 0) - (b.ts || 0))
    .map(([k, r]) => [keyToTicker(k), new Date(r.ts || Date.now()).toISOString()])
    .filter(([t, iso]) => /^[A-Z0-9.-]{1,12}$/.test(t) && !pins.has(t) && !((tracked[t] || "") >= iso))
    .slice(0, cap);
}

const ERR_TTL_MS = 24 * 3_600_000;
// err.msg for a ticker the source has no analysis page for (an ETF): not retried, doesn't fail the run.
// planUnrequest still clears it after 24h, so a misread self-heals and the user can ask again.
export const NOT_COVERED_MSG = "not covered";

/** Requests to delete (→ null patch under trackRequests), so the ticker can be requested again (the
 *  rules only allow creating a request): done ones whose ticker has no row any more (it expired),
 *  and pending ones whose fetch has been failing for over 24h (`err.at`; every 4h run retries
 *  until then). */
export function planUnrequest(requests, rowTickers, now = Date.now()) {
  const rows = new Set(rowTickers);
  return Object.fromEntries(Object.entries(requests || {})
    .filter(([k, r]) => (r?.tracked === true && !rows.has(keyToTicker(k)))
      || (r?.tracked === false && typeof r.err?.at === "number" && now - r.err.at > ERR_TTL_MS))
    .map(([k]) => [k, null]));
}

/** RTDB `watchlist` (per-uid object, or a legacy array) + `views` → keepalive.json. No uids. */
export function planKeepalive(watchlists, views) {
  const watched = new Set();
  for (const l of Object.values(watchlists || {})) {
    for (const t of Array.isArray(l) ? l : Object.keys(l || {})) {
      // watched tickers are ADDED to the keep set, so junk must not reach a payload fetch
      if (typeof t === "string" && /^[A-Z0-9._-]{1,12}$/.test(t)) watched.add(keyToTicker(t));
    }
  }
  const viewed = {};
  for (const [k, ms] of Object.entries(views || {})) if (typeof ms === "number") viewed[keyToTicker(k)] = ms;
  return { watched: [...watched].sort(), viewed };
}

/** Pending request keys whose ticker now has a stocks.json row → the RTDB patch (root-relative
 *  paths) that marks them, and clears any `err` an earlier run left (tracked wins in the app too). */
export function planMarks(requests, rowTickers, now = Date.now()) {
  const rows = new Set(rowTickers);
  const patch = {};
  for (const [k, r] of Object.entries(requests || {})) {
    if (r?.tracked === false && rows.has(keyToTicker(k))) {
      patch[`trackRequests/${k}/tracked`] = true;
      patch[`trackRequests/${k}/trackedAt`] = now;
      patch[`trackRequests/${k}/err`] = null;
    }
  }
  return patch;
}

/** Tickers this run could not deliver → the root-relative RTDB patch stamping `err` on their PENDING
 *  requests (the app shows "couldn't fetch yet"). Admin write: the rules only let users create. */
export function planFail(failed, requests, now = Date.now(), msg = "fetch failed") {
  const patch = {};
  for (const t of failed) {
    const k = tickerToKey(t);
    if (requests?.[k]?.tracked === false) patch[`trackRequests/${k}/err`] = { at: requests[k].err?.at ?? now, msg }; // keep the first failure time, or the 24h clear never comes
  }
  return patch;
}

/** Pending requests that are tracked but have no row yet → the tickers the lite run fetches. */
export function planFetch(requests, tracked, rowTickers, cap = MAX_NEW_PER_RUN) {
  const rows = new Set(rowTickers);
  return Object.entries(requests || {})
    .filter(([, r]) => r?.tracked === false && r.err?.msg !== NOT_COVERED_MSG) // no retries: the source has no page for it
    .map(([k]) => keyToTicker(k))
    .filter((t) => tracked.includes(t) && !rows.has(t))
    .slice(0, cap);
}

function readJson(path, fallback) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return fallback; }
}

// Transport is ci/src-fetch.mjs (shared with the other scrapers): a Cloudflare firewall block fails
// at once instead of being retried. The analysis pull has a breaker: after 3 blocks the lite run stops
// asking; the rest go to `failed` (err stamped by `fail`) and stay pending for the next run.
const aiBreaker = makeBreaker();

/** The lite fetch loop. `passed()` is the step deadline: nothing starts past it, and every ticker
 *  not attempted goes to `failed` (with fetch failures and breaker skips), so `fail` stamps `err`
 *  instead of leaving the request on "Loading analyst data" when the job is killed. */
export async function fetchRows(want, { getRow, passed, breakerOpen, canary }) {
  const got = [], failed = [], uncovered = [];
  let breakerHit = false, cut = 0;
  for (const t of want) {
    if (passed()) { failed.push(t); cut++; continue; }
    if (breakerOpen()) { breakerHit = true; failed.push(t); continue; }
    try { got.push(await getRow(t)); } catch (e) { console.log(`  ${t}: analysis skip (${e.message})`); (NOT_COVERED.test(e.message) ? uncovered : failed).push(t); }
  }
  if (cut) console.log(`  fetch deadline reached: ${cut} request(s) not attempted, marked failed (retried next run)`);
  // "not covered" is also what an upstream reshape (or a stale SRC_MAP id) looks like for EVERY ticker:
  // trust it only if a ticker we know is covered still reads fine; otherwise it's a failure (red run).
  let canaryBad = false;
  if (uncovered.length && canary) {
    try { await getRow(canary); } catch (e) { canaryBad = true; console.log(`  ${canary} (known covered) also failed (${e.message}): "not covered" is not trusted this run`); }
    if (canaryBad) failed.push(...uncovered.splice(0));
  }
  return { got, failed, uncovered, breakerHit, canaryBad };
}

/** The lite run starts FlareSolverr in the background (track-requests.yml) so an empty run never
 *  waits for it: block here, only once there is something to fetch. Its root answers 200 when ready. */
async function waitForFlare(ms = 180_000) {
  const root = new URL(FS_URL).origin;
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 2000))) {
    try { if ((await fetch(root)).ok) return; } catch { /* not up yet */ }
  }
  console.log(`  FlareSolverr not up after ${ms / 1000}s — fetching anyway, the fetch retries`);
}

async function accessToken(sa) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const iat = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email",
    aud: "https://oauth2.googleapis.com/token",
    iat,
    exp: iat + 3600,
  })}`;
  const sig = createSign("RSA-SHA256").update(unsigned).sign(sa.private_key, "base64url");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${sig}` }),
  });
  if (!res.ok) throw new Error(`token ${res.status}: ${await res.text()}`);
  return (await res.json()).access_token;
}

async function rtdbRes(token, method, path, body, headers = {}) {
  return fetch(rtdbUrl(path, EMU?.url ?? DB), {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
    body: body && JSON.stringify(body),
  });
}

async function rtdb(token, method, path, body) {
  const res = await rtdbRes(token, method, path, body);
  if (!res.ok) throw new Error(`${method} ${path} ${res.status}: ${await res.text()}`);
  return res.json();
}

// verbatim (no trim), so the fold writes back byte-for-byte what the scraper wrote
const readText = (path) => { try { return readFileSync(path, "utf8"); } catch { return null; } };

async function main(mode) {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT && !EMU) {
    console.log("FIREBASE_SERVICE_ACCOUNT not set — skipping track requests.");
    return;
  }
  if (EMU) console.log(`RTDB: emulator ${new URL(EMU.url).origin}`);
  const token = EMU ? EMU.token : await accessToken(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT));
  const tracked = readJson(TRACKED, {});

  if (mode === "fold") {
    // ponytail: whole-tree GET of trackedRows — it only holds rows not yet folded, so it stays
    // a handful. Same whole-tree GETs below.
    const rows = await rtdb(token, "GET", "trackedRows.json");
    const peCache = (await rtdb(token, "GET", "trackedPeCache.json")) || {};
    const f = planFold(rows, {
      stocks: readJson(STOCKS, []), tracked, seen: readJson(SEEN, {}),
      fcAsOf: readJson(FC_ASOF, {}), peIndex: readJson(PE_INDEX, {}),
      has: (dir, t) => existsSync(`public/${dir}/${t}.json`),
      peCache, hasCache: (t) => existsSync(`ci/cache/pe/${t}.json`),
      tldrs: readJson(TLDRS, {}),
    });
    const n = Object.keys(f.folded).length;
    if (n) {
      mkdirSync("ci/cache/pe", { recursive: true });
      for (const [path, text] of f.files) writeFileSync(path, text);
      // each file in the format its writer uses (refresh-data-ci / scrape-forecasts / scrape-pe)
      writeFileSync(STOCKS, JSON.stringify(f.stocks));
      writeFileSync(SEEN, JSON.stringify(f.seen));
      writeFileSync(TRACKED, JSON.stringify(f.tracked) + "\n");
      writeFileSync(TLDRS, JSON.stringify(f.tldrs, null, 1) + "\n");
      writeFileSync(FC_ASOF, JSON.stringify(f.fcAsOf, null, 1));
      writeFileSync(PE_INDEX, JSON.stringify(Object.fromEntries(Object.entries(f.peIndex).sort())) + "\n");
    }
    writeFileSync(FOLDED, JSON.stringify(f.folded));
    console.log(`  folded trackedRows: ${n}${n ? `: ${Object.keys(f.folded).map(keyToTicker).join(", ")} (${f.files.length} files)` : ""}`);
    return;
  }
  if (mode === "clear") {
    const folded = readJson(FOLDED, {});
    let cleared = 0;
    for (const [k, asOf] of Object.entries(folded)) {
      // ETag + if-match: deletes only the exact entry folded. A lite run that rewrote it since
      // (new asOf) gets a 412 and its entry waits for the next fold. trackedRevs is never touched.
      const cur = await rtdbRes(token, "GET", `trackedRows/${k}.json`, undefined, { "X-Firebase-ETag": "true" });
      if (!cur.ok) { console.log(`  ${k}: GET ${cur.status}, kept`); continue; }
      if ((await cur.json())?.asOf !== asOf) continue;
      const del = await rtdbRes(token, "DELETE", `trackedRows/${k}.json`, undefined, { "if-match": cur.headers.get("etag") });
      if (del.ok) {
        cleared++;
        await rtdbRes(token, "DELETE", `trackedPeCache/${k}.json`); // a cache, not history: no revision
      } else console.log(`  ${k}: DELETE ${del.status}, kept`);
    }
    console.log(`  cleared trackedRows: ${cleared}/${Object.keys(folded).length}`);
    return;
  }
  if (mode === "upload") {
    const stocks = readJson(STOCKS, []);
    const tldrs = readJson(TLDRS, {});
    const asOf = new Date().toISOString();
    const ms = Date.parse(asOf);
    const patch = {};
    for (const t of (process.env.TICKERS || "").split(",").filter(Boolean)) {
      const row = stocks.find((r) => r.t === t);
      if (!row) { console.log(`  ${t}: no row on disk, not uploaded`); continue; }
      const files = Object.fromEntries(Object.entries(PAYLOAD_DIRS).map(([kind, dir]) => [kind, readText(`public/${dir}/${t}.json`)]));
      files.tldr = tldrs[t]?.[1];
      const entry = trackedEntry(row, files, tracked[t] || asOf, asOf);
      // one multi-path PATCH at the root: sets just these two children, never the parents
      patch[`trackedRows/${tickerToKey(t)}`] = entry;
      patch[`trackedRevs/${tickerToKey(t)}/${ms}`] = entry;
      // separate path: the app reads all of trackedRows, and this is up to ~16 KB it never needs
      const cache = readText(`ci/cache/pe/${t}.json`);
      if (cache) patch[`trackedPeCache/${tickerToKey(t)}`] = cache;
    }
    if (Object.keys(patch).length) await rtdb(token, "PATCH", ".json", patch);
    console.log(`  uploaded trackedRows: ${Object.keys(patch).filter((k) => k.startsWith("trackedRows/")).length}`);
    return;
  }

  // ponytail: whole-tree GETs (all requests, all watchlists, all views) — fine at hobby scale;
  // shallow/indexed queries if any of them ever reaches MBs.
  const all = await rtdb(token, "GET", "trackRequests.json");
  const pending = Object.fromEntries(Object.entries(all || {}).filter(([, r]) => r?.tracked === false));
  console.log(`track requests: ${Object.keys(pending).length} pending`);

  if (mode === "pin") {
    const add = planTracks(pending, readJson(PINNED, []), tracked);
    if (add.length) writeFileSync(TRACKED, JSON.stringify({ ...tracked, ...Object.fromEntries(add) }) + "\n");
    console.log(`  tracked +${add.length}${add.length ? `: ${add.map(([t]) => t).join(", ")}` : ""}`);
    // The lite run never commits, so keepalive.json and the cleanup would be thrown away; site.yml does both.
    if (process.env.LITE === "1") return;
    // Requests only — never touch tracked.json here: its date is what lets a dropped ticker stay dropped.
    // a trackedRows ticker is live in the app, just not folded yet: it counts as a row
    const live = Object.keys((await rtdb(token, "GET", "trackedRows.json?shallow=true")) || {}).map(keyToTicker);
    const gone = planUnrequest(all, [...readJson(STOCKS, []).map((r) => r.t), ...live]);
    if (Object.keys(gone).length) await rtdb(token, "PATCH", "trackRequests.json", gone);
    console.log(`  cleared dropped requests: ${Object.keys(gone).length}`);
    const [wl, views] = await Promise.all([rtdb(token, "GET", "watchlist.json"), rtdb(token, "GET", "views.json")]);
    const ka = planKeepalive(wl, views);
    writeFileSync(KEEPALIVE, JSON.stringify(ka) + "\n");
    console.log(`  keepalive: ${ka.watched.length} watched, ${Object.keys(ka.viewed).length} viewed`);
  } else if (mode === "fetch") {
    const stocks = JSON.parse(readFileSync(STOCKS, "utf8"));
    const seen = JSON.parse(readFileSync(SEEN, "utf8"));
    const now = new Date().toISOString();
    // track-requests.yml kills the job at 10 min, and a kill inside this step loses its outputs, so
    // `fail` would stamp nothing. 5 min from here (FlareSolverr wait included) leaves room for the
    // payload scrapers, the gate and the upload; STEP_DEADLINE_MS overrides it.
    const STEP = stepDeadline(Number(process.env.STEP_DEADLINE_MS) || 5 * 60_000);
    const want = planFetch(pending, Object.keys(tracked), stocks.map((r) => r.t));
    if (want.length) await waitForFlare(Math.min(180_000, Math.max(0, STEP.at - Date.now())));
    const res = await fetchRows(want, {
      passed: () => STEP.passed(),
      breakerOpen: () => aiBreaker.open(),
      canary: stocks[0]?.t,
      getRow: async (t) => {
        const row = mergeRow(undefined, rowFromOutlook(await getPayload("analysis", t, { flareUrl: FS_URL, tries: 3, breaker: aiBreaker, deadline: STEP.at }), t));
        if (row?.t) await applyPrices([row]);
        if (row?.px == null) throw new Error("no row in the payload, or no price");
        return row;
      },
    });
    if (res.canaryBad) health("analysis: a covered ticker failed while others read not covered");
    if (res.breakerHit) { health("breaker open: analysis"); console.log("  analysis breaker open: the remaining requests are marked failed (err stamped, retried next run)"); }
    const failed = res.failed, got = [];
    // once for all rows: it can download FinanceDatabase. A blank sector or description is fine, no name is not.
    if (res.got.length) await applyProfiles(res.got);
    for (const row of res.got) {
      if (!row.n) { console.log(`  ${row.t}: no name from any source`); failed.push(row.t); continue; }
      stocks.push(row); seen[row.t] = seenFor(row, now); got.push(row.t);
    }
    if (got.length) {
      writeFileSync(STOCKS, JSON.stringify(stocks));
      writeFileSync(SEEN, JSON.stringify(seen));
    }
    console.log(`  fetched rows: ${got.length}${got.length ? `: ${got.join(", ")}` : ""}`);
    if (failed.length) console.log(`  failed: ${failed.join(", ")}`);
    if (res.uncovered.length) console.log(`  not covered by the source (live price only): ${res.uncovered.join(", ")}`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tickers=${got.join(",")}\nfailed=${failed.join(",")}\nuncovered=${res.uncovered.join(",")}\n`);
  } else if (mode === "mark") {
    const rows = JSON.parse(readFileSync(STOCKS, "utf8")).map((r) => r.t);
    const patch = planMarks(pending, rows);
    if (Object.keys(patch).length) await rtdb(token, "PATCH", ".json", patch);
    console.log(`  marked tracked: ${Object.keys(patch).length / 3}`);
  } else if (mode === "fail") {
    // fetch's failures, plus anything it fetched that never reached trackedRows (a red data gate or
    // a failed upload skips the steps in between)
    const live = (await rtdb(token, "GET", "trackedRows.json?shallow=true")) || {};
    const lost = (process.env.TICKERS || "").split(",").filter(Boolean).filter((t) => !(tickerToKey(t) in live));
    const bad = [...new Set([...(process.env.FAILED || "").split(",").filter(Boolean), ...lost])];
    const uncov = (process.env.UNCOVERED || "").split(",").filter(Boolean);
    const patch = { ...planFail(uncov, pending, Date.now(), NOT_COVERED_MSG), ...planFail(bad, pending) };
    if (Object.keys(patch).length) await rtdb(token, "PATCH", ".json", patch);
    if (uncov.length) console.log(`  not covered (no retries): ${uncov.join(", ")}`);
    console.log(`  failed requests: ${bad.length ? bad.join(", ") : "none"}`);
    if (bad.length) process.exitCode = 1;
  } else {
    throw new Error(`usage: track-requests.mjs fold|pin|fetch|upload|mark|fail|clear (got ${mode})`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main(process.argv[2]);
