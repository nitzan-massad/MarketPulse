// ci/upstream.mjs getPayload against a local stub upstream (no network): required headers, ticker
// rename hop, "not covered" as a final answer, 429 -> pause + one retry with no FlareSolverr call,
// FlareSolverr capped at one try, redirect loop.
import assert from "node:assert/strict";
import { createServer } from "node:http";

const hits = { flare: 0, fn: [] };
let busy = 0; // how many 429s the stub still owes
const wire = (o) => JSON.stringify({ t: 10, i: 0, p: { k: ["result", "error"], v: [o, { t: 2, s: 0 }] } });
const ratings = { t: 10, i: 1, p: { k: ["ratings"], v: [{ t: 9, i: 2, a: [] }] } };
const server = createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/flare") { hits.flare++; res.end(JSON.stringify({ status: "error", message: "stub" })); return; }
  const ticker = JSON.parse(u.searchParams.get("payload")).t.p.v[0].p.v[0].s;
  hits.fn.push(ticker);
  if (req.headers["x-tsr-serverfn"] !== "true" || !req.headers.referer?.includes(`/stocks/${ticker}/`)) { res.end("Forbidden"); return; }
  if (busy > 0) { busy--; res.statusCode = 429; res.end("<html><title>Just a moment...</title></html>"); return; }
  if (ticker === "old") { res.end(JSON.stringify({ href: "/stocks/new/forecast", statusCode: 301, isSerializedRedirect: true })); return; }
  if (ticker === "loop") { res.end(JSON.stringify({ href: "/stocks/loop/forecast", isSerializedRedirect: true })); return; }
  if (ticker === "gone") { res.end(JSON.stringify({ t: 10, i: 0, p: { k: ["result", "error"], v: [{ t: 2, s: 0 }, { t: 10, i: 1, p: { k: ["isNotFound"], v: [{ t: 2, s: 2 }] } }] } })); return; }
  if (ticker === "etf") { res.end(wire({ t: 2, s: 0 })); return; } // a fund: 200, but no result
  if (ticker === "fund") { res.end(JSON.stringify({ href: "/etf/fund/forecast", statusCode: 301, isSerializedRedirect: true })); return; }
  if (ticker === "junk") { res.end("not json"); return; }
  res.end(wire(ratings));
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
Object.assign(process.env, { SRC_BASE: base, UPSTREAM_GAP_MS: "0", UPSTREAM_COOLDOWN_MS: "50" });
delete process.env.SRC_MAP; // neutral defaults: forecast path /fn/forecast, page /stocks/{t}/forecast
const { getPayload, _result } = await import("./upstream.mjs");
const opts = { flareUrl: `${base}/flare`, tries: 8, sleepMs: 1 };
try {
  assert.deepEqual(await getPayload("forecast", "NEW", opts), { models: { ratings: [], experts: [] } }, "headers sent, ok answer");
  hits.fn = [];
  assert.ok(await getPayload("forecast", "OLD", opts), "a rename is followed");
  assert.deepEqual(hits.fn, ["old", "new"], "…with the new symbol (and its referer)");

  hits.flare = 0;
  await assert.rejects(getPayload("forecast", "GONE", opts), /not covered upstream/);
  assert.equal(hits.flare, 0, "not covered is final: no retries, no FlareSolverr");
  hits.fn = [];
  await assert.rejects(getPayload("forecast", "ETF", opts), /^Error: not covered upstream \(no result\)/);
  assert.deepEqual([hits.fn, hits.flare], [["etf"], 0], "no result (an ETF) is final too: one call, no FlareSolverr");

  hits.flare = 0; hits.fn = []; busy = 1;
  assert.ok(await getPayload("forecast", "NEW", opts), "a 429 pauses, then the retry succeeds");
  assert.deepEqual([hits.fn.length, hits.flare], [2, 0], "429: no FlareSolverr call, one retry");
  hits.flare = 0; busy = 5;
  await assert.rejects(getPayload("forecast", "NEW", opts), (e) => e.rateLimited === true, "a second 429 gives up");
  assert.equal(hits.flare, 0);
  busy = 0;
  assert.ok(await getPayload("forecast", "NEW", opts), "a success resets the give-up count");

  hits.flare = 0; hits.fn = [];
  await assert.rejects(getPayload("forecast", "JUNK", opts), /unusable|no JSON/);
  assert.deepEqual([hits.fn.length, hits.flare], [3, 1], "bad body: 3 plain tries, FlareSolverr capped at 1 (caller asked 8)");

  await assert.rejects(getPayload("forecast", "LOOP", opts), /redirect loop/);
  hits.fn = [];
  await assert.rejects(getPayload("forecast", "NEW", { ...opts, deadline: Date.now() - 1 }), (e) => /deadline/.test(e.message) && e.notAttempted === true, "past the deadline: no call, not attempted");
  assert.equal(hits.fn.length, 0);
  await assert.rejects(getPayload("forecast", "JUNK", { ...opts, deadline: Date.now() + 30 }), (e) => !e.notAttempted, "a request went out: attempted, even if a retry hits the deadline");

  // result(): both redirect shapes, errors
  assert.deepEqual(_result(JSON.stringify({ t: 10, i: 0, p: { k: ["result"], v: [{ t: 10, i: 1, p: { k: ["href", "isSerializedRedirect"], v: [{ t: 1, s: "/stocks/abcq/forecast" }, { t: 2, s: 2 }] } }] } })), { moved: "abcq" });
  assert.throws(() => _result(JSON.stringify({ href: "/nowhere", isSerializedRedirect: true })), /redirect without a ticker/);
  // a fund redirected to its /etf/ page (CPER): final, not a failure
  await assert.rejects(getPayload("forecast", "FUND", opts), /^Error: not covered upstream \(ETF\)/);
  assert.throws(() => _result(wire({ t: 2, s: 0 })), /no result/);
  assert.throws(() => _result(JSON.stringify({ t: 10, i: 0, p: { k: ["error"], v: [{ t: 1, s: "boom" }] } })), /upstream error: boom/);
  // a long limit: 2 tickers still 429 after the cooldown -> every later call fails fast, no request
  busy = 100;
  for (let i = 0; i < 2; i++) await assert.rejects(getPayload("forecast", "NEW", opts), (e) => e.rateLimited);
  hits.fn = [];
  await assert.rejects(getPayload("forecast", "NEW", opts), (e) => /rest of the run/.test(e.message) && e.notAttempted === true);
  assert.equal(hits.fn.length, 0, "given up: no more upstream calls this run");
  console.log("upstream fetch: headers, rename, not covered, 429 cooldown, flare cap, loop, deadline ok");
} finally { server.close(); }
