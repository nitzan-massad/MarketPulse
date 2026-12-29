// Per-ticker upstream calls. Since 2026-12-14 upstream serves page data from framework server
// functions (GET <path>?payload=<input>) instead of static payload.json files. This module fetches
// them and maps the answer back to the OLD payload shapes ({models:{stocks|ratings|experts}}), so
// the row mappers (rowFromOutlook, forecastFields, forecastsFromPayload) did not have to change.
// ponytail: the function ids live in SRC_MAP and change when upstream redeploys; a stale id fails
// every ticker and trips the health gate (it reads "not covered": the lite run checks that against a
// known-covered ticker, see fetchRows). Read them from the site's JS bundle if that gets frequent.
import { getText } from "./src-fetch.mjs";
import { extractJson } from "./bullbear-payload.mjs";
import { SRC_BASE, src } from "./source.mjs";

// --- wire format: the framework's serializer (nodes {t, i, s, a, p:{k, v}}) ----------------------
const CONST = { 0: null, 1: undefined, 2: true, 3: false, 4: -0, 5: Infinity, 6: -Infinity, 7: NaN };
// string nodes keep the serializer's own escapes after JSON.parse (\x3C, \", \n ...): undo them in one pass
const ESC = { x3C: "<", u2028: "\u2028", u2029: "\u2029", n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v" };
const unescape = (s) => s.replace(/\\(x3C|u2028|u2029|[\s\S])/g, (_, c) => ESC[c] ?? c);
export function decode(root) {
  const refs = new Map();
  const d = (n) => {
    if (n == null || typeof n !== "object") return n;
    switch (n.t) {
      case 0: return n.s; // number
      case 1: return unescape(String(n.s)); // string
      case 2: if (!(n.s in CONST)) throw new Error(`unknown constant ${n.s}`); return CONST[n.s]; // undefined stays absent
      case 4: return refs.get(n.i); // back-reference
      case 9: { const v = []; refs.set(n.i, v); for (const x of n.a || []) v.push(d(x)); return v; }
      case 10: case 11: { const v = {}; refs.set(n.i, v); (n.p?.k || []).forEach((k, j) => { v[k] = d(n.p.v[j]); }); return v; }
      default: throw new Error(`unknown node type ${n.t}`); // a new type = a reshape: fail, never guess
    }
  };
  return d(root);
}
export function encode(input) {
  const v = Object.values(input).map((s) => ({ t: 1, s: String(s) }));
  return JSON.stringify({ t: { t: 10, i: 0, p: { k: ["data"], v: [{ t: 10, i: 1, p: { k: Object.keys(input), v }, o: 0 }] }, o: 0 }, f: 63, m: [] });
}

const CALLS = {
  forecast: (t) => ({ ticker: t, tab: src("forecastTab") }),
  analysis: (t) => ({ classId: "stock", ticker: t, tab: src("analysisTab") }),
};
const fill = (path, t) => path.replaceAll("{t}", encodeURIComponent(t));
export const fnUrl = (kind, t) => `${SRC_BASE}${src(kind)}?payload=${encodeURIComponent(encode(CALLS[kind](t)))}`;

function moved(r) {
  // a fund/ETF is redirected to its /etf/ page, which has no stock data: final, not a failure
  if (/^(https?:\/\/[^/]+)?\/etf\//.test(r.href || "")) throw new Error("not covered upstream (ETF)");
  const t = String(r.href || "").match(/\/stocks\/([^/]+)\//)?.[1];
  if (!t) throw new Error("redirect without a ticker");
  return { moved: t };
}
// Answer -> `result`, or { moved } when upstream renamed the ticker (KPTI -> KPTIQ). Throws otherwise.
function result(body) {
  const raw = extractJson(body);
  if (raw?.isSerializedRedirect || raw?.href) return moved(raw); // a rename comes back as plain JSON
  const j = decode(raw);
  if (j?.error) throw new Error(j.error.isNotFound ? "not covered upstream" : `upstream error: ${String(typeof j.error === "string" ? j.error : j.error.message ?? JSON.stringify(j.error)).slice(0, 80)}`);
  const r = j?.result;
  if (r?.isSerializedRedirect) return moved(r);
  // no page data for the ticker (a fund/ETF): final, like isNotFound
  if (r == null || typeof r !== "object") throw new Error("not covered upstream (no result)");
  return r;
}

// --- old-shape mappers ---------------------------------------------------------------------------
// ratings[] carry their expert inline now; rebuild the old ratings[] + experts[] join.
export function toForecast(r, T) {
  if (!Array.isArray(r?.ratings)) throw new Error("no ratings in response");
  const ratings = [], experts = [];
  r.ratings.forEach((x, i) => {
    const e = x?.expert || {};
    const uid = e.uid ?? `row${i}`;
    experts.push({ _id: uid, uid, name: e.name, firm: e.firm, rank: { rank: e.rankPercentile } });
    // the list holds only the requested ticker (under its new symbol after a rename), so tag rows with T
    ratings.push({ object: { ticker: T }, expert: { uid }, priceTarget: { value: x?.priceTarget },
      oldPriceTarget: x?.previousPriceTarget, date: x?.date, position: x?.position });
  });
  return { models: { ratings, experts } };
}

const CON_ID = { strongsell: 1, moderatesell: 2, sell: 2, hold: 3, neutral: 3, moderatebuy: 4, buy: 4, strongbuy: 5 };
const pct = (x) => (x == null ? x : x / 100); // the new fields are percents; the old ones were fractions
// Absent stays absent (carry), null stays null (no data): the mappers depend on that difference.
const opt = (v, f) => (v === undefined ? undefined : v === null ? null : f(v));
export function toAnalysis(r, T) {
  const p = r?.shell?.profile;
  if (!p || typeof p !== "object") throw new Error("not covered upstream (no profile)"); // e.g. an ETF: no company profile
  const row = {
    _id: T,
    company: { name: p.name, companyName: p.fullName, sector: p.sector, description: p.description },
    prices: { daily: { priceUSD: p.price, gain: pct(p.priceChangePercent) } },
    marketCap: { daily: { marketCap: p.marketCap } },
    analystRatings: opt(p.analystConsensus, (c) => ({ all: {
      enumId: CON_ID[String(c.ratingId || "").toLowerCase().replace(/[^a-z]/g, "")],
      buy: c.buy, hold: c.hold, sell: c.sell, // no upsidePercent key -> no upside key, so upFrom computes it from pt and px as before
      priceTarget: { value: c.priceTarget, ...(c.upsidePercent !== undefined ? { upside: pct(c.upsidePercent) } : {}) },
    } })),
    report: opt(r.page?.headline, (h) => ({ score: h.score, ratingId: h.ratingId, rating: { priceTarget: { value: h.priceTarget } } })),
  };
  const sk = src("profileScore");
  if (p[sk] !== undefined) row[src("stockScore")] = p[sk] === null ? null : { value: p[sk] }; // undefined = absent
  // Upside / Risks: page.positives / negatives -> the old stocks_extra keyPoints. Both lists missing =
  // reshape: no entry, so parseBullBearPayload throws (a failure, never "no thesis").
  const { positives: up, negatives: down } = r.page || {};
  const kp = (list, sentiment) => (Array.isArray(list) ? list : []).map((x) => ({ sentiment, title: x?.title, description: x?.description }));
  const extra = up === undefined && down === undefined ? [] : [{ _id: T, aiAnalysis: { keyPoints: [...kp(up, "bullish"), ...kp(down, "bearish")] } }];
  return { models: { stocks: [row], stocks_extra: extra } };
}

const SHAPE = { forecast: toForecast, analysis: toAnalysis };
export const NOT_COVERED = /^not covered upstream/;

// Upstream rate-limits these calls (HTTP 429 + a challenge page, for minutes), and FlareSolverr is no
// way round it: it cannot send the headers, so it gets "Forbidden" except on edge-cache hits.
// ponytail: one global gap between attempt starts (retries included), shared by every parallel worker
// in this process (2 req/s tripped it after ~50 calls; ~1 per 2.5s over 305 tickers never did). Separate
// processes do not share it: track-requests.yml gives each of its two side-by-side scrapers
// UPSTREAM_GAP_MS=5000; site.yml runs them one after the other at the default.
// A shared token bucket (lock file) if more processes ever run at once.
const GAP_MS = Number(process.env.UPSTREAM_GAP_MS ?? 2500);
const COOLDOWN_MS = Number(process.env.UPSTREAM_COOLDOWN_MS ?? 60_000); // after a 429, everyone waits
let nextAt = 0;
const pace = (deadline = Infinity) => async () => {
  const wait = nextAt - Date.now();
  if (Date.now() + Math.max(0, wait) >= deadline) throw Object.assign(new Error("step deadline passed"), { notAttempted: true });
  nextAt = Math.max(nextAt, Date.now()) + GAP_MS;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
};
let limited = false, stillLimited = 0; // tickers in a row still 429 after the cooldown
const GIVE_UP_AFTER = 2; // then the limit is long: fail every later call fast, rows carry (minutes, not hours)

/** Old-shape payload for `kind` ("forecast" | "analysis") of ticker T. getText options pass through
 *  (flareUrl, tries, breaker, deadline...). Follows one ticker rename. Throws on anything unusable. */
//  FlareSolverr gets ONE try at most (it can only win on an edge-cache hit) and none on a 429 (it would
//  only extend the limit); a 429 pauses every call in this process for COOLDOWN_MS, then retries once.
export async function getPayload(kind, T, opts = {}) {
  // notAttempted: no request was made, so callers must not stamp the ticker as tried (it keeps its queue place)
  if (stillLimited >= GIVE_UP_AFTER) throw Object.assign(new Error("upstream rate limit: skipped for the rest of the run"), { rateLimited: true, notAttempted: true });
  let t = String(T).toLowerCase(), cooled = false, sent = 0;
  const before = async () => { await pace(opts.deadline)(); sent++; };
  for (let hop = 0; hop < 2; ) {
    // "not covered" is a final answer (accepted here, thrown below), not a retry
    const ok = (b) => { try { const r = result(b); return !!r.moved || !!SHAPE[kind](r, T); } catch (e) { return NOT_COVERED.test(e.message); } };
    const headers = { "x-tsr-serverFn": "true", referer: SRC_BASE + fill(src(`${kind}Page`), t), accept: "application/json" };
    let body;
    try {
      body = await getText(fnUrl(kind, t), { plainTries: 3, sleepMs: 3000, ...opts, tries: Math.min(opts.tries ?? 1, 1),
        ok, headers, before, flareOn429: false });
    } catch (e) {
      e.notAttempted = !sent; // true only if no request went out (deadline, breaker): callers then don't stamp
      if (e.rateLimited && cooled && ++stillLimited === GIVE_UP_AFTER) console.log("  upstream rate limit persists: skipping upstream calls for the rest of the run");
      if (!e.rateLimited || cooled) throw e;
      cooled = true;
      nextAt = Math.max(nextAt, Date.now() + COOLDOWN_MS);
      if (!limited) { limited = true; console.log(`  upstream rate limit (429): pausing calls ${COOLDOWN_MS / 1000}s`); }
      continue;
    }
    stillLimited = 0;
    const r = result(body);
    if (!r.moved) return SHAPE[kind](r, T);
    t = r.moved; hop++;
  }
  throw new Error("redirect loop");
}
export { result as _result };
