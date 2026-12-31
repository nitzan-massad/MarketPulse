// Price snapshot for stocks.json: px, chg, mc from CNBC (the parser the Worker uses), Finnhub for
// the few it lacks, and `up` computed here from pt and px. The provider's own price fields are not
// read any more (ci/keep.mjs leaves these four undefined, so mergeRow carries the last-known value).
// Used by refresh-data-ci.mjs, scripts/refresh-data.mjs and track-requests.mjs.
import { BROWSER_UA, CHUNK, CNBC_QUOTE, normSym, parseQuote, rowsBySymbol } from "../worker/cnbc.js";
import { rndPx } from "./keep.mjs";
import { displayName } from "./profiles.mjs";

// ponytail: Finnhub is for the handful CNBC lacks (3 of 602 on 2026-12-30), not for a CNBC outage —
// past the cap rows carry. Raise it if CNBC's coverage drops (2 calls each, 60/min, key shared with the app).
export const FINNHUB_MAX = 20;
const FINNHUB_GAP_MS = 1100;
// A reverse split reaches CNBC's `last` before its prior close (ONCY read +3961%): not a day change.
const MAX_CHG = 500;
// A symbol that stopped trading keeps its last quote for weeks, unadjusted for a later split (ACCH read
// $0.081 for a $1.96 stock). Older than this is no quote; 5 days clears the longest market closure.
const MAX_AGE_MS = 5 * 864e5;
// CNBC's cap is wrong for some small and foreign names (share count off by a split or an ADR ratio), so one
// that jumps past this factor is checked with Finnhub. Finnhub errs too (PPBT's shekels labelled USD), so its
// cap counts only within CAP_AGREE of either one. Without it the saved cap follows the
// price (not across a split: there the day change does not match the move), or CNBC's is taken when it moved as much.
const MC_JUMP = 1.5, CAP_AGREE = 2;
const MAX_STUCK = 10; // caps neither source settles: 3 of 600 on 2026-12-31
// An AI target 10x away from the price is on another share basis (a split), not a forecast.
const AIPT_RATIO = 10;
// The whole refresh is written after this, inside the step's limit (site.yml): stop asking in time.
const BUDGET_MS = 150_000;
const off = (a, b, by) => a > 0 && b > 0 && (a / b > by || b / a > by);
const fresh = (ms) => !(Date.now() - ms > MAX_AGE_MS); // unknown date (NaN) passes

/** Upside % of target `pt` over price `px`; null when either is missing. */
export const upside = (pt, px) => (pt != null && px > 0 ? +(((pt - px) / px) * 100).toFixed(1) : null);

/** Write one quote ({px, pct, mc, name}) onto a row. A missing mc keeps the row's own; the name only
 *  fills a blank one (a new ticker), a saved name never changes. */
export function applyQuote(row, q) {
  row.px = rndPx(q.px);
  row.chg = q.pct == null || Math.abs(q.pct) > MAX_CHG ? null : +q.pct.toFixed(2);
  if (q.mc != null) row.mc = Math.round(q.mc);
  row.n ??= displayName(q.name);
}

// parseQuote drops delayed quotes (the live UI must not show them); a 3-hourly snapshot can use them.
const snapshotQuote = (raw) => parseQuote(raw && { ...raw, realTime: "true" });

async function cnbcQuotes(syms, fetchImpl, end) {
  const out = new Map();
  for (let i = 0; i < syms.length && Date.now() < end; i += CHUNK) {
    const url = CNBC_QUOTE + syms.slice(i, i + CHUNK).map(encodeURIComponent).join("|");
    for (let tries = 2; tries--; ) {
      try {
        const r = await fetchImpl(url, { headers: { "user-agent": BROWSER_UA, accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        for (const [s, raw] of Object.entries(rowsBySymbol(await r.json()))) { const q = snapshotQuote(raw); if (q && fresh(Date.parse(q.day))) out.set(s, q); }
        break;
      } catch (e) { console.log(`  prices: CNBC chunk ${i / CHUNK + 1} failed (${e.message})${tries ? ", retrying" : ""}`); }
    }
  }
  return out;
}

async function finnhub(path, sym, key, fetchImpl, sleep) {
  await sleep(FINNHUB_GAP_MS);
  const r = await fetchImpl(`https://finnhub.io/api/v1/${path}?symbol=${encodeURIComponent(sym)}&token=${key}`, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`); // never the URL: it holds the key
  return r.json();
}
/** Finnhub's market cap in $ millions, like `mc`. It comes in the company's own currency. */
const usdCap = (p) => (p?.currency === "USD" && p.marketCapitalization > 0 ? p.marketCapitalization : null);
async function finnhubQuote(...a) {
  const q = await finnhub("quote", ...a);
  if (!(q?.c > 0) || !fresh(q.t * 1000)) return null; // unknown symbol: all zeros
  const p = await finnhub("stock/profile2", ...a).catch(() => null);
  return { px: q.c, pct: q.dp ?? null, mc: usdCap(p), name: p?.name };
}

/**
 * Refresh px/chg/mc on every row (in place) and recompute `up`. A row neither source prices keeps
 * its last-known px/chg/mc; its `up` still follows a new target.
 * @returns {Promise<{cnbc:number, finnhub:number, carried:string[]}>}
 */
export async function applyPrices(rows, { finnhubKey = process.env.FINNHUB_KEY, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), budgetMs = BUDGET_MS } = {}) {
  const end = Date.now() + budgetMs;
  const quotes = await cnbcQuotes([...new Set(rows.map((r) => normSym(r.t)).filter(Boolean))], fetchImpl, end);
  const carried = [], caps = [], stuck = [];
  let cnbc = 0, fromFinnhub = 0, asked = 0, noPct = 0, noCap = 0;
  for (const row of rows) {
    let q = quotes.get(normSym(row.t));
    if (q) { cnbc++; if (q.pct == null) noPct++; if (q.mc == null) noCap++; }
    else if (finnhubKey && asked < FINNHUB_MAX && Date.now() < end) {
      asked++;
      try { q = await finnhubQuote(row.t, finnhubKey, fetchImpl, sleep); } catch (e) { console.log(`  prices: ${row.t} Finnhub failed (${e.message})`); }
      if (q) fromFinnhub++;
    }
    const { mc, px } = row;
    if (q) applyQuote(row, q); else carried.push(row.t);
    if (off(row.mc, mc, MC_JUMP)) {
      const move = row.px / px;
      caps.push([row, mc, row.mc, px > 0 && row.chg != null && !off(move, 1 + row.chg / 100, MC_JUMP) ? move : 1]);
    }
    if (off(row.aipt, row.px, AIPT_RATIO)) row.aipt = null;
    row.up = upside(row.pt, row.px);
  }
  for (const [row, saved, cnbcCap, move] of caps) {
    let cap = null;
    if (finnhubKey && Date.now() < end) try { cap = usdCap(await finnhub("stock/profile2", row.t, finnhubKey, fetchImpl, sleep)); } catch (e) { console.log(`  prices: ${row.t} Finnhub cap failed (${e.message})`); }
    const agrees = cap != null && !(off(cap, saved, CAP_AGREE) && off(cap, cnbcCap, CAP_AGREE));
    row.mc = agrees ? Math.round(cap) : off(cnbcCap, saved * move, MC_JUMP) ? +(saved * move).toFixed(3) : cnbcCap; // decimals: a $16M cap rounded each run would never move
    if (!agrees && row.mc !== cnbcCap) stuck.push(row.t);
    console.log(`  prices: ${row.t} market cap ${saved} -> CNBC ${cnbcCap}, Finnhub ${cap == null ? "none" : Math.round(cap)}: kept ${row.mc}`);
  }
  console.log(`prices: ${cnbc} CNBC, ${fromFinnhub} Finnhub, ${carried.length} carried${carried.length ? ` (${carried.slice(0, 20).join(",")}${carried.length > 20 ? ",…" : ""})` : ""}`);
  return { cnbc, finnhub: fromFinnhub, carried, noPct, noCap, stuck };
}

/** Health line when too many rows kept an old price (same 30% rule as the backfill), or CNBC stopped sending
 *  the day change or the market cap (a renamed key: nothing else would notice), else null. */
export function pricesHealth({ carried, cnbc = 0, noPct = 0, noCap = 0, stuck = [] }, total) {
  if (carried.length > total * 0.3) return `prices carried ${carried.length}/${total}`;
  if (noPct > cnbc * 0.3) return `CNBC sent no day change for ${noPct}/${cnbc}`;
  if (stuck.length > MAX_STUCK) return `no source agrees on the market cap of ${stuck.length} stocks: ${stuck.slice(0, 20).join(",")}`;
  return noCap > cnbc * 0.3 ? `CNBC sent no market cap for ${noCap}/${cnbc}` : null;
}
