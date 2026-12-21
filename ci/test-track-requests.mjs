// Guards ci/track-requests.mjs: which requests get tracked, fetched, marked, cleared, and kept alive.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fetchRows, planFail, planFetch, planFold, planKeepalive, planMarks, planTracks, planUnrequest, rtdbUrl, seenFor, trackedEntry } from "./track-requests.mjs";
import { hashOf } from "./classify-themes.mjs";

const req = (ts, tracked = false) => ({ uid: "u", ts, tracked });
const iso = (ms) => new Date(ms).toISOString();

// oldest first, skips pinned and done, decodes BRK_B, drops junk keys, carries the request date
assert.deepEqual(
  planTracks({ NVDA: req(3), BRK_B: req(1), AAPL: req(2), DONE: req(0, true), "bad key": req(0) }, ["AAPL"], {}),
  [["BRK.B", iso(1)], ["NVDA", iso(3)]],
);
// already tracked with the same date → no rewrite; a newer re-request (after a drop) → new date
assert.deepEqual(planTracks({ NVDA: req(3) }, [], { NVDA: iso(3) }), []);
assert.deepEqual(planTracks({ NVDA: req(9) }, [], { NVDA: iso(3) }), [["NVDA", iso(9)]]);
// the per-run cap holds
assert.equal(planTracks(Object.fromEntries([...Array(30)].map((_, i) => [`T${i}`, req(i)])), [], {}).length, 20);
assert.deepEqual(planTracks(null, [], {}), []);

// only pending requests whose ticker now has a row get marked
// (root-relative paths, like planFail, so one PATCH at the DB root can carry both) — and it also
// clears a stale `err`, so a request that failed earlier doesn't show "couldn't fetch" once tracked
assert.deepEqual(planMarks({ BRK_B: req(1), NVDA: req(2), OLD: req(0, true) }, ["BRK.B", "OLD"], 99), {
  "trackRequests/BRK_B/tracked": true,
  "trackRequests/BRK_B/trackedAt": 99,
  "trackRequests/BRK_B/err": null,
});

// fetch only tracked, pending, row-less tickers
assert.deepEqual(planFetch({ BRK_B: req(1), NVDA: req(2), AAPL: req(3), OLD: req(0, true) }, ["BRK.B", "AAPL", "OLD"], ["AAPL"]), ["BRK.B"]);

// a done request whose row is gone (expired) is deleted so it can be requested again;
// pending ones and live ones are left alone
assert.deepEqual(planUnrequest({ GONE: req(1, true), LIVE: req(1, true), WAIT: req(1) }, ["LIVE"]), { GONE: null });

// a request that has been failing for more than 24h is cleared too, so it can be requested again;
// a fresher failure keeps being retried by every run
const H = 3_600_000;
const failed = (ageH) => ({ ...req(1), err: { at: 100 * H - ageH * H, msg: "fetch failed" } });
assert.deepEqual(planUnrequest({ OLDERR: failed(25), NEWERR: failed(1) }, [], 100 * H), { OLDERR: null });

// planFail: pending requests only get an err stamp (full RTDB paths); tracked / unknown ones don't
assert.deepEqual(planFail(["NNNN"], { NNNN: { tracked: false } }, 1), { "trackRequests/NNNN/err": { at: 1, msg: "fetch failed" } });
assert.deepEqual(planFail(["NNNN"], { NNNN: { tracked: true } }, 1), {});
assert.deepEqual(planFail(["NOPE"], { NNNN: { tracked: false } }, 1), {});
assert.deepEqual(planFail(["BRK.B", "OK"], { BRK_B: req(1), OK: req(1) }, 5), { "trackRequests/BRK_B/err": { at: 5, msg: "fetch failed" }, "trackRequests/OK/err": { at: 5, msg: "fetch failed" } });
assert.deepEqual(planFail(["NNNN"], { NNNN: { tracked: false, err: { at: 7, msg: "fetch failed" } } }, 99), { "trackRequests/NNNN/err": { at: 7, msg: "fetch failed" } }); // re-failing keeps the first time
{ const T0 = 100 * H - 25 * H; // failed again at 'now', still clears once 24h have passed since T0
  const again = planFail(["NNNN"], { NNNN: { ...req(1), err: { at: T0, msg: "x" } } }, 100 * H);
  assert.equal(again["trackRequests/NNNN/err"].at, T0);
  assert.deepEqual(planUnrequest({ NNNN: { ...req(1), err: again["trackRequests/NNNN/err"] } }, [], 100 * H), { NNNN: null }); }
assert.deepEqual(planFail([], { NNNN: req(1) }, 1), {});
// not covered (an ETF): its own err msg, and planFetch never retries it
assert.deepEqual(planFail(["CPER"], { CPER: req(1) }, 3, "not covered"), { "trackRequests/CPER/err": { at: 3, msg: "not covered" } });
assert.deepEqual(planFetch({ CPER: { ...req(1), err: { at: 3, msg: "not covered" } }, FCX: { ...req(1), err: { at: 3, msg: "fetch failed" } } }, ["CPER", "FCX"], []), ["FCX"]);

// watchlists (object or legacy array) are merged, de-duplicated, sorted, uid-free
assert.deepEqual(
  planKeepalive({ u1: { NVDA: "a", BRK_B: "b" }, u2: ["NVDA", "AMD", "bad key"], u3: null }, { TSM: 5, BAD: "x" }),
  { watched: ["AMD", "BRK.B", "NVDA"], viewed: { TSM: 5 } },
);
assert.deepEqual(planKeepalive(null, null), { watched: [], viewed: {} });

// ---- fold: lite-run trackedRows → repo files (site.yml, before pin) ----
const AS = "2026-10-21T10:00:00.000Z";
const T0 = "2026-10-20T00:00:00.000Z";
const brk = { t: "BRK.B", n: "Berkshire", ss: null, ai: 70, con: null, px: 500 };
const entry = trackedEntry(brk, { forecast: '[{"pt":1}]', bullbear: '{"bull":[],"bear":[],"asOf":"2026-10-21"}', pe: null }, T0, AS);
// the row travels as JSON text, so its explicit nulls (data, not gaps) survive RTDB
assert.equal(entry.row, JSON.stringify(brk));
assert.equal(entry.pe, null);
const base = { stocks: [{ t: "AAPL" }], tracked: {}, seen: {}, fcAsOf: { AAPL: T0 }, peIndex: {}, has: () => false };
const f = planFold({ BRK_B: entry }, base);
assert.deepEqual(f.stocks.map((r) => r.t), ["AAPL", "BRK.B"]);
assert.deepEqual(f.stocks[1], brk); // ss: null / con: null intact
assert.deepEqual(f.tracked, { "BRK.B": T0 }); // pin won't re-add it (request is already tracked=true)
assert.deepEqual(f.seen["BRK.B"], seenFor(brk, AS));
assert.deepEqual(f.files, [["public/forecasts/BRK.B.json", '[{"pt":1}]'], ["public/bullbear/BRK.B.json", '{"bull":[],"bear":[],"asOf":"2026-10-21"}']]);
assert.deepEqual(f.fcAsOf, { AAPL: T0, "BRK.B": AS }); // stamped like scrape-forecasts, so staleness still works
assert.deepEqual(f.peIndex, {}); // no P/E payload → no index entry → "updating", retried first
assert.deepEqual(f.folded, { BRK_B: AS });
assert.deepEqual(base.stocks, [{ t: "AAPL" }]); // inputs untouched
// a P/E payload gets its chart file and an ok index entry
assert.deepEqual(planFold({ X: trackedEntry({ t: "X" }, { pe: '{"asOf":"d","pts":[]}' }, T0, AS) }, base).peIndex, { X: { a: AS, ok: true } });
// row already in the repo (site run got it itself): no duplicate, existing files and seen kept,
// a newer tracked date kept — but it still counts as folded so `clear` deletes it
const again = planFold({ BRK_B: entry }, { ...base, stocks: [brk], seen: { "BRK.B": { d: "x" } }, tracked: { "BRK.B": AS }, has: () => true });
assert.equal(again.stocks.length, 1);
assert.deepEqual(again.files, []);
assert.deepEqual(again.seen, { "BRK.B": { d: "x" } });
assert.deepEqual(again.tracked, { "BRK.B": AS });
assert.deepEqual(again.folded, { BRK_B: AS });
// scrape-pe's cache rides along: written for a new ticker, kept if the repo already has one
assert.deepEqual(planFold({ BRK_B: entry }, { ...base, peCache: { BRK_B: "c" } }).files.at(-1), ["ci/cache/pe/BRK.B.json", "c"]);
assert.deepEqual(planFold({ BRK_B: entry }, { ...base, stocks: [brk], has: () => true, hasCache: () => true, peCache: { BRK_B: "c" } }).files, []);
// a ticker new to stocks.json overwrites orphaned files from an earlier tenure
assert.equal(planFold({ BRK_B: entry }, { ...base, has: () => true }).files.length, 2);
// junk (unparseable row, row for another ticker, no asOf) is skipped and never cleared
const junk = planFold({ A: { row: "{", asOf: AS }, B: trackedEntry({ t: "C" }, {}, T0, AS), D: { row: '{"t":"D"}' } }, base);
assert.deepEqual([junk.stocks.length, junk.folded], [1, {}]);
assert.deepEqual(planFold(null, base).folded, {});
assert.equal(trackedEntry({ t: "X" }, { tldr: "Makes things." }, T0, AS).tldr, "Makes things.");
assert.equal(trackedEntry({ t: "X" }, {}, T0, AS).tldr, null);
// the fold keeps the lite run's TL;DR for a new row, keyed to that row's hash
const tl = planFold({ X: trackedEntry({ t: "X", n: "Xco", desc: "d" }, { tldr: "Makes things." }, T0, AS) }, base).tldrs;
assert.deepEqual(tl, { X: [hashOf({ t: "X", n: "Xco", desc: "d" }), "Makes things."] });
assert.deepEqual(planFold({ BRK_B: entry }, base).tldrs, {}); // no line, nothing stored

console.log("track-requests: ok");

// ---- RTDB URL: production by default; an emulator (RTDB_URL) keeps its ?ns= on every path ----
const PROD = "https://marketpulse-df5d9-default-rtdb.europe-west1.firebasedatabase.app";
assert.equal(rtdbUrl("trackRequests.json"), `${PROD}/trackRequests.json`);
assert.equal(rtdbUrl("trackedRows.json?shallow=true"), `${PROD}/trackedRows.json?shallow=true`);
assert.equal(rtdbUrl("trackedRows/BRK_B.json"), `${PROD}/trackedRows/BRK_B.json`);
const EMU = "http://127.0.0.1:9000?ns=marketpulse-df5d9-default-rtdb";
assert.equal(rtdbUrl(".json", EMU), "http://127.0.0.1:9000/.json?ns=marketpulse-df5d9-default-rtdb");
assert.equal(rtdbUrl("trackedRows.json?shallow=true", EMU), "http://127.0.0.1:9000/trackedRows.json?shallow=true&ns=marketpulse-df5d9-default-rtdb");
assert.equal(rtdbUrl("trackRequests/NNNN.json", "http://127.0.0.1:9000/"), "http://127.0.0.1:9000/trackRequests/NNNN.json");

// M3: the lite fetch loop is bounded by a deadline (track-requests.yml's job is 10 min; 20 tickers x
// (30s plain + 3 x 90s FlareSolverr) is far more). Past it, every un-attempted ticker goes to `failed`
// (so `fail` stamps err) and the loop returns, so $GITHUB_OUTPUT is written before the job is killed.
{
  let now = 0;
  const tried = [];
  const getRow = async (t) => { tried.push(t); now += 100; if (t === "BAD") throw new Error("no name"); return { t }; };
  const r = await fetchRows(["A", "BAD", "B", "C", "D"], { getRow, passed: () => now >= 250, breakerOpen: () => false });
  console.log("M3 deadline at 250 ->", JSON.stringify({ tried, got: r.got.map((x) => x.t), failed: r.failed }));
  assert.deepEqual(tried, ["A", "BAD", "B"], "nothing starts past the deadline");
  assert.deepEqual(r.got.map((x) => x.t), ["A", "B"]);
  assert.deepEqual(r.failed, ["BAD", "C", "D"], "the failure and the un-attempted both reach `failed`");
  let n = 0;
  const br = await fetchRows(["A", "B", "C"], { getRow: async (t) => ({ t }), passed: () => false, breakerOpen: () => n++ >= 1 });
  assert.deepEqual([br.got.map((x) => x.t), br.failed, br.breakerHit], [["A"], ["B", "C"], true], "open breaker -> rest failed");
  const nc = await fetchRows(["ETF", "BAD"], { getRow: async (t) => { throw new Error(t === "ETF" ? "not covered upstream (no profile)" : "unusable response"); }, passed: () => false, breakerOpen: () => false });
  assert.deepEqual([nc.uncovered, nc.failed], [["ETF"], ["BAD"]], "not covered -> uncovered, not failed");
  const ok = await fetchRows(["ETF"], { canary: "AAPL", getRow: async (t) => { if (t === "ETF") throw new Error("not covered upstream (no profile)"); return { t }; }, passed: () => false, breakerOpen: () => false });
  assert.deepEqual([ok.uncovered, ok.failed, ok.got, !!ok.canaryBad], [["ETF"], [], [], false], "canary fine -> trust not covered (canary row not kept)");
  const rs = await fetchRows(["ETF", "X"], { canary: "AAPL", getRow: async () => { throw new Error("not covered upstream (no profile)"); }, passed: () => false, breakerOpen: () => false });
  assert.deepEqual([rs.uncovered, rs.failed, rs.canaryBad], [[], ["ETF", "X"], true], "a covered ticker reads not covered too (reshape) -> all failed, red run");
  const src = readFileSync(new URL("./track-requests.mjs", import.meta.url), "utf8");
  const fetchMode = src.slice(src.indexOf('mode === "fetch"'), src.indexOf('mode === "mark"'));
  assert.match(fetchMode, /stepDeadline\(/, "the fetch mode sets a deadline");
  assert.match(fetchMode, /getPayload\([^;]*deadline: STEP\.at/, "and every request is bounded by it");
  const up = readFileSync(new URL("./upstream.mjs", import.meta.url), "utf8");
  assert.match(up, /getText\([^;]*\.\.\.opts,/, "getPayload hands the deadline (opts) to getText");
  assert.doesNotMatch(src, /leaving the remaining requests pending/, "the breaker log says what happens: they are marked failed");
}
console.log("track-requests: fetch deadline ok");
