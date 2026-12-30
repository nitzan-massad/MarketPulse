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

async function cnbcQuotes(syms, fetchImpl) {
  const out = new Map();
  for (let i = 0; i < syms.length; i += CHUNK) {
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

async function finnhubQuote(sym, key, fetchImpl, sleep) {
  const get = async (path) => {
    await sleep(FINNHUB_GAP_MS);
    const r = await fetchImpl(`https://finnhub.io/api/v1/${path}?symbol=${encodeURIComponent(sym)}&token=${key}`, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`); // never the URL: it holds the key
    return r.json();
  };
  const q = await get("quote");
  if (!(q?.c > 0) || !fresh(q.t * 1000)) return null; // unknown symbol: all zeros
  const p = await get("stock/profile2").catch(() => null);
  return { px: q.c, pct: q.dp ?? null, mc: p?.marketCapitalization > 0 ? p.marketCapitalization : null, name: p?.name }; // marketCapitalization is $ millions, like `mc`
}

/**
 * Refresh px/chg/mc on every row (in place) and recompute `up`. A row neither source prices keeps
 * its last-known px/chg/mc; its `up` still follows a new target.
 * @returns {Promise<{cnbc:number, finnhub:number, carried:string[]}>}
 */
export async function applyPrices(rows, { finnhubKey = process.env.FINNHUB_KEY, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const quotes = await cnbcQuotes([...new Set(rows.map((r) => normSym(r.t)).filter(Boolean))], fetchImpl);
  const carried = [];
  let cnbc = 0, finnhub = 0, asked = 0;
  for (const row of rows) {
    let q = quotes.get(normSym(row.t));
    if (q) cnbc++;
    else if (finnhubKey && asked < FINNHUB_MAX) {
      asked++;
      try { q = await finnhubQuote(row.t, finnhubKey, fetchImpl, sleep); } catch (e) { console.log(`  prices: ${row.t} Finnhub failed (${e.message})`); }
      if (q) finnhub++;
    }
    if (q) applyQuote(row, q); else carried.push(row.t);
    row.up = upside(row.pt, row.px);
  }
  console.log(`prices: ${cnbc} CNBC, ${finnhub} Finnhub, ${carried.length} carried${carried.length ? ` (${carried.slice(0, 20).join(",")}${carried.length > 20 ? ",…" : ""})` : ""}`);
  return { cnbc, finnhub, carried };
}

/** Health line when too many rows kept an old price (same 30% rule as the backfill), else null. */
export const pricesHealth = ({ carried }, total) => (carried.length > total * 0.3 ? `prices carried ${carried.length}/${total}` : null);
