import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import TapSwitch from "./TapSwitch";
import { createPortal } from "react-dom";
import { easternNow, type EasternNow, fmtMin, marketOpen, nearestIndex, sessionSlice, trimToClose } from "../chartSession";
import { fetchForecasts, peekForecasts, type Forecast } from "../forecasts";
import { trackedPayload, useTrackedRev } from "../stocks";
import sectorPe from "../data/sectors.json";
import tldrsUrl from "../data/company-tldrs.json?url";
import { consClass, consLabel, DATE_LOCALE, fmtMc, pxDp, secLabel, TIPS } from "../lib";
import Info from "./Info";
import { reviewKey, unmark } from "../reviewAlerts";
import type { Stock } from "../types";
import { tickerTarget, type TickerView } from "../share";
import { useShare } from "../useShare";
import { useTrackRequest, type Mark, type MarkEntry } from "../watchlist";
import { noAnalystCoverage } from "../trackState";
import type { User } from "firebase/auth";
import ShareBurst from "./ShareBurst";
import CloseButton from "./CloseButton";
import ShareButton, { ShareFail } from "./ShareButton";
import ThumbMark from "./ThumbMark";
import { aiTone, Chip, ConsPill } from "./StockTable";
import PeHistory from "./PeHistory";
import { parseEps, type EpsPoint } from "../peHistory";
import { earningsParts, fromEntry, todayYmd, type Earnings } from "../earnings";
import { EARLY_CLOSE, etClock, extNow, mergeModal, sessionOf, needsFhQuote, normSym, quoteStale, type CnbcQuote, type Session } from "../quotes";
import { readBars, sessionBase, withLive, type BarKind } from "../chartBars";
import { WORKER_URL } from "../workerUrl";
import { freshQuote } from "../quoteStore";
import { countBackup } from "../backupCount";

// Keys come from build-time env (same pattern App uses for Finnhub). Never hardcoded.
const FINNHUB_KEY = import.meta.env.VITE_FINNHUB_KEY ?? "";
const TWELVEDATA_KEY = import.meta.env.VITE_TWELVEDATA_KEY ?? "";
// FMP powers the live company description ONLY for tickers missing from the
// snapshot DB (hybrid: DB desc wins). Optional — absent key just skips it.
const FMP_KEY = import.meta.env.VITE_FMP_KEY ?? "";


// Apple Stocks universal link — opens the Stocks app on iOS/macOS, web elsewhere.
// Where "open elsewhere" goes. Each click asks first: leaving the app should never be a surprise.
const EXTERNAL: { name: string; hint: string; url: (t: string) => string }[] = [
  { name: "Apple Stocks", hint: "Open in Apple's Stocks app", url: (t) => `https://stocks.apple.com/symbol/${encodeURIComponent(t)}` },
  { name: "Google Finance", hint: "Open in Google Finance", url: (t) => `https://www.google.com/finance?q=${encodeURIComponent(t)}` },
  { name: "Yahoo Finance", hint: "News, financials and statistics", url: (t) => `https://finance.yahoo.com/quote/${encodeURIComponent(t)}` },
];

// 9:30 AM New York, in the viewer's own clock ("4:30 PM").
function openLocal(): string {
  const now = new Date();
  const et = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const o = new Date(et);
  o.setHours(9, 30, 0, 0);
  return new Date(o.getTime() + (now.getTime() - et.getTime())).toLocaleTimeString(DATE_LOCALE, { hour: "numeric", minute: "2-digit" });
}

// One-line "what it does" per ticker, written by ci/company-tldr.mjs: { T: [hash, line|null] }.
// ?url + fetch, not a JSON import: a new line then doesn't make every user re-download this chunk.
// ponytail: fetched once when this chunk loads, no retry: a miss just shows the 2-line preview.
let TLDR: Record<string, [string, string | null]> = {};
const tldrsIn = fetch(tldrsUrl)
  .then((r) => (r.ok ? r.json() : {}))
  .catch(() => ({}))
  .then((j) => void (TLDR = j));

// The stock window's sections, in page order, for the sticky menu.
const SECTIONS = [
  { id: "chart", l: "Chart" },
  { id: "scores", l: "Scores" },
  { id: "analysts", l: "Analysts" },
  { id: "fund", l: "Fundamentals" },
  { id: "about", l: "About" },
  { id: "bb", l: "Upside and risks" },
] as const;

// "Revenue grew 24% to $1.2B." -> number-ish runs in bold
// ponytail: no regex lookbehind, Safari < 16.4 cannot parse it and the chunk would fail to load
function boldNums(text: string) {
  return text.split(/(^|[^\w-])([$€£]?\d[\d,.]*\s?(?:%|[BMK]\b|billion|million)?)/g).map((x, i) => (i % 3 === 2 ? <b key={i}>{x}</b> : x));
}
const firstSentence = (t: string) => t.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? t;

type RangeId = "1D" | "1W" | "1M" | "3M" | "6M" | "YTD" | "1Y" | "2Y" | "5Y" | "ALL";

const RANGES: RangeId[] = ["1D", "1W", "1M", "3M", "6M", "YTD", "1Y", "2Y", "5Y", "ALL"];
const DEFAULT_RANGE: RangeId = "1D";

// range -> bar kind + how long a fetched series is reused (the window itself lives in the
// Worker, worker/bars.js); `td` = the Twelve Data fallback's interval + outputsize.
const MIN = 60_000;
const RANGE_CFG: Record<RangeId, { kind: BarKind; ttl: number; td: { interval: string; outputsize: number } }> = {
  "1D": { kind: "intraday", ttl: MIN, td: { interval: "5min", outputsize: 78 } },
  "1W": { kind: "intraday", ttl: 5 * MIN, td: { interval: "30min", outputsize: 66 } },
  "1M": { kind: "day", ttl: 60 * MIN, td: { interval: "1day", outputsize: 22 } },
  "3M": { kind: "day", ttl: 60 * MIN, td: { interval: "1day", outputsize: 66 } },
  "6M": { kind: "day", ttl: 60 * MIN, td: { interval: "1day", outputsize: 130 } },
  YTD: { kind: "day", ttl: 60 * MIN, td: { interval: "1day", outputsize: 200 } },
  "1Y": { kind: "day", ttl: 60 * MIN, td: { interval: "1day", outputsize: 252 } },
  "2Y": { kind: "day", ttl: 60 * MIN, td: { interval: "1day", outputsize: 520 } },
  "5Y": { kind: "week", ttl: 60 * MIN, td: { interval: "1week", outputsize: 260 } },
  ALL: { kind: "month", ttl: 360 * MIN, td: { interval: "1month", outputsize: 600 } },
};

interface Quote {
  c: number | null; // current
  dp: number | null; // day %
  o: number | null; // open
  h: number | null; // high
  l: number | null; // low
  pc: number | null; // prev close
  v?: number | null; // the session's volume (CNBC only)
}

interface Metric {
  hi52: number | null;
  lo52: number | null;
  pe: number | null;
  fwdPe: number | null; // consensus forward P/E; absent for loss-makers (~47% of the universe)
  epsTtm: number | null; // trailing EPS — for the live price/EPS P/E (Apple Stocks style)
  beta: number | null;
  avgVol3M: number | null;
  avgVol10D: number | null;
  epsQ: EpsPoint[]; // quarterly EPS history (Finnhub series) — drives the P/E history overlay
  peQ: EpsPoint[]; // quarterly peTTM (Finnhub series) — the foreign-filer / bank anchor for it
}

// live company profile (name / industry / market cap) — replaces the snapshot
// DB fields so these are current for any ticker, ranked or not
interface Profile {
  name: string | null;
  sector: string | null;
  mktCap: number | null; // $ millions (same unit as the DB `mc`)
}

interface Series {
  closes: number[];
  stamps: string[]; // bar datetimes, parallel to closes (oldest-first)
}

// module-level caches so reopening / re-selecting ranges never refetches
// Which tickers CI has a P/E history file for (public/pe/_asOf.json, ci/scrape-pe.mjs).
// Fetched once per page load and shared; a failed fetch just means "rely on live EPS".
type PeIndex = Record<string, { ok: boolean; err?: boolean; wait?: boolean }>;
let peIndexP: Promise<PeIndex> | null = null;
const loadPeIndex = (): Promise<PeIndex> =>
  (peIndexP ??= fetch(`${import.meta.env.BASE_URL}pe/_asOf.json`)
    .then((r): Promise<PeIndex> | PeIndex => (r.ok ? r.json() : {}))
    .catch((): PeIndex => ({})));

// Next earnings dates for every listed company (public/earnings.json, ci/scrape-earnings.mjs).
// Fetched once per page load; a failed fetch resolves null and only hides the earnings line
// (never the "not announced" placeholder — that would claim something we don't know).
type EarningsIndex = Record<string, unknown>;
let earningsP: Promise<EarningsIndex | null> | null = null;
const loadEarnings = (): Promise<EarningsIndex | null> =>
  (earningsP ??= fetch(`${import.meta.env.BASE_URL}earnings.json`)
    .then((r): Promise<{ e?: EarningsIndex }> | null => (r.ok ? r.json() : null))
    .then((j) => (j?.e && typeof j.e === "object" ? j.e : null))
    .catch(() => null));

const GHOST_LABEL: Record<Session, string> = {
  regular: "Market open",
  pre: "No pre-market trades",
  post: "No after-hours trades",
  closed: "Market closed",
};

const NO_EPS: EpsPoint[] = []; // stable empty list, so PeHistory's effect doesn't refire every render
// live: CNBC's fresh quote day + price — today's point on the daily/weekly/monthly charts and
// the 1D baseline's session. null when CNBC is missing or stale (Finnhub-priced).
type QuoteMetric = { quote: Quote; metric: Metric; profile: Profile; ext: CnbcQuote["ext"]; live: { day: string; px: number } | null };
// The live half (CNBC quote, and Finnhub's /quote when needed) expires after a minute so a
// reopened modal shows a current price; Finnhub's metric + profile2 barely move and share the
// one key's 60/min with every visitor, so they are kept for the page's life.
const QUOTE_TTL_MS = 60_000;
const liveQuoteCache = new Map<string, { cq: CnbcQuote | null; fqRaw: Record<string, unknown> | null; at: number }>();
const fundamentalsCache = new Map<string, { mRes: Record<string, unknown> | null; pRes: Record<string, unknown> | null }>();
const seriesCache = new Map<string, { s: Series; at: number }>();
const PE_TTL_MS = 6 * 60 * MIN;
const warmed = new Set<string>(); // stocks whose other ranges were prefetched this page
let warmGen = 0; // bumped by each new warm-up: an older one (a stock paged away from) stops

// Upside / Risks — a static per-ticker snapshot. Lazy-fetched from public/bullbear/,
// so it survives CI data refreshes. Absent file -> panel shows "not available".
interface BBPoint {
  t: string; // point title
  b: string; // point body
}
interface BullBear {
  bull: BBPoint[];
  bear: BBPoint[];
  asOf?: string; // YYYY-MM-DD the pipeline last refreshed this ticker
}
const bbCache = new Map<string, BullBear | null>();
async function fetchBullBear(ticker: string): Promise<BullBear | null> {
  // tracked-only ticker (not bundled yet): its payload came with RTDB trackedRows. Checked ahead of
  // the cache — a ticker opened before CI published it cached a 404's null.
  const tracked = (await trackedPayload(ticker, "bullbear")) as Partial<BullBear> | null | undefined;
  if (tracked === undefined && bbCache.has(ticker)) return bbCache.get(ticker)!;
  let val: BullBear | null = null;
  try {
    let j = tracked;
    if (j === undefined) {
      const r = await fetch(`${import.meta.env.BASE_URL}bullbear/${encodeURIComponent(ticker)}.json`);
      j = r.ok ? await r.json() : null;
    }
    if (j && ((j.bull && j.bull.length) || (j.bear && j.bear.length)))
      val = { bull: j.bull || [], bear: j.bear || [], asOf: j.asOf };
  } catch {
    /* missing / offline -> not available */
  }
  if (tracked === undefined) bbCache.set(ticker, val);
  return val;
}

// Forecast type + fetchForecasts now live in ../forecasts (shared with the review detector).

// Company description for off-universe tickers (those with no snapshot DB desc).
// Source order: (1) baked public/desc.json — curated for the
// bull/bear set, no key needed; (2) FMP live, if a key is configured.
const descCache = new Map<string, string | null>();
let descMap: Record<string, string> | null = null;
async function loadDescMap(): Promise<Record<string, string>> {
  if (descMap) return descMap;
  try {
    const r = await fetch(`${import.meta.env.BASE_URL}desc.json`);
    descMap = r.ok ? await r.json() : {};
  } catch {
    descMap = {};
  }
  return descMap!;
}
async function fetchDescription(ticker: string): Promise<string | null> {
  if (descCache.has(ticker)) return descCache.get(ticker)!;
  const map = await loadDescMap();
  let val: string | null = map[ticker] || null;
  if (!val && FMP_KEY) {
    try {
      const r = await fetch(
        `https://financialmodelingprep.com/api/v3/profile/${encodeURIComponent(ticker)}?apikey=${FMP_KEY}`,
      );
      if (r.ok) {
        const j = await r.json();
        const d = Array.isArray(j) && j[0] && typeof j[0].description === "string" ? j[0].description.trim() : "";
        if (d) val = d;
      }
    } catch {
      /* offline / blocked -> no description */
    }
  }
  descCache.set(ticker, val);
  return val;
}

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? parseFloat(v) : (v as number);
  return typeof n === "number" && isFinite(n) ? n : null;
};

// dp defaults to the shared price rule (cents, or 4dp under a cent) — a flat 2dp here
// printed a real sub-penny quote as "$0.00" in the modal long after the table stopped.
// An explicit dp still wins, for the axis ticks that size their own precision.
// Thousands are grouped ($1,281.91) on the integer part only.
const usd = (v: number | null | undefined, dp?: number): string =>
  v == null ? "—" : "$" + (dp == null ? pxDp(v) : v.toFixed(dp)).replace(/\d+/, (i) => i.replace(/\B(?=(\d{3})+$)/g, ","));

const pct = (v: number | null | undefined): string =>
  v == null ? "—" : (v > 0 ? "+" : "") + v.toFixed(2) + "%";

// compact volume: 169.9M / 4.7B
function fmtVol(v: number | null | undefined): string {
  if (v == null) return "—";
  if (v >= 1e9) return (v / 1e9).toFixed(1) + "B";
  if (v >= 1e6) return (v / 1e6).toFixed(1) + "M";
  if (v >= 1e3) return (v / 1e3).toFixed(1) + "K";
  return String(Math.round(v));
}

// CNBC (via the Worker) for the quote and most fundamentals; Finnhub per missing field.
// Finnhub's metric + profile2 still run: CNBC has no P/E history, sector or 3-month volume.
// Outside the session CNBC zeroes open/high/low: they come from the closed session's daily bar
// (Worker /bars?range=OHLC). Finnhub's /quote only runs when CNBC has no fresh quote or no bar.
// null = CNBC answered and has no quote; undefined = the request failed (the backup counter tells them apart).
async function fetchCnbc(ticker: string): Promise<CnbcQuote | null | undefined> {
  const held = freshQuote(ticker); // the table's poll / a search prefetch already has it
  if (held) return held;
  const k = normSym(ticker);
  if (!k) return null;
  try {
    const r = await fetch(`${WORKER_URL}/quotes?symbols=${encodeURIComponent(k)}`, {
      signal: AbortSignal.timeout(10_000), // a hung CNBC must not hold back Finnhub's half
    });
    if (!r.ok) return undefined;
    const j = await r.json();
    return j?.quotes?.[k] ?? null;
  } catch {
    return undefined;
  }
}
// What the modal can show the instant it opens, from a CNBC quote the page already holds: price,
// day move, prior close, volume, 52-week range, P/E, EPS, beta, market cap (and in the session
// open/high/low). The rest (sector, 3-month volume, EPS history, off-hours O/H/L) and the chart
// still load as before and fill in over it. A stale held quote seeds nothing: its headline would
// be empty, and the skeletons are what keep the snapshot price from flashing first.
function instantQuoteMetric(ticker: string): QuoteMetric | null {
  const cq = freshQuote(ticker);
  if (!cq || quoteStale(cq, etClock())) return null;
  const m = mergeModal(cq, null, null, null);
  return {
    quote: m.quote,
    metric: { ...m.metric, epsQ: NO_EPS, peQ: NO_EPS },
    profile: m.profile,
    ext: cq.ext ?? null,
    live: cq.day ? { day: cq.day, px: cq.px } : null,
  };
}

// The closed session's open/high/low from the Worker (CNBC's daily bar), or null.
async function sessionOhlc(ticker: string, day: string): Promise<{ o: number; h: number; l: number } | null> {
  const k = normSym(ticker);
  if (!k) return null;
  try {
    const r = await fetch(`${WORKER_URL}/bars?symbol=${encodeURIComponent(k)}&range=OHLC&day=${day}`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return null;
    const j = await r.json();
    return j?.o > 0 && j?.h > 0 && j?.l > 0 ? { o: j.o, h: j.h, l: j.l } : null;
  } catch {
    return null;
  }
}

const finnhub = (path: string): Promise<Record<string, unknown> | null> =>
  FINNHUB_KEY
    ? fetch(`https://finnhub.io/api/v1/${path}&token=${FINNHUB_KEY}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
    : Promise.resolve(null);

async function fetchQuoteMetric(ticker: string): Promise<QuoteMetric> {
  const enc = encodeURIComponent(ticker);
  const liveHit = liveQuoteCache.get(ticker);
  const live = liveHit && Date.now() - liveHit.at < QUOTE_TTL_MS ? liveHit : null;
  const fund = fundamentalsCache.get(ticker);
  // The quote half runs beside Finnhub's metric + profile, not after them.
  const quoteHalf = async (): Promise<{ cq: CnbcQuote | null; qRes: Record<string, unknown> | null }> => {
    // a newer quote the page holds beats the 60 s cache's copy (no price jumping backwards)
    if (live) return { cq: freshQuote(ticker) ?? live.cq, qRes: live.fqRaw };
    const answer = await fetchCnbc(ticker);
    const cq = answer ?? null;
    // A frozen previous-day CNBC quote mid-session gives the live half to Finnhub, as the table does.
    const fresh = quoteStale(cq, etClock()) ? null : cq;
    if (!needsFhQuote(fresh)) return { cq, qRes: null };
    // Off-hours CNBC zeroes open/high/low, but the session that just closed has a daily bar with
    // them (Worker /bars?range=OHLC, cached half a day): no Finnhub call. Finnhub's /quote only
    // when CNBC has no fresh quote, or no bar for that session yet.
    if (fresh?.day) {
      const ohlc = await sessionOhlc(ticker, fresh.day);
      if (ohlc) return { cq, qRes: ohlc };
    }
    const qRes = await finnhub(`quote?symbol=${enc}`);
    // not when CNBC's quote is good and Finnhub only tops it up, nor on a holiday (both are old)
    if (!fresh && Number(qRes?.c) > 0 && (!answer || etClock(new Date(Number(qRes?.t) * 1000 || 0)).ymd === etClock().ymd)) {
      if (answer === undefined) countBackup("outage", "modal");
      else countBackup("missing", "modal", ticker);
    }
    return { cq, qRes };
  };
  const [{ cq, qRes }, mRes, pRes] = await Promise.all([
    quoteHalf(),
    fund?.mRes ?? finnhub(`stock/metric?symbol=${enc}&metric=all`),
    fund?.pRes ?? finnhub(`stock/profile2?symbol=${enc}`),
  ]);
  const stale = quoteStale(cq, etClock());
  if (!cq && !mRes && !pRes && !qRes) throw new Error("no quote source answered"); // keep snapshot, retry next open
  if (!live && (cq || qRes)) liveQuoteCache.set(ticker, { cq, fqRaw: qRes, at: Date.now() }); // a miss is retried next open
  // Only the halves that answered: a failed one (say a 429) is asked again next open.
  if (mRes || pRes) fundamentalsCache.set(ticker, { mRes, pRes });

  const m = ((mRes?.metric as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
  const series = mRes?.series as { quarterly?: { eps?: unknown; peTTM?: unknown } } | undefined;
  const fq = qRes
    ? { c: num(qRes.c), dp: num(qRes.dp), o: num(qRes.o), h: num(qRes.h), l: num(qRes.l), pc: num(qRes.pc) }
    : null;
  // Finnhub answers an unknown symbol with all-zero quote fields: 0 is "no price", not $0.
  if (fq) for (const k of ["c", "o", "h", "l", "pc"] as const) if (fq[k] === 0) fq[k] = null;
  const fm = mRes
    ? {
        hi52: num(m["52WeekHigh"]),
        lo52: num(m["52WeekLow"]),
        pe: num(m.peTTM) ?? num(m.peBasicExclExtraTTM),
        // Finnhub omits the key entirely (not null) when there's no forward estimate
        fwdPe: num(m.forwardPE),
        epsTtm: num(m.epsTTM) ?? num(m.epsBasicExclExtraTTM),
        beta: num(m.beta),
        avgVol3M: num(m["3MonthAverageTradingVolume"]),
        avgVol10D: num(m["10DayAverageTradingVolume"]),
      }
    : null;
  const fp = pRes
    ? {
        name: typeof pRes.name === "string" && pRes.name ? pRes.name : null,
        sector: typeof pRes.finnhubIndustry === "string" && pRes.finnhubIndustry ? pRes.finnhubIndustry : null,
        mktCap: num(pRes.marketCapitalization),
      }
    : null;
  const merged = mergeModal(cq, fq, fm, fp, stale);
  const result: QuoteMetric = {
    quote: merged.quote,
    metric: { ...merged.metric, epsQ: parseEps(series?.quarterly?.eps), peQ: parseEps(series?.quarterly?.peTTM) },
    profile: merged.profile,
    ext: cq?.ext ?? null,
    live: !stale && cq?.day ? { day: cq.day, px: cq.px } : null,
  };
  return result;
}

// Chart bars from the Worker's /bars (CNBC, no key, cached server-side); Twelve Data only as the
// fallback when /bars fails (404/502/timeout). A 400 is our bug, so no fallback. "PE" = the
// P/E overlay's 5 years of weekly closes, split-adjusted only (worker/bars.js splitOnlyCloses).
// ponytail: the Twelve Data fallback stays while CNBC bars is new; delete fetchSeriesTD and
// VITE_TWELVEDATA_KEY after a few weeks without fallback hits.
// `warm`: a background prefetch — /bars only, never the metered Twelve Data fallback.
async function fetchSeries(ticker: string, range: RangeId | "PE", warm = false): Promise<Series> {
  const sym = normSym(ticker);
  const key = `${sym ?? ticker}|${range}`;
  const ttl = range === "PE" ? PE_TTL_MS : RANGE_CFG[range].ttl;
  const hit = seriesCache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.s;
  let s: Series | null = null;
  let fallback = true;
  if (sym) {
    try {
      const r = await fetch(`${WORKER_URL}/bars?symbol=${encodeURIComponent(sym)}&range=${range}`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (r.ok) {
        const b = readBars(await r.json());
        s = b && trimToClose(b);
      }
      else if (r.status === 400) fallback = false;
    } catch {
      /* network / timeout -> fallback */
    }
  }
  if (!s && fallback && !warm) s = await fetchSeriesTD(ticker, range === "PE" ? "5Y" : range);
  if (!s) throw new Error("no series");
  seriesCache.set(key, { s, at: Date.now() }); // failures are never cached: the next open retries
  return s;
}

async function fetchSeriesTD(ticker: string, range: RangeId): Promise<Series> {
  if (!TWELVEDATA_KEY) throw new Error("no twelvedata key");
  const { interval, outputsize } = RANGE_CFG[range].td;
  const res = await fetch(
    `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(ticker)}&interval=${interval}&outputsize=${outputsize}&apikey=${TWELVEDATA_KEY}`,
  ).then((r) => r.json());
  // TD returns newest-first values[]; error responses have status:"error"
  const raw: unknown[] = Array.isArray(res?.values) ? res.values : [];
  if (res?.status === "error" || raw.length === 0) throw new Error("no series");
  const clean = raw
    .map((v) => {
      const b = v as Record<string, string>;
      return { t: b.datetime, c: parseFloat(b.close) };
    })
    .reverse() // -> oldest-first for plotting
    .filter((b) => isFinite(b.c));
  if (clean.length === 0) throw new Error("no closes");
  const s = trimToClose({ closes: clean.map((b) => b.c), stamps: clean.map((b) => b.t) });
  if (!s) throw new Error("no closes");
  return s;
}

// Apple-Stocks-style chart geometry, in a fixed 600x140 SVG box (scales uniformly
// via height:auto, so text drawn inside is undistorted). Right gutter holds price
// labels; bottom strip holds date/time labels.
const CW = 600;
const CH = 140;
const C_PAD = 12; // top breathing room
const C_R = 44; // right gutter for price labels
const C_B = 16; // bottom strip for date labels

interface ChartModel {
  line: string;
  area: string;
  lastX: number;
  lastY: number;
  up: boolean;
  baseY: number; // dashed reference line (1D: prev close; other ranges: opening price)
  priceTicks: { y: number; label: string }[];
  dateTicks: { x: number; label: string; future?: boolean }[]; // future = time not yet traded
  remaining?: { x: number; w: number }; // 1D live: shaded untraded strip to the close
  live?: boolean; // 1D: session still open
  dayLabel?: string; // 1D closed: which session this is, "Thu, Dec 24"
  nowLabel?: string; // 1D live: "H:MM" of the latest bar
  pts: { x: number; y: number; v: number; s: string }[]; // every plotted point — drives the scrubber
}

// "nice" round axis values within [lo,hi] (e.g. 134,136,138 — not 134.7)
function niceTicks(lo: number, hi: number, count = 4): number[] {
  const raw = (hi - lo || 1) / (count - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(v);
  return out;
}

// daily -> "Sep 16"; intraday -> "HH:MM".
// Date built from local parts so there's no timezone day-shift.
function fmtStamp(s: string, intraday: boolean): string {
  const [d, t] = s.split(" ");
  if (intraday && t) return t.slice(0, 5);
  const [y, mo, da] = d.split("-").map(Number);
  return new Date(y, mo - 1, da).toLocaleDateString(DATE_LOCALE, { month: "short", day: "numeric" });
}

// scrubber label: intraday -> "Jul 24, 20:35"; daily -> "Jul 24, 2026"
function fmtScrub(s: string, intraday: boolean): string {
  const [d, t] = (s || "").split(" ");
  const [y, mo, da] = (d || "").split("-").map(Number);
  if (!y) return s || "";
  const date = new Date(y, (mo || 1) - 1, da || 1);
  if (intraday && t) {
    return `${date.toLocaleDateString(DATE_LOCALE, { day: "numeric", month: "short" })}, ${t.slice(0, 5)}`;
  }
  return date.toLocaleDateString(DATE_LOCALE, { day: "numeric", month: "short", year: "numeric" });
}

// month + 2-digit year (e.g. "Jul '24") for ranges that span multiple years (2Y/5Y/ALL)
function fmtStampLong(s: string): string {
  const [y, mo] = (s.split(" ")[0] || "").split("-").map(Number);
  return new Date(y, (mo || 1) - 1, 1).toLocaleDateString(DATE_LOCALE, { month: "short" }) + " '" + String(y).slice(2);
}

function buildChart(
  closes: number[],
  stamps: string[],
  intraday: boolean,
  opts: { is1D?: boolean; quote?: { day: string | null; px: number | null; pc: number | null } | null; now?: EasternNow | null } = {},
): ChartModel {
  const plotR0 = CW - C_R;
  const plotB0 = CH - C_B;

  // 1D intraday: fixed axis over the latest session, 9:30 to its close (16:00, or 13:00 on a half day), remainder shaded (#3).
  const slice = intraday && opts.is1D ? sessionSlice(closes, stamps, opts.now ?? null) : null;
  if (slice) {
    const c = slice.closes;
    const base = sessionBase(slice.date, c[0], opts.quote ?? null);
    const lo = Math.min(...c, base), hi = Math.max(...c, base), span = hi - lo || 1;
    const x = (min: number) => 6 + ((min - slice.dStart) / (slice.dEnd - slice.dStart)) * (plotR0 - 6);
    const y = (v: number) => C_PAD + (1 - (v - lo) / span) * (plotB0 - C_PAD);
    const pts = c.map((v, i) => `${x(slice.mins[i]).toFixed(1)} ${y(v).toFixed(1)}`);
    const line = "M" + pts.join(" L");
    const lastX = x(slice.lastMin), lastY = y(c[c.length - 1]);
    const area = `${line} L${lastX.toFixed(1)} ${plotB0} L${x(slice.dStart).toFixed(1)} ${plotB0} Z`;
    const dp = hi >= 100 ? 0 : hi >= 10 ? 1 : hi >= 0.01 ? 2 : 4; // 4dp under a cent, or every tick reads 0.00
    const priceTicks = niceTicks(lo, hi, 4).filter((v) => v >= lo && v <= hi).map((v) => ({ y: y(v), label: v.toFixed(dp) }));
    const early = slice.dEnd === EARLY_CLOSE;
    const [yy, mo, da] = slice.date.split("-").map(Number);
    const day = new Date(yy, mo - 1, da).toLocaleDateString(DATE_LOCALE, { weekday: "short", month: "short", day: "numeric" });
    // 9:30, 11:00, 12:30, 14:00, 16:00 — or 9:30, 10:30, 11:30, 13:00 on a half day
    const dateTicks = (early ? [570, 630, 690, 780] : [570, 660, 750, 840, 960])
      .map((m) => ({ x: x(m), label: fmtMin(m), future: m > slice.lastMin }));
    return {
      line, area, lastX, lastY,
      up: c[c.length - 1] >= base,
      baseY: y(base),
      priceTicks, dateTicks,
      remaining: slice.live ? { x: lastX, w: plotR0 - lastX } : undefined,
      live: slice.live,
      dayLabel: slice.live ? undefined : early ? `${day} · early close` : day,
      nowLabel: fmtMin(slice.lastMin),
      // the kept session is the tail of `stamps`, so map back for a date+time label
      pts: c.map((v, i) => ({
        x: x(slice.mins[i]),
        y: y(v),
        v,
        s: fmtScrub(stamps[stamps.length - c.length + i] || "", true),
      })),
    };
  }

  const n = closes.length;
  const lo = Math.min(...closes);
  const hi = Math.max(...closes);
  const span = hi - lo || 1;
  const plotR = CW - C_R;
  const plotB = CH - C_B;
  const x = (i: number) => (n === 1 ? plotR : (i / (n - 1)) * (plotR - 6) + 6);
  const y = (v: number) => C_PAD + (1 - (v - lo) / span) * (plotB - C_PAD);

  const pts = closes.map((v, i) => `${x(i).toFixed(1)} ${y(v).toFixed(1)}`);
  const line = "M" + pts.join(" L");
  const lastX = x(n - 1);
  const lastY = y(closes[n - 1]);
  const area = `${line} L${lastX.toFixed(1)} ${plotB} L${x(0).toFixed(1)} ${plotB} Z`;

  const dp = hi >= 100 ? 0 : hi >= 10 ? 1 : hi >= 0.01 ? 2 : 4; // 4dp under a cent, or every tick reads 0.00
  const priceTicks = niceTicks(lo, hi, 4)
    .filter((v) => v >= lo && v <= hi)
    .map((v) => ({ y: y(v), label: v.toFixed(dp) }));

  const nLbl = Math.min(6, n);
  const denom = Math.max(1, nLbl - 1);
  // multi-year ranges (2Y/5Y/ALL) show month + year so labels aren't ambiguous
  const multiYear = !intraday && n > 1 && (stamps[0] || "").slice(0, 4) !== (stamps[n - 1] || "").slice(0, 4);
  const dateTicks = Array.from({ length: nLbl }, (_, k) => {
    const i = Math.round((k / denom) * (n - 1));
    const stamp = stamps[i] || "";
    return { x: x(i), label: multiYear ? fmtStampLong(stamp) : fmtStamp(stamp, intraday) };
  });

  return {
    line,
    area,
    lastX,
    lastY,
    up: closes[n - 1] >= closes[0],
    baseY: y(closes[0]),
    priceTicks,
    dateTicks,
    pts: closes.map((v, i) => ({ x: x(i), y: y(v), v, s: fmtScrub(stamps[i] || "", intraday) })),
  };
}

// Confetti rain over the "We're on it" sheet: 40 pieces, fixed once so a re-render doesn't
// reshuffle them mid-fall. Position, size, colour, delay, sway and spin per piece.
const CONFETTI_COLORS = ["#1E3A6E", "#2A4C86", "#8FB4FF", "#e0a43a", "#2e9e6e", "#e56b6f", "#7c5cbf"];
const CONFETTI = Array.from({ length: 40 }, (_, i) => ({
  left: `${Math.random() * 96}%`,
  width: `${5 + (i % 3)}px`,
  height: `${8 + (i % 3) * 2}px`,
  background: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
  animationDelay: `${(Math.random() * 0.9).toFixed(2)}s`,
  "--sw": `${Math.round(Math.random() * 60 - 30)}px`,
  "--rot": `${180 + Math.round(Math.random() * 540)}deg`,
})) as React.CSSProperties[];

interface StockModalProps {
  stock: Stock;
  /** The whole open list. Every row is a slide, so the track is continuous and the scroll
   *  position IS the index — nothing re-centres, so paging never waits on a mount. */
  list: Stock[];
  onIndex: (i: number) => void; // page to list[i]
  onClose: () => void;
  /* Several cards are mounted at once, so anything per-ticker arrives as a resolver. */
  isTracked: (t: string) => boolean;
  onToggleTrack: (t: string) => void;
  isCovered: (t: string) => boolean; // in the ranked snapshot set? false => live data only
  /** Signed-in user (null when signed out) — drives the "Get analyst data" state. */
  user: User | null;
  /** "Get analyst data" pressed. Absent => sync off, button hidden. */
  onRequestTrack?: (t: string) => void;
  /** Ticker whose request was just made — its card shows the "We're on it" sheet. */
  confirmTicker?: string | null;
  onConfirmDone?: () => void;
  markOf: (t: string) => MarkEntry | undefined;
  onMark: (t: string, v: Mark) => void;
  highlightReviews?: string[] | null; // opened from a review notification: open forecasts + glow these rows
  bare?: boolean; // only the forecasts overlay is wanted: keep the card mounted (it owns the overlay) but hidden
  openView?: TickerView | null; // a shared link's view to open over the modal (/s/TSM/pe)
  onViewClosed?: () => void;
  onReviewsClosed?: () => void; // the notification-opened forecasts view was closed
  onReviewsUnavailable?: () => void; // …or can't open: this ticker has no forecasts file
}

interface StockCardProps {
  stock: Stock;
  onClose: () => void;
  tracked: boolean;
  onToggleTrack: () => void;
  covered?: boolean;
  user: User | null;
  onRequestTrack?: () => void;
  confirming?: boolean;
  onConfirmDone?: () => void;
  mark?: MarkEntry;
  onMark: (v: Mark) => void;
  onPrev?: () => void;
  onNext?: () => void;
  highlightReviews?: string[] | null;
  openView?: TickerView | null;
  onViewClosed?: () => void;
  onReviewsClosed?: () => void;
  fcSticky?: boolean; // the ratings list was open on the previous stock: open it here too
  onFcSticky?: (v: boolean) => void;
  onReviewsUnavailable?: () => void;
  /** The card the user is actually looking at. The off-screen two still fetch — that is the
   *  whole point of mounting them — but they take no keyboard and open no overlay. */
  active: boolean;
}

function StockCard({ stock, onClose, tracked, onToggleTrack, covered = true, user, onRequestTrack, confirming, onConfirmDone, mark, onMark, onPrev, onNext, highlightReviews, openView, onViewClosed, onReviewsClosed, onReviewsUnavailable, active, fcSticky, onFcSticky }: StockCardProps) {
  const [range, setRange] = useState<RangeId>(DEFAULT_RANGE);
  // this ticker's "Get analyst data" (internally: track request) entry: changes when CI publishes it, re-running the loads below
  const trackedRev = useTrackedRev(stock.t);
  // bundled TL;DR, else the lite run's (a tracked stock not folded yet)
  const [, setTldrsIn] = useState(false);
  useEffect(() => void tldrsIn.then(() => setTldrsIn(true)), []);
  const tldr = TLDR[stock.t]?.[1] ?? trackedRev?.tldr;
  const [seed] = useState(() => instantQuoteMetric(stock.t)); // no wait when the page holds its quote
  const [quote, setQuote] = useState<Quote | null>(seed?.quote ?? null);
  const [metric, setMetric] = useState<Metric | null>(seed?.metric ?? null);
  const [profile, setProfile] = useState<Profile | null>(seed?.profile ?? null);
  const [ext, setExt] = useState<CnbcQuote["ext"]>(seed?.ext ?? null); // pre/after-hours trade, display only
  const [live, setLive] = useState<QuoteMetric["live"]>(seed?.live ?? null);
  const [nextReport, setNextReport] = useState<Earnings | null | undefined>(undefined); // undefined: earnings.json still loading
  useEffect(() => {
    let cancelled = false;
    setNextReport(undefined);
    loadEarnings().then((idx) => {
      if (!cancelled) setNextReport(idx ? fromEntry(idx[stock.t], todayYmd()) : undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [stock.t]);
  const [qmLoading, setQmLoading] = useState(true);
  // session when the quote/ext was fetched (null: not fetched / failed): the ghost pill describes that data
  const [qmSession, setQmSession] = useState<Session | null>(null);
  const [series, setSeries] = useState<Series | null>(null);
  const [seriesLoading, setSeriesLoading] = useState(true);
  // ticker|range the current `series` (or error) belongs to: right after a tab click `series` still
  // holds the old range's bars for one render, before the fetch effect flips seriesLoading
  const [seriesKey, setSeriesKey] = useState("");
  const [seriesError, setSeriesError] = useState(false);
  const [bb, setBb] = useState<BullBear | null>(null);
  const [bbTab, setBbTab] = useState<"bull" | "bear">("bull");
  const [descOpen, setDescOpen] = useState(false);
  const [leaving, setLeaving] = useState<(typeof EXTERNAL)[number] | null>(null);
  const [sec, setSec] = useState<string>("chart");
  const [moreBelow, setMoreBelow] = useState(true);
  const [fcSort, setFcSort] = useState<{ k: "d" | "n" | "st" | "r" | "pt" | "up"; dir: 1 | -1 } | null>(null);
  const [bbOpen, setBbOpen] = useState<Set<number>>(() => new Set()); // per-topic expanded indices
  const [forecasts, setForecasts] = useState<Forecast[] | null>(null);
  // which ticker `forecasts` was loaded for: null means loading OR none, and keying on the
  // ticker keeps the previous stock's list from counting as loaded in the render that switches
  const [fcFor, setFcFor] = useState<string | null>(null);
  const fcState = fcFor !== stock.t ? "loading" : forecasts ? "ok" : "none";
  const [fcOpen, setFcOpen] = useState(false);
  const fcStickyRef = useRef(fcSticky);
  fcStickyRef.current = fcSticky;
  const fcSwap = useRef(false); // opened by a swipe, not a click: no entrance animation
  const [cardUp, setCardUp] = useState(false); // stock card raised over its open forecasts; closing it goes back to them
  const [peOpen, setPeOpen] = useState(false);
  // CI's verdict for this ticker: a chart file, still being prepared, or no P/E history at all
  const [peState, setPeState] = useState<"ok" | "pending" | "none" | null>(null);
  useEffect(() => {
    let live = true;
    // a tracked-only ticker has no index entry yet: its chart is there iff trackedRows carried one
    Promise.all([loadPeIndex(), trackedPayload(stock.t, "pe")]).then(([idx, pe]) => {
      const e = pe === undefined ? idx[stock.t] : { ok: pe != null };
      if (live) setPeState(e?.ok ? "ok" : !e || e.err || e.wait ? "pending" : "none");
    });
    return () => {
      live = false;
    };
  }, [stock.t, trackedRev]);
  const closePe = useCallback(() => {
    setPeOpen(false);
    onViewClosed?.();
  }, [onViewClosed]);
  // `/s/TSM/fc` -> `/s/TSM`: closing the list leaves the stock card (and its own link) under it
  const closeFc = useCallback(() => {
    setFcOpen(false);
    onFcSticky?.(false);
    onViewClosed?.();
  }, [onViewClosed, onFcSticky]);
  const [hotKeys, setHotKeys] = useState<Set<string>>(() => new Set()); // review rows to glow, from a notification
  const [pinKeys, setPinKeys] = useState<Set<string>>(() => new Set()); // same rows, first within their date while that view is open
  const highlightDone = useRef<string[] | null>(null);
  const fcFromHighlight = useRef(false);
  const [liveDesc, setLiveDesc] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // paging to another ticker starts that stock at the top, not wherever the last one was scrolled
  useEffect(() => { scrollRef.current?.scrollTo({ top: 0 }); }, [stock.t]);
  // a tapped section tab owns the highlight while its smooth scroll runs, so the tab you
  // tapped lights up at once (and stays lit for a short last section that can't reach the top)
  const jumpLock = useRef(0);
  const onBodyScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setMoreBelow(el.scrollTop + el.clientHeight < el.scrollHeight - 24);
    if (Date.now() < jumpLock.current) return;
    const top = el.getBoundingClientRect().top + 60;
    let cur: string = SECTIONS[0].id;
    for (const x of SECTIONS) {
      const n = el.querySelector(`[data-sec="${x.id}"]`);
      if (n && n.getBoundingClientRect().top <= top) cur = x.id;
    }
    setSec(el.scrollTop + el.clientHeight >= el.scrollHeight - 4 ? SECTIONS[SECTIONS.length - 1].id : cur);
  };
  // keep the active section tab in view inside the (sideways-scrolling) tab bar. Scroll the bar
  // itself only: scrollIntoView would also slide the stock-to-stock swipe track behind it.
  useEffect(() => {
    const nav = scrollRef.current?.querySelector<HTMLElement>(".mkm-secnav");
    const b = nav?.querySelector<HTMLElement>("button.on");
    if (!nav || !b) return;
    const l = b.offsetLeft - nav.offsetLeft, r = l + b.offsetWidth;
    if (l < nav.scrollLeft) nav.scrollTo({ left: Math.max(0, l - 16), behavior: "smooth" });
    else if (r > nav.scrollLeft + nav.clientWidth) nav.scrollTo({ left: r - nav.clientWidth + 16, behavior: "smooth" });
  }, [sec]);
  const jump = (id: string) => {
    const el = scrollRef.current;
    const n = el?.querySelector<HTMLElement>(`[data-sec="${id}"]`);
    if (!el || !n) return;
    // measure against the scroller itself (offsetTop is relative to whatever the offsetParent
    // happens to be), and clear the sticky section tabs so the heading isn't hidden under them
    const nav = el.querySelector<HTMLElement>(".mkm-secnav")?.offsetHeight ?? 0;
    const top = el.scrollTop + n.getBoundingClientRect().top - el.getBoundingClientRect().top - nav - 8;
    jumpLock.current = Date.now() + 900;
    setSec(id);
    el.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  };

  // chart scrubber: hover (mouse) or drag (touch) snaps to the nearest plotted point
  const [scrub, setScrub] = useState<number | null>(null);
  const plotRef = useRef<HTMLDivElement>(null);

  // range tabs slide horizontally (too many to fit); edge fades show there's more
  const rangesRef = useRef<HTMLDivElement>(null);
  const [rangeFade, setRangeFade] = useState({ l: false, r: false });
  const updateRangeFade = useCallback(() => {
    const el = rangesRef.current;
    if (!el) return;
    setRangeFade({ l: el.scrollLeft > 2, r: el.scrollLeft < el.scrollWidth - el.clientWidth - 2 });
  }, []);
  useEffect(() => {
    updateRangeFade();
    window.addEventListener("resize", updateRangeFade);
    return () => window.removeEventListener("resize", updateRangeFade);
  }, [updateRangeFade]);

  // close on Escape. Only the active card binds, or all three would answer one keypress.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (cardUp) setCardUp(false); // card raised from the forecasts header: back to them
        else if (fcOpen) closeFc(); // close the forecasts modal first
        else if (peOpen) closePe();
        else onClose();
        return;
      }
      if (peOpen) return; // don't page the underlying stock while the P/E chart is up
      if (e.key === "ArrowLeft" && onPrev) onPrev();
      else if (e.key === "ArrowRight" && onNext) onNext();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, onClose, fcOpen, cardUp, peOpen, closePe, closeFc, onPrev, onNext]);

  // The ratings list covers the swipe track, so it pages stocks itself: a sideways trackpad
  // swipe or finger swipe. One page per gesture (trackpad inertia keeps firing wheel events).
  const touch0 = useRef<{ x: number; y: number } | null>(null);
  const page = (dx: number) => (dx > 0 ? onNext : onPrev)?.();
  const scrollsSideways = (t: EventTarget, stop: Element) => {
    for (let el = t as Element | null; el && el !== stop; el = el.parentElement) if (el.scrollWidth > el.clientWidth + 1) return true;
    return false;
  };
  const pageGestures = {
    onWheel: (e: React.WheelEvent<HTMLDivElement>) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || scrollsSideways(e.target, e.currentTarget)) return;
      const w = fcWheel;
      if (e.timeStamp - w.last > 200) Object.assign(w, { acc: 0, fired: false }); // a new gesture
      w.last = e.timeStamp;
      w.acc += e.deltaX;
      if (!w.fired && Math.abs(w.acc) > 60) {
        w.fired = true;
        page(w.acc);
      }
    },
    onTouchStart: (e: React.TouchEvent<HTMLDivElement>) => {
      const t = e.touches[0];
      touch0.current = e.touches.length === 1 && !scrollsSideways(e.target, e.currentTarget) ? { x: t.clientX, y: t.clientY } : null;
    },
    onTouchEnd: (e: React.TouchEvent<HTMLDivElement>) => {
      const s = touch0.current, t = e.changedTouches[0];
      touch0.current = null;
      if (!s) return;
      const dx = s.x - t.clientX, dy = s.y - t.clientY;
      if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) page(dx);
    },
  };

  // fetch quote + metric on open (per ticker, cached). Gated on `active`: the neighbours
  // render immediately from the snapshot row and only reach for the network once you land
  // on them, so a swipe is never waiting on three stocks' worth of requests.
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setQmLoading(true);
    setQmSession(null);
    fetchQuoteMetric(stock.t)
      .then((r) => {
        if (cancelled) return;
        setQmSession(sessionOf(etClock()));
        setQuote(r.quote);
        setMetric(r.metric);
        setProfile(r.profile);
        setExt(r.ext);
        setLive(r.live);
      })
      .catch(() => {
        /* keep snapshot values */
      })
      .finally(() => {
        if (!cancelled) setQmLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [stock.t, active]);

  // fetch Upside / Risks snapshot + reset the panel/description on ticker change.
  // Layout effect: on a swipe with the ratings list open, the cached list for the new stock is
  // restored and shown before paint, so the list never blinks out between stocks.
  useLayoutEffect(() => {
    let cancelled = false;
    const cached = active ? peekForecasts(stock.t) : undefined;
    const swap = !!(fcStickyRef.current && cached);
    setBb(null);
    setBbTab("bull");
    setBbOpen(new Set());
    setDescOpen(false);
    setForecasts(cached ?? null);
    setFcFor(cached !== undefined ? stock.t : null);
    setFcOpen(swap);
    fcSwap.current = swap;
    setCardUp(false);
    setPeOpen(false);
    setLiveDesc(null);
    if (!active) return;
    fetchBullBear(stock.t).then((r) => {
      if (!cancelled) setBb(r);
    });
    fetchForecasts(stock.t).then((r) => {
      if (cancelled) return;
      setForecasts(r);
      setFcFor(stock.t);
      // opened for its reviews but there are none: hand back, so the stock card shows instead
      if (!r && highlightReviews?.length) onReviewsUnavailable?.();
    });
    // hybrid description: DB desc wins; fetch live only when it's missing
    if (!stock.desc) {
      fetchDescription(stock.t).then((d) => {
        if (!cancelled) setLiveDesc(d);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [stock.t, stock.desc, active, trackedRev]);
  // a shared `/s/TSM/pe` link opens the chart straight over this card. Declared AFTER the
  // reset above, which closes every overlay on a ticker change and would otherwise win.
  useEffect(() => {
    if (active && openView === "pe") setPeOpen(true);
  }, [active, openView, stock.t]);
  // swiped with the ratings list open: open it on this stock too, once its list loads
  useEffect(() => {
    if (!active || !fcSticky || fcState !== "ok" || fcOpen) return;
    fcSwap.current = true;
    setFcOpen(true);
  }, [active, fcSticky, fcState, stock.t]); // eslint-disable-line react-hooks/exhaustive-deps
  // `/s/TSM/fc` waits for the list: opening it early would leave an invisible overlay that eats
  // Escape and paging. A stock with no forecasts drops the view and stays on its card.
  useEffect(() => {
    if (!active || openView !== "fc" || fcState === "loading") return;
    if (fcState === "ok") setFcOpen(true);
    else onViewClosed?.();
  }, [active, openView, stock.t, fcState]); // eslint-disable-line react-hooks/exhaustive-deps

  // opened from a review notification: once forecasts load, open the forecast view and
  // glow the new rows for 2s, then let the CSS transition fade them out. Fires once per
  // notification-open (guarded on the array reference).
  useEffect(() => {
    if (!highlightReviews?.length || !forecasts) return;
    if (highlightDone.current === highlightReviews) return;
    highlightDone.current = highlightReviews;
    setFcOpen(true);
    onFcSticky?.(true); // swiping on from here keeps the list open, like "See all"
    fcFromHighlight.current = true;
    // keys saved by an older reviewKey may still carry bidi marks; reviewKey strips them now
    const keys = new Set(highlightReviews.map(unmark));
    // a batch (a stock whose whole list refreshed at once: FCX's 16 on Dec 20) marks nothing: every
    // row glowed, and the side mark ran down the whole list like a scrollbar. A few ratings: glow,
    // mark and scroll to them.
    if (keys.size > MAX_MARKED) return;
    setHotKeys(keys);
    setPinKeys(keys); // outlives the 2s glow, but only for this one highlight-opened view
    const id = window.setTimeout(() => setHotKeys(new Set()), 2000);
    return () => window.clearTimeout(id);
  }, [highlightReviews, forecasts]);

  // ...and bring the notified rating into view: an older one sits far down the date-ordered list.
  // After the list's open animation, and only when the row is out of view (a fresh one is near the
  // top already). Scrolls the list's own scroller, not the page behind it.
  const fcScrollRef = useRef<HTMLDivElement>(null);
  // a long list: past a screen of scrolling, an arrow takes it back to the top in one tap
  const [fcToTop, setFcToTop] = useState(false);
  const onFcScroll = () => setFcToTop((fcScrollRef.current?.scrollTop ?? 0) > 400);
  const fcGoTop = () => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    fcScrollRef.current?.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
  };
  useEffect(() => { if (!fcOpen) setFcToTop(false); }, [fcOpen]);
  useEffect(() => {
    if (!pinKeys.size || !fcOpen) return;
    const id = window.setTimeout(() => {
      const box = fcScrollRef.current;
      const row = box?.querySelector<HTMLElement>(".mkm-fcpin");
      if (!box || !row) return;
      const b = box.getBoundingClientRect(), r = row.getBoundingClientRect();
      if (r.top >= b.top && r.bottom <= b.bottom) return;
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      box.scrollTo({ top: box.scrollTop + r.top - b.top - (b.height - r.height) / 2, behavior: reduce ? "auto" : "smooth" });
    }, 350);
    return () => window.clearTimeout(id);
  }, [pinKeys, fcOpen]);

  // Date order stays; the notification's rows only win the tie within their own date, so a
  // busy day never pushes them below that day's other ratings. The list arrives date-sorted
  // (every ci/ writer sorts on `d`), so each date is one contiguous run: within a run, pinned
  // rows first, both halves stable. Keyed on pinKeys, not the prop: the prop outlives this view
  // (swipe away and back, "See all" later), and a later open must be plain date order.
  const fcOrdered = useMemo(() => {
    if (!forecasts || !pinKeys.size) return forecasts ?? [];
    const pin = pinKeys;
    const out: typeof forecasts = [];
    for (let i = 0; i < forecasts.length; ) {
      let j = i;
      while (j < forecasts.length && forecasts[j].d === forecasts[i].d) j++;
      const run = forecasts.slice(i, j);
      out.push(...run.filter((f) => pin.has(reviewKey(f))), ...run.filter((f) => !pin.has(reviewKey(f))));
      i = j;
    }
    return out;
  }, [forecasts, pinKeys]);
  // the ruler is all analysts together: the average target vs. today, and the spread of targets.
  // A notification only scrolls the list to its rating (below); it never picks the ruler.
  const fcSpread = useMemo(() => {
    const pts = (forecasts ?? []).map((f) => f.pt).filter((v): v is number => v != null && v > 0);
    return pts.length ? { lo: Math.min(...pts), hi: Math.max(...pts) } : null;
  }, [forecasts]);
  // a header click re-sorts; until then the list keeps its date order with today's news pinned
  const fcRows = useMemo(() => {
    if (!fcSort) return fcOrdered;
    const val = (f: Forecast): number | string => {
      switch (fcSort.k) {
        case "d": return f.d;
        case "n": return (f.n || "").toLowerCase();
        case "st": return f.st ?? -1;
        case "r": return (f.r || "").toLowerCase();
        case "pt": return f.pt;
        case "up": return f.pt;
      }
    };
    return [...fcOrdered].sort((a, b) => {
      const x = val(a), y = val(b);
      return (x < y ? -1 : x > y ? 1 : 0) * fcSort.dir;
    });
  }, [fcOrdered, fcSort]);

  // closing that notification-opened forecasts view hands control back to the opener
  useEffect(() => {
    if (fcOpen || !fcFromHighlight.current) return;
    fcFromHighlight.current = false;
    setPinKeys(new Set());
    onReviewsClosed?.();
  }, [fcOpen, onReviewsClosed]);

  // fetch series for the active range (default 1D on open; others on tab click)
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setSeriesLoading(true);
    setSeriesError(false);
    fetchSeries(stock.t, range)
      .then((s) => {
        if (!cancelled) setSeries(s);
      })
      .catch(() => {
        if (!cancelled) {
          setSeries(null);
          setSeriesError(true);
        }
      })
      .finally(() => {
        if (cancelled) return;
        setSeriesKey(`${stock.t}|${range}`);
        setSeriesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [stock.t, range, active]);

  // Once the first chart AND the quote are in, warm this stock's other ranges in the background:
  // /bars costs no quota (Twelve Data's did), and a range click then answers from cache instead of
  // a cold CNBC call (~0.3-1 s). One request at a time, so the warm-up never queues ahead of the
  // modal's own requests. Once per stock per page; a failure just leaves that range to the click.
  const settled = active && !seriesLoading && !seriesError && !qmLoading;
  const warmGenRef = useRef(0);
  // Closing the modal or paging away stops this stock's warm-up (not on a range change: that
  // effect re-runs then, and `warmed` would block a restart).
  useEffect(() => {
    if (!active) return;
    return () => {
      if (warmGenRef.current === warmGen) warmGen++;
    };
  }, [active]);
  useEffect(() => {
    if (!settled || warmed.has(stock.t)) return;
    warmed.add(stock.t);
    const rest = RANGES.filter((r) => r !== range);
    const gen = ++warmGen;
    warmGenRef.current = gen;
    void (async () => {
      for (const r of rest) {
        if (gen !== warmGen) return; // the user moved on: only the current stock is worth warming
        await fetchSeries(stock.t, r, true).catch(() => {});
      }
    })();
  }, [settled, stock.t, range]);

  // The copy flow (clipboard, burst pick, failure state) is shared with every other
  // share button in the app — see useShare. `stock.t` is the reset key, so a burst still
  // running when the user pages ‹ › to another stock is cleared rather than finishing
  // over the new ticker, which would read as "this one was copied too".
  const share = useShare(tickerTarget(stock.t), stock.t);
  const fcShare = useShare(tickerTarget(stock.t, "fc"), stock.t);

  // `button` only when there are forecasts to show — an empty card must not be focusable
  // or announce itself as something you can activate.
  const CardTag = (forecasts ? "button" : "div") as "button";
  // In the ranked set, CI owns this: a file (it carries SEC report dates), or "updating" while it
  // is being prepared — never a live computation in every visitor's browser. Off-universe
  // tickers have no CI file, so they still compute live from Finnhub's series.
  const peLiveOk = (metric?.epsQ.length ?? 0) >= 4 || (metric?.peQ.length ?? 0) >= 4;
  const canPe = covered ? peState === "ok" || peState === "pending" : peLiveOk;
  const PeTag = (canPe ? "button" : "div") as "button";
  const loadPeSeries = useCallback(() => fetchSeries(stock.t, "PE"), [stock.t]);

  // ---- derived display values (live extras layered over the snapshot row) ----
  const price = quote?.c ?? stock.px;
  const extShown = extNow(ext, etClock()); // only today's, and only in its own session
  const dayPct = quote?.dp ?? stock.chg;
  // Apple Stocks shows a live trailing P/E = current price / trailing EPS. Recompute
  // it that way so it tracks the shown price; fall back to Finnhub's peTTM if no EPS.
  const peFromEps =
    metric?.epsTtm != null && metric.epsTtm > 0 && price != null ? price / metric.epsTtm : null;
  // Foreign filers report EPS in their home currency per ordinary share, so price/EPS is off by
  // FX x ADR ratio (TSM ~5x, EUR/CHF filers ~15-20%). US filers sit within ~5% of Finnhub's own
  // P/E, so beyond 7% it is a currency gap and Finnhub's (listing-currency) figure wins.
  const peRaw =
    peFromEps != null && (metric?.pe == null || Math.abs(peFromEps / metric.pe - 1) <= 0.07)
      ? peFromEps
      : metric?.pe ?? null;
  // A P/E under 1 is a broken EPS feed (ENLV: EPS 154 on a $0.20 stock), not a bargain.
  const peLive = peRaw != null && peRaw >= 1 ? peRaw : null;
  // Sector averages are keyed by the app's own sector vocab, so this looks up
  // stock.sec — NOT the `sector` below, which prefers Finnhub's finhubIndustry
  // (a different taxonomy). The snapshot's "General" catch-all has no entry: renders "—".
  const secAvg = (sectorPe.sectors as Record<string, { pe: number | null; fpe: number | null }>)[stock.sec] ?? null;
  // cheaper than the sector on forward earnings reads green, pricier reads red
  const fwdPeClass =
    metric?.fwdPe == null || metric.fwdPe <= 0 || secAvg?.fpe == null
      ? ""
      : metric.fwdPe < secAvg.fpe
        ? "up"
        : "dn";
  // prefer live profile (Finnhub) over the snapshot DB row for these fields
  const name = profile?.name ?? stock.n;
  const sector = profile?.sector ?? stock.sec;
  const earnings = nextReport ? earningsParts(nextReport, todayYmd()) : null;
  const mktCap = profile?.mktCap ?? stock.mc;
  const desc = stock.desc || liveDesc; // snapshot DB desc wins; live FMP fallback
  // the % beside the price tracks the selected chart range: 1D uses the true
  // day move (vs prev close); other ranges use the series' first→last change
  // CNBC's daily/weekly/monthly bars stop at yesterday: today's live price joins the series here.
  const view = useMemo(() => (series ? withLive(series, live, RANGE_CFG[range].kind) : null), [series, live, range]);
  const pctLoading =
    range === "1D" ? qmLoading && quote == null : seriesLoading || seriesKey !== `${stock.t}|${range}`;
  // While a new range loads, `series` still holds the previous range's bars, so its first→last
  // change is neither the old figure nor the new one. Keep showing the last settled figure.
  const lastPctRef = useRef<{ t: string; v: number | null } | null>(null);
  const settledPct =
    range === "1D"
      ? dayPct
      : view && view.closes.length > 1 && view.closes[0]
        ? ((view.closes[view.closes.length - 1] - view.closes[0]) / view.closes[0]) * 100
        : null;
  const held = pctLoading && lastPctRef.current?.t === stock.t ? lastPctRef.current : null;
  const rangePct = held ? held.v : settledPct;
  if (!pctLoading) lastPctRef.current = { t: stock.t, v: settledPct };
  const dir = rangePct == null ? "flat" : rangePct > 0 ? "up" : rangePct < 0 ? "dn" : "flat";
  const arrow = rangePct == null ? "" : rangePct > 0 ? "▲ " : rangePct < 0 ? "▼ " : "• ";

  // today's low/high: the quote's, or (quote missing, or off-hours zeros) the 1D chart's
  // closes for the latest session day — a close-only approximation, only as a fallback
  const [dayLo, dayHi] = useMemo((): [number | null, number | null] => {
    if (quote?.l && quote?.h && quote.h > quote.l) return [quote.l, quote.h];
    if (range !== "1D" || !view || !view.closes.length) return [null, null];
    const lastDay = (view.stamps[view.stamps.length - 1] || "").slice(0, 10);
    const day = view.closes.filter((_, i) => (view.stamps[i] || "").slice(0, 10) === lastDay);
    return day.length > 1 ? [Math.min(...day), Math.max(...day)] : [null, null];
  }, [quote, range, view]);

  const upside =
    stock.up != null ? stock.up : price != null && stock.pt != null && price > 0
      ? ((stock.pt - price) / price) * 100
      : null;

  const totalAnalysts = stock.b + stock.h + stock.s;
  const rowPct = (v: number) => (totalAnalysts > 0 ? (v / totalAnalysts) * 100 : 0);

  // ---- analyst forecast helpers ----
  const fcUsd = (v: number): string =>
    "$" + (v >= 100 ? Math.round(v).toLocaleString() : pxDp(v));
  const posClass = (r: string | null): string =>
    r === "Buy" ? "buy" : r === "Sell" ? "sell" : "hold";
  const fmtFcDate = (d: string): string => {
    const [y, m, dd] = d.split("-").map(Number);
    return new Date(y, m - 1, dd).toLocaleDateString(DATE_LOCALE, { month: "short", day: "numeric", year: "numeric" });
  };
  // Potential is against the LIVE price: until it arrives show a placeholder, not a snapshot
  // figure that visibly rewrites itself half a second later.
  const livePending = qmLoading && quote == null;
  const fcUpside = (pt: number): number | null =>
    price != null && price > 0 ? ((pt - price) / price) * 100 : null;
  const starRow = (v: number | null) => {
    const n = Math.round(v ?? 0);
    return (
      <span className="mkm-stars" title={v != null ? `${v.toFixed(1)}★` : undefined}>
        {Array.from({ length: 5 }, (_, i) => (
          <span key={i} className={i < n ? "on" : ""}>★</span>
        ))}
      </span>
    );
  };

  const chart = useMemo(
    () =>
      view && view.closes.length
        ? buildChart(view.closes, view.stamps, RANGE_CFG[range].kind === "intraday", {
            is1D: range === "1D",
            quote: quote ? { day: live?.day ?? null, px: quote.c, pc: quote.pc } : null,
            now: easternNow(),
          })
        : null,
    [view, range, quote, live],
  );

  const chartAvailable = !seriesLoading && !seriesError && chart != null;
  // The session's total from the CNBC quote — never a bar's volume (5-minute bars don't sum to
  // the day, and the 16:00 closing-auction bar alone can be 3x it).
  const todayVol = quote?.v ?? null;

  // pointer x -> nearest plotted point. The SVG is a fixed 600-wide viewBox scaled to the
  // box width, so convert the client x into viewBox units before matching.
  const onScrub = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const box = plotRef.current;
      if (!box || !chart || chart.pts.length < 2) return;
      // a mouse hover scrubs; a finger must actually be down (so a tap doesn't stick)
      if (e.pointerType !== "mouse" && e.buttons === 0 && e.type === "pointermove") return;
      const r = box.getBoundingClientRect();
      const svg = box.querySelector("svg");
      const inset = svg ? svg.getBoundingClientRect() : r;
      const vbX = ((e.clientX - inset.left) / (inset.width || 1)) * CW;
      const i = nearestIndex(chart.pts.map((p) => p.x), vbX);
      if (i >= 0) setScrub(i);
    },
    [chart],
  );
  const clearScrub = useCallback(() => setScrub(null), []);
  useEffect(() => setScrub(null), [range, stock.t]); // a new range/ticker clears the readout
  const scrubPt = scrub != null && chart && scrub < chart.pts.length ? chart.pts[scrub] : null;

  // off-universe tickers have no snapshot DB row, so while their live data is in
  // flight show a spinner (not the empty template); once settled, either the
  // full modal or, if nothing came back, a clear "not found" state.
  const loadingUncovered = !covered && (qmLoading || seriesLoading);
  const noData =
    !covered && !qmLoading && !seriesLoading && (price == null || price === 0) && !chartAvailable;
  const chromeOff = noData || loadingUncovered; // hide star/LIVE until we know
  // covered cards pass no user, so they attach no RTDB listener
  const trackReq = useTrackRequest(stock.t, covered ? null : user);
  // the floating partial-data bar (offer, then loading); while the card is still loading we show nothing
  // "none" draws a bar only once there is a button for it (onRequestTrack lands after sign-in
  // syncs); before that the reserved space was an empty gap
  const pbar = !covered && !loadingUncovered && !noData && (trackReq === "pending" || (trackReq === "none" && !!onRequestTrack));

  return (
    <>
      <div
        className={`mkm-modal${cardUp ? " mkm-card-up" : ""}${pbar ? (trackReq === "pending" ? " has-pload" : " has-pbar") : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="mkm-sym"
        ref={dialogRef}
        data-burst={share.burst ?? undefined}
      >
        {/* title bar — one aligned row: ticker · star · thumbs · LIVE · share · close */}
        <div className="mkm-titlebar">
          {/* ticker, and under it who the company is */}
          <div className="mkm-tbid">
            <div className="mkm-tbtk" id="mkm-sym">{stock.t}</div>
            {(name || sector) && (
              <div className="mkm-tbco">
                {name}
                {sector ? (name ? " · " : "") + secLabel(sector) : ""}
              </div>
            )}
          </div>
          {!chromeOff && (
            <button
              type="button"
              className={`mkm-star ${tracked ? "on" : ""}`}
              title={tracked ? "Remove from watchlist" : "Add to watchlist"}
              aria-label={tracked ? "Remove from watchlist" : "Add to watchlist"}
              aria-pressed={tracked}
              onClick={onToggleTrack}
            >
              {tracked ? "★" : "☆"}
              <TapSwitch />
            </button>
          )}
          {!chromeOff && <ThumbMark split ticker={stock.t} mark={mark} onMark={onMark} />}
          {!chromeOff && marketOpen() && <div className="mkm-live">LIVE</div>}
          {!chromeOff && (
            <ShareButton
              what={stock.t}
              onShare={share.onShare}
              url={share.url}
              sheetTitle="Send this stock"
              text={
                upside != null && covered
                  ? `Analysts see ${upside >= 0 ? "+" : ""}${upside.toFixed(1)}% upside for ${stock.n || stock.t} (${stock.t})`
                  : `${stock.t}${stock.n ? ` (${stock.n})` : ""} on Market Pulse`
              }
              preview={
                <div className="mp-ssheet-card">
                  <div className="mp-ssheet-top">
                    <b>{stock.t}</b>
                    {stock.n && <span>{stock.n}</span>}
                    <i>Market Pulse</i>
                  </div>
                  {upside != null && covered ? (
                    <>
                      <div className="mp-ssheet-lbl">Analysts see</div>
                      <div className={`mp-ssheet-big${upside < 0 ? " dn" : ""}`}>{upside >= 0 ? "+" : ""}{upside.toFixed(1)}%</div>
                    </>
                  ) : (
                    price != null && <div className="mp-ssheet-big px">{usd(price)}</div>
                  )}
                  {covered && (stock.con || stock.ss != null || stock.ai != null) && (
                    <div className="mp-ssheet-chips">
                      {stock.con && <span>{stock.con.replace(/([a-z])([A-Z])/g, "$1 $2")}</span>}
                      {stock.ss != null && <span>Pulse {stock.ss}</span>}
                      {stock.ai != null && <span>AI {stock.ai}</span>}
                    </div>
                  )}
                </div>
              }
            />
          )}
          {/* every card draws its × so SHARE doesn't shift as a card lands; Escape is still bound
              only by the active card. Styled as .mp-close in index.css. */}
          <CloseButton what={stock.t} onClose={cardUp ? () => setCardUp(false) : onClose} />
        </div>

        {share.copyFailed && <ShareFail url={share.url} />}

        {/* Partial data: a floating bar over the card's bottom edge, so it stays in view while
            scrolling. "none" offers the data (signed out → sign-in, via onRequestTrack); "pending"
            turns the same bar into a loading state. Other states keep the inline .mkm-lim note. */}
        {pbar && (
          trackReq === "pending" ? (
            <div className="mkm-pload" role="status">
              <span className="mkm-pload-spin" aria-hidden="true" />
              <span className="mkm-pload-t"><b>Loading {stock.t}</b> · ready in ~3–5 min</span>
              <svg className="mkm-pload-bell" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" role="img" aria-label="We'll notify you">
                <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />
              </svg>
            </div>
          ) : (
            onRequestTrack && (
              <div className="mkm-pcta" role="status">
                <div className="mkm-pcta-s">
                  <svg className="mkm-pcta-ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 3v18h18" /><path d="M7 15l4-4 3 3 5-6" /></svg>
                  Targets, ratings and scores aren't loaded yet
                </div>
                <button type="button" className="mkm-pcta-btn" onClick={onRequestTrack}>
                  Get full analysis · Free
                  <TapSwitch />
                </button>
              </div>
            )
          )
        )}

        <div className="mkm-scroll" ref={scrollRef} onScroll={onBodyScroll}>
          {loadingUncovered ? (
            <div className="mkm-loading" role="status" aria-label="Loading">
              <span className="mkm-spinner" />
            </div>
          ) : noData ? (
            <div className="mkm-empty">
              <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth={1.6} aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3.6-3.6" />
                <path d="M8.5 11h5" />
              </svg>
              <div className="mkm-empty-t">No data for “{stock.t}”</div>
              <div className="mkm-empty-s">We couldn’t find market data for this symbol.</div>
            </div>
          ) : (
          <>
          {/* Uncovered: offer the analyst data, then show it's on its way. Usually the data lands live
              (trackedRows), the stock becomes covered and this banner goes on its own. But when CI ships
              the row in a new stocks.json deploy instead, this session still holds the old bundle:
              trackReq is "tracked" while covered stays false, and only a reload shows the data. */}
          {!covered && !pbar && (
            <div className="mkm-lim" role="status">
              {trackReq === "tracked" ? (
                <svg className="mkm-lim-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" aria-hidden="true">
                  <path d="M5 12l5 5L19 7" />
                </svg>
              ) : trackReq === "none" || trackReq === "failed" || trackReq === "unavailable" ? (
                <svg className="mkm-lim-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
                  <circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" />
                </svg>
              ) : (
                <span className="mkm-lim-spin" aria-hidden="true" />
              )}
              <div className="mkm-lim-txt">
                <div className="mkm-lim-t">
                  {trackReq === "none" || trackReq === "unavailable" ? "No analyst coverage" : trackReq === "pending" ? "Loading analyst data" : trackReq === "failed" ? `Couldn't fetch data for ${stock.t} yet — we'll keep trying` : "Analyst data ready"}
                </div>
                <div className="mkm-lim-s">
                  {trackReq === "unavailable"
                    ? "Common for funds and ETFs"
                    : trackReq === "none"
                    ? "No price targets, ratings or scores yet"
                    : trackReq === "pending"
                      ? "Collecting targets, ratings and scores…"
                      : trackReq === "failed"
                        ? "No price targets, ratings or scores yet"
                        : "Reload to see it"}
                </div>
              </div>
              {trackReq === "tracked" && (
                <button type="button" className="mkm-trackreq" onClick={() => window.location.reload()}>
                  Reload
                </button>
              )}
            </div>
          )}
          {/* a covered row the analysts have nothing on (e.g. just tracked, NNNN): say so, instead of a wall of dashes */}
          {covered && noAnalystCoverage(stock) && (
            <div className="mkm-lim" role="status">
              <svg className="mkm-lim-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
                <circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" />
              </svg>
              <div className="mkm-lim-txt">
                <div className="mkm-lim-t">No analyst coverage yet</div>
              </div>
            </div>
          )}
          <nav className="mkm-secnav" aria-label="Sections">
            {SECTIONS.map((x) => (
              <button key={x.id} type="button" className={sec === x.id ? "on" : ""} aria-current={sec === x.id ? "true" : undefined} onClick={() => jump(x.id)}>
                {x.l}
              </button>
            ))}
          </nav>
          {/* head line — ticker now lives in the title bar; company + price here */}
          <div className="mkm-head mkm-headD">
            {/* price + % move as one unit, first: the number the user opened the stock for */}
            <div className="mkm-pxgrp">
            {/* While a range loads, the previous figure stays (dimmed) rather than "…": the two
                widths differ — swapping them made the whole card shrink and grow back on every range click. */}
            <div className="mkm-px">{usd(price)}</div>
            <div className={`mkm-chg ${dir}${pctLoading ? " skel" : ""}`}>
              {pctLoading && rangePct == null ? "…" : rangePct == null ? "—" : `${arrow}${pct(rangePct).replace(/^[+-]/, "")}`}
            </div>
            </div>
            {/* the facts as two tiles: next earnings | extended hours (or the session) */}
            {(earnings || nextReport === null || extShown || (qmSession && sessionOf(etClock()) === qmSession)) && (
              <div className="mkm-tiles">
                {earnings && (
                  <div className="mkm-tile">
                    <div className="mkm-tile-k">
                      Next earnings
                      <Info tip={`${TIPS.earnings} ${earnings.text.split(" · ").slice(0, -1).join(", ")}.`} label="next earnings report" />
                    </div>
                    <div className="mkm-tile-v"><b>{earnings.mon} {earnings.day}</b> <span className="mkm-tile-s">· {earnings.text.split(" · ").pop()}</span></div>
                  </div>
                )}
                {nextReport === null && (
                  <div className="mkm-tile mkm-ghost">
                    <div className="mkm-tile-k">Next earnings</div>
                    <div className="mkm-tile-v">Not announced</div>
                  </div>
                )}
                {extShown && (
                  <div className="mkm-tile" title="Extended-hours trade (CNBC). Thin volume; rounded to cents.">
                    <div className="mkm-tile-k">{extShown.type === "pre" ? "Pre-market" : "After hours"}</div>
                    <div className="mkm-tile-v">
                      <b>{usd(extShown.px)}</b>{" "}
                      {extShown.pct != null && (
                        <span className={extShown.pct > 0 ? "up" : extShown.pct < 0 ? "dn" : "flat"}>{pct(extShown.pct)}</span>
                      )}
                    </div>
                  </div>
                )}
                {/* no extended-hours trade: the session, once the quote landed and only while the live
                    session still matches the fetched one, so it never misdescribes old data */}
                {!extShown && qmSession && sessionOf(etClock()) === qmSession && (
                  // mkm-ext-open: hidden on phones, where the top bar's LIVE / the 1D chart's CLOSED says it
                  <div
                    className={`mkm-tile mkm-ghost${(qmSession === "regular" && !chromeOff) || (qmSession === "closed" && range === "1D") ? " mkm-ext-open" : ""}`}
                    title={qmSession === "regular" ? undefined : `The market opens at ${openLocal()} your time`}
                  >
                    <div className="mkm-tile-k">Market</div>
                    <div className="mkm-tile-v">
                      {qmSession === "regular" && <i className="mkm-dot" aria-hidden="true" />} {GHOST_LABEL[qmSession]}
                    </div>
                  </div>
                )}
              </div>
            )}
            {/* what the company does, under the facts; tapping it scrolls down to the About
                section and opens the full description there */}
            {(tldr || desc) && (desc ? (
              <button type="button" className="mkm-tlbtn" aria-controls={`mkm-desc-${stock.t}`} onClick={() => { setDescOpen(true); jump("about"); }}>
                <span className={`mkm-tltx${!tldr ? " mkm-clamp2" : ""}`}>{tldr ?? desc}</span>
                <span className="mkm-tlmore">About <span aria-hidden="true">›</span></span>
              </button>
            ) : (
              <div className="mkm-tlbtn mkm-tlstatic"><span className="mkm-tltx">{tldr}</span></div>
            ))}
            {/* at a glance: the verdict in one line, then where the price sits in its ranges */}
            {(stock.con || upside != null || stock.ss != null || stock.ai != null) && (
              <div className="mkm-sum">
                {stock.con && (
                  <span className="mkm-sum-it">Analysts <ConsPill con={stock.con} /></span>
                )}
                {upside != null && (
                  <span className="mkm-sum-it">
                    Upside <b className={upside >= 0 ? "up" : "dn"}>{upside >= 0 ? "+" : ""}{upside.toFixed(1)}%</b>
                    {stock.pt != null && <> to <b>{usd(stock.pt)}</b></>}
                  </span>
                )}
                {stock.ss != null && <span className="mkm-sum-it">Pulse Score <Chip v={stock.ss} /></span>}
                {stock.ai != null && (
                  <span className="mkm-sum-it">AI score <span className={`pk-ai ${aiTone(stock.air)}`}>{stock.ai}</span></span>
                )}
              </div>
            )}
            <div className="mkm-ranges2">
              <RangeBar label="Today's range" lo={dayLo} hi={dayHi} px={price} />
              <RangeBar label="52-week range" tip={TIPS.range52} lo={metric?.lo52} hi={metric?.hi52} px={price} />
            </div>
          </div>

          {/* CHART pane */}
          <div className="mkm-chartpane" data-sec="chart">
            <div className="mkm-cmdline">
              <div className={`mkm-rangewrap${rangeFade.l ? " fl" : ""}${rangeFade.r ? " fr" : ""}`}>
                <div className="mkm-ranges" ref={rangesRef} onScroll={updateRangeFade}>
                  {RANGES.map((r) => (
                    <button
                      key={r}
                      className={r === range ? "on" : ""}
                      onClick={() => setRange(r)}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>
              {range === "1D" && chart?.nowLabel && (
                <span className={`mkm-sess ${chart.live ? "live" : "closed"}`}>
                  {chart.live ? (
                    <>
                      <i />
                      LIVE · {chart.nowLabel}
                    </>
                  ) : (
                    "CLOSED"
                  )}
                </span>
              )}
            </div>

            {/* scrub readout, or the closed session's day when idle — height always reserved so the chart never jumps */}
            <div className={`mkm-scrub${scrubPt || chart?.dayLabel ? " on" : ""}`} aria-live="off">
              <span className="mkm-scrub-t">{scrubPt ? scrubPt.s : chart?.dayLabel ?? " "}</span>
              <span className="mkm-scrub-p">{scrubPt ? usd(scrubPt.v) : " "}</span>
            </div>

            <div
              /* The box claims horizontal drags so they scrub the chart instead of paging the
                 track — but only once there is a chart. While it is loading or absent, the
                 gesture belongs to the swipe. */
              className={`mkm-plotbox${chartAvailable ? "" : " idle"}`}
              ref={plotRef}
              onPointerDown={onScrub}
              onPointerMove={onScrub}
              onPointerUp={clearScrub}
              onPointerCancel={clearScrub}
              onPointerLeave={clearScrub}
            >
              {seriesLoading ? (
                <div className="mkm-plot-msg mkm-skel">loading…</div>
              ) : !chartAvailable ? (
                <div className="mkm-plot-msg">chart unavailable</div>
              ) : (
                <svg
                  viewBox="0 0 600 140"
                  preserveAspectRatio="none"
                  aria-label={`${stock.t} ${range} price chart`}
                >
                  <defs>
                    <linearGradient id="mkm-fill-up" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0" style={{ stopColor: "var(--t-green)", stopOpacity: 0.18 }} />
                      <stop offset="1" style={{ stopColor: "var(--t-green)", stopOpacity: 0 }} />
                    </linearGradient>
                    <linearGradient id="mkm-fill-dn" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0" style={{ stopColor: "var(--t-red)", stopOpacity: 0.18 }} />
                      <stop offset="1" style={{ stopColor: "var(--t-red)", stopOpacity: 0 }} />
                    </linearGradient>
                  </defs>
                  {/* 1D live: shade the part of the session not yet traded */}
                  {chart!.remaining && (
                    <rect
                      className="mkm-remaining"
                      x={chart!.remaining.x}
                      y={C_PAD}
                      width={chart!.remaining.w}
                      height={CH - C_B - C_PAD}
                    />
                  )}
                  {/* gridlines: horizontal at price ticks, vertical at date ticks */}
                  {chart!.priceTicks.map((t, i) => (
                    <line key={`h${i}`} className="mkm-gridln" x1="0" y1={t.y} x2={CW - C_R} y2={t.y} />
                  ))}
                  {chart!.dateTicks.map((t, i) => (
                    <line key={`v${i}`} className="mkm-gridln" x1={t.x} y1={C_PAD} x2={t.x} y2={CH - C_B} />
                  ))}
                  {/* dashed reference line — 1D: prev close; other ranges: opening price */}
                  <line className="mkm-baseln" x1="0" y1={chart!.baseY} x2={CW - C_R} y2={chart!.baseY} />
                  {range === "1D" && chart!.nowLabel && (
                    <text className="mkm-basetag" x="2" y={chart!.baseY - 3}>
                      prev close
                    </text>
                  )}
                  <path fill={chart!.up ? "url(#mkm-fill-up)" : "url(#mkm-fill-dn)"} d={chart!.area} />
                  <path className={`mkm-chartline ${chart!.up ? "up" : "dn"}`} d={chart!.line} />
                  {chart!.live && (
                    <circle
                      className="mkm-livering"
                      cx={chart!.lastX}
                      cy={chart!.lastY}
                      r="4"
                      fill="none"
                      style={{ stroke: chart!.up ? "var(--t-green)" : "var(--t-red)" }}
                    />
                  )}
                  <circle
                    cx={chart!.lastX}
                    cy={chart!.lastY}
                    r={chart!.live ? 3.4 : 3}
                    style={{ fill: chart!.up ? "var(--t-green)" : "var(--t-red)" }}
                  />
                  {/* scrubber crosshair — vertical line + dot snapped to the nearest point */}
                  {scrubPt && (
                    <g pointerEvents="none">
                      <line className="mkm-scrubln" x1={scrubPt.x} y1={C_PAD} x2={scrubPt.x} y2={CH - C_B} />
                      <circle className="mkm-scrubdot" cx={scrubPt.x} cy={scrubPt.y} r="4" />
                    </g>
                  )}
                  {/* price labels (right gutter) */}
                  {chart!.priceTicks.map((t, i) => (
                    <text key={`pt${i}`} className="mkm-axtx" x={CW - 3} y={t.y + 3} textAnchor="end">
                      {t.label}
                    </text>
                  ))}
                  {/* date labels (bottom strip) */}
                  {chart!.dateTicks.map((t, i) => (
                    <text
                      key={`dt${i}`}
                      className={`mkm-axtx ${t.future ? "future" : ""}`}
                      x={t.x}
                      y={CH - 4}
                      textAnchor={i === 0 ? "start" : i === chart!.dateTicks.length - 1 ? "end" : "middle"}
                    >
                      {t.label}
                    </text>
                  ))}
                </svg>
              )}
            </div>
          </div>

          {/* metric matrix */}
          <div data-sec="scores" className={`mkm-matrix ${covered ? "" : trackReq === "pending" ? "uncovered pending" : "uncovered"}`}>
            <div className="mkm-cell">
              <div className="k">Price target<Info tip={TIPS.target} label="price target" /></div>
              <div className="v">{usd(stock.pt)}</div>
            </div>
            <div className="mkm-cell">
              <div className="k">Upside<Info tip={TIPS.upside} label="upside" /></div>
              <div className="v big">
                {upside == null ? "—" : (upside > 0 ? "+" : "") + upside.toLocaleString("en-US", { maximumFractionDigits: 0 }) + "%"}
              </div>
            </div>
            <div className="mkm-cell">
              <div className="k">Pulse Score<Info tip={TIPS.pulse} label="Pulse Score" /></div>
              <div className={`v${stock.ss == null ? " nr" : ""}`}>
                {stock.ss == null ? "Not rated" : stock.ss}
                {stock.ss != null && <small>/10</small>}
              </div>
            </div>
            <div className="mkm-cell">
              <div className="k">AI score<Info tip={TIPS.ai} label="AI score" /></div>
              <div className={`v${stock.ai == null ? " nr" : ""}`}>
                {stock.ai == null ? "Not rated" : stock.ai}
                {stock.ai != null && <small>/100</small>}
              </div>
            </div>
            <div className="mkm-cell">
              <div className="k">Analyst rating<Info tip={TIPS.rating} label="analyst rating" /></div>
              <div className="v">
                {stock.con ? <span className={`pill ${consClass(stock.con)}`}>{consLabel(stock.con)}</span> : "—"}
              </div>
            </div>
            <div className="mkm-cell">
              <div className="k">AI recommendation<Info tip={TIPS.aiVerdict} label="AI recommendation" /></div>
              <div className="v">
                {stock.air ? <span className={`tag ${aiTone(stock.air)}`}>{stock.air}</span> : "—"}
              </div>
            </div>
            <div className="mkm-cell">
              <div className="k">AI price target<Info tip={TIPS.aiTarget} label="AI price target" /></div>
              <div className="v">{usd(stock.aipt)}</div>
            </div>
            <div className="mkm-cell mkm-cell-live">
              <div className="k">Company value<Info tip={TIPS.mc} label="company value" /></div>
              <div className="v">{fmtMc(mktCap)}</div>
            </div>
          </div>

          {/* readout */}
          <div className="mkm-readout" data-sec="analysts">
            <div className="mkm-rp">
              <div className="mkm-rphdr">What analysts say · {totalAnalysts} analyst{totalAnalysts === 1 ? "" : "s"}<Info tip={TIPS.split} label="what analysts say" /></div>
              <div className="mkm-bhs">
                <span className="b" style={{ flex: Math.max(stock.b, 0.001) }}>
                  {stock.b || ""}
                </span>
                <span className="h" style={{ flex: Math.max(stock.h, 0.001) }}>
                  {stock.h || ""}
                </span>
                <span className="s" style={{ flex: Math.max(stock.s, 0.001) }}>
                  {stock.s || ""}
                </span>
              </div>
              <div className="mkm-dchips">
                <span className="mkm-dchip b">Buy <b>{stock.b}</b> · {Math.round(rowPct(stock.b))}%</span>
                <span className="mkm-dchip h">Hold <b>{stock.h}</b> · {Math.round(rowPct(stock.h))}%</span>
                <span className="mkm-dchip s">Sell <b>{stock.s}</b> · {Math.round(rowPct(stock.s))}%</span>
              </div>
            </div>
            {/* The whole card is the control, not just the pill — a real <button> rather
                than a clickable div, so focus and Enter/Space come from the platform. The
                pill is a <span> inside it: a button within a button is invalid. */}
            <CardTag
              className={`mkm-rp${forecasts ? " mkm-rp-open" : ""}`}
              {...(forecasts
                ? {
                    type: "button" as const,
                    "aria-haspopup": "dialog" as const,
                    "aria-label": `See all ${forecasts.length} analyst ratings`,
                    onClick: () => {
                      fcSwap.current = false;
                      setFcOpen(true);
                      onFcSticky?.(true);
                    },
                  }
                : {})}
            >
              <div className="mkm-fchdr">
                <span className="mkm-rphdr" style={{ marginBottom: 0 }}>Latest analyst ratings</span>
                {forecasts && <span className="mkm-fcpill">See all {forecasts.length} →</span>}
              </div>
              {forecasts ? (
                <div className="mkm-fclist">
                  {forecasts.slice(0, 3).map((f, i) => {
                    const up = fcUpside(f.pt);
                    return (
                      <div className="mkm-fcrow" key={i}>
                        <span className={`mkm-fcpos ${posClass(f.r)}`}>{(f.r || "—").toUpperCase()}</span>
                        <span className="mkm-fctgt">
                          {f.opt != null ? (
                            <>{fcUsd(f.opt)}<span className="arw">→</span>{fcUsd(f.pt)}</>
                          ) : (
                            fcUsd(f.pt)
                          )}
                        </span>
                        <span className={`mkm-fcup ${livePending ? "skel" : up != null && up < 0 ? "dn" : ""}`}>
                          {livePending ? "—" : up == null ? "" : pct(up)}
                        </span>
                        <span className="mkm-fcdate">{fmtFcDate(f.d)}</span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="mkm-bbna">No analyst ratings for this stock.</div>
              )}
            </CardTag>
          </div>

          {/* stats block */}
          <div className="mkm-statblock" data-sec="fund">
            <div className="mkm-rphdr">Today's trading and key numbers</div>
            <div className="mkm-kv">
              <div className="row">
                <div className="k">Open</div>
                <div className={`v ${qmLoading && quote?.o == null ? "skel" : ""}`}>{usd(quote?.o)}</div>
              </div>
              <div className="row">
                <div className="k">Day high</div>
                <div className={`v up ${qmLoading && quote?.h == null ? "skel" : ""}`}>{usd(quote?.h)}</div>
              </div>
              <div className="row">
                <div className="k">Day low</div>
                <div className={`v dn ${qmLoading && quote?.l == null ? "skel" : ""}`}>{usd(quote?.l)}</div>
              </div>
              <div className="row">
                <div className="k">Previous close<Info tip={TIPS.prevClose} label="previous close" /></div>
                <div className={`v ${qmLoading && !quote ? "skel" : ""}`}>{usd(quote?.pc)}</div>
              </div>
              <div className="row">
                <div className="k">Shares traded today</div>
                <div className={`v ${qmLoading && !quote ? "skel" : ""}`}>{fmtVol(todayVol)}</div>
              </div>
              {/* row 1 ends on Avg Vol 3M so it sits beside Volume, the number it's read against */}
              <div className="row">
                <div className="k">Avg. shares traded <span className="nw">(3 mo)<Info tip={TIPS.avgVol} label="average shares traded" /></span></div>
                <div className={`v ${qmLoading && metric?.avgVol3M == null ? "skel" : ""}`}>
                  {fmtVol(metric?.avgVol3M != null ? metric.avgVol3M * 1e6 : null)}
                </div>
              </div>
              {/* row 2: range, risk, then the three valuation cells. Skeletons are per field: a
                  seeded CNBC quote fills most at once; a gap waits for Finnhub, not "—" first. */}
              <div className="row">
                <div className="k">52-week high<Info tip={TIPS.range52} label="52-week high" /></div>
                <div className={`v ${qmLoading && metric?.hi52 == null ? "skel" : ""}`}>{usd(metric?.hi52)}</div>
              </div>
              <div className="row">
                <div className="k">52-week low</div>
                <div className={`v ${qmLoading && metric?.lo52 == null ? "skel" : ""}`}>{usd(metric?.lo52)}</div>
              </div>
              <div className="row">
                <div className="k">Volatility (beta)<Info tip={TIPS.beta} label="volatility" /></div>
                <div className={`v ${qmLoading && metric?.beta == null ? "skel" : ""}`}>
                  {metric?.beta == null ? "—" : metric.beta.toFixed(2)}
                </div>
              </div>
              {/* the three valuation cells are ONE button into the 5Y P/E history — a raised
                  card with a chevron, so it reads as something to press. Plain cells when there
                  are fewer than 4 quarters of EPS to build a history from. */}
              <PeTag
                className={`mkm-pe-open${canPe ? " on" : ""}`}
                {...(canPe ? { type: "button", onClick: () => setPeOpen(true), "aria-haspopup": "dialog", "aria-label": `P/E ${peLive == null || peLive <= 0 ? "not available" : peLive.toFixed(2)}. Open ${stock.t} 5-year P/E history` } : {})}
              >
                <div className="row">
                  <div className="k">P/E ratio</div>
                  <div className={`v ${qmLoading && peLive == null ? "skel" : ""}`}>
                    {peLive == null || peLive <= 0 ? "—" : peLive.toFixed(2)}
                  </div>
                </div>
                <div className="row">
                  <div className="k">Forward P/E</div>
                  {/* green/red vs the sector's FORWARD average — comparing it to the
                      trailing half would flatter every stock */}
                  <div
                    className={`v ${fwdPeClass} ${qmLoading && metric?.fwdPe == null ? "skel" : ""}`}
                  >
                    {metric?.fwdPe == null || metric.fwdPe <= 0 ? "—" : metric.fwdPe.toFixed(2)}
                  </div>
                </div>
                <div className="row">
                  <div className="k">Sector average P/E</div>
                  <div className="split">
                    <div>
                      <div className="n">{secAvg?.pe == null ? "—" : secAvg.pe.toFixed(2)}</div>
                      <div className="l">Today</div>
                    </div>
                    <div>
                      <div className="n">{secAvg?.fpe == null ? "—" : secAvg.fpe.toFixed(2)}</div>
                      <div className="l">Fwd</div>
                    </div>
                  </div>
                </div>
                {canPe && <span className="mkm-pe-chev" aria-hidden="true">›</span>}
              </PeTag>
            </div>
          </div>

          {/* company description: two lines until Show more (the one-line summary sits in the head) */}
          {desc && (
            <div className="mkm-about" data-sec="about">
              <div className="mkm-abouthdr">About {name}</div>
              <p
                id={`mkm-desc-${stock.t}`}
                className={`mkm-desc ${descOpen ? "" : "mkm-clamp2"}`}
                title={descOpen ? "Collapse" : "Expand"}
                onClick={() => setDescOpen((v) => !v)}
              >
                {desc}
              </p>
              <button
                type="button"
                className="mkm-more"
                aria-expanded={descOpen}
                aria-controls={`mkm-desc-${stock.t}`}
                onClick={() => setDescOpen((v) => !v)}
              >
                {descOpen ? "Show less" : "Show more"}
              </button>
            </div>
          )}

          {/* Upside / Risks */}
          <div className="mkm-bb" data-sec="bb">
            <div className="mkm-bbhdr">
              Upside and risks
              {bb?.asOf && (
                <span style={{ textTransform: "none", letterSpacing: 0, fontWeight: 400, opacity: 0.7, marginLeft: 8 }}>
                  · updated {bb.asOf}
                </span>
              )}
            </div>
            {bb ? (
              <>
                <div className="mkm-bbtabs">
                  <button
                    type="button"
                    className={bbTab === "bull" ? "on bull" : ""}
                    onClick={() => { setBbTab("bull"); setBbOpen(new Set()); }}
                  >
                    Why it could go up<span className="nw">&nbsp;·&nbsp;{bb.bull.length}</span>
                  </button>
                  <button
                    type="button"
                    className={bbTab === "bear" ? "on bear" : ""}
                    onClick={() => { setBbTab("bear"); setBbOpen(new Set()); }}
                  >
                    What could go wrong<span className="nw">&nbsp;·&nbsp;{bb.bear.length}</span>
                  </button>
                </div>
                <div className="mkm-bblist">
                  {(bbTab === "bull" ? bb.bull : bb.bear).map((p, i) => {
                    const open = bbOpen.has(i);
                    return (
                      <button
                        type="button"
                        className={`mkm-bbpt ${open ? "open" : ""}`}
                        key={i}
                        aria-expanded={open}
                        onClick={() =>
                          setBbOpen((prev) => {
                            const next = new Set(prev);
                            if (next.has(i)) next.delete(i);
                            else next.add(i);
                            return next;
                          })
                        }
                      >
                        <span className={`t ${bbTab}`}>{p.t}</span>
                        <span className="b">{boldNums(open ? p.b : firstSentence(p.b))}</span>
                        {firstSentence(p.b) !== p.b && <span className="mkm-bbtog">{open ? "Show less" : "Read more"}</span>}
                      </button>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="mkm-bbna">No upside and risk summary for this stock yet.</div>
            )}
          </div>

          {/* footer */}
          <div className="mkm-foot">
            <OpenElsewhere ticker={stock.t} onPick={setLeaving} />
          </div>
          {moreBelow && <div className="mkm-morebelow" aria-hidden="true"><span>More below ↓</span></div>}
          </>
          )}
        </div>

        {share.burst && <ShareBurst id={share.burst} onDone={share.onBurstDone} />}

        {leaving && (
          <div className="mkm-sheet-bg" onClick={() => setLeaving(null)}>
            <div className="mkm-sheet" role="alertdialog" aria-labelledby="mkm-leave-t" onClick={(e) => e.stopPropagation()}>
              <div className="mkm-sheet-t" id="mkm-leave-t">Open {stock.t} in {leaving.name}?</div>
              <div className="mkm-sheet-s">You'll leave Market Pulse.</div>
              <div className="mkm-sheet-row">
                <button type="button" className="mkm-sheet-btn ghost" autoFocus onClick={() => setLeaving(null)}>Stay</button>
                <button
                  type="button"
                  className="mkm-sheet-btn"
                  onClick={() => {
                    window.open(leaving.url(stock.t), "_blank", "noopener,noreferrer");
                    setLeaving(null);
                  }}
                >
                  Open
                </button>
              </div>
            </div>
          </div>
        )}

        {confirming && (
          <div className="mkm-sheet-bg" onClick={onConfirmDone}>
            <div className="mkm-confetti" aria-hidden="true">
              {CONFETTI.map((c, i) => <span key={i} style={c} />)}
            </div>
            <div
              className="mkm-sheet"
              role="alertdialog"
              aria-labelledby="mkm-sheet-t"
              aria-describedby="mkm-sheet-s"
              onClick={(e) => e.stopPropagation()}
            >
              <span className="mkm-sheet-ok" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 12.5l4.5 4.5L19 7.5" />
                </svg>
              </span>
              <div className="mkm-sheet-t" id="mkm-sheet-t">We’re on it</div>
              <div className="mkm-sheet-s" id="mkm-sheet-s">
                Full analyst data for {stock.t} usually arrives in 3–5 minutes. It’s on your watchlist, and we’ll notify you.
              </div>
              <button type="button" className="mkm-sheet-btn" autoFocus onClick={onConfirmDone}>
                Got it
              </button>
            </div>
          </div>
        )}
      </div>

    {/* Full analyst forecast list. Portalled to the body because the card now lives inside
        the snap track, and an overlay rendered in there would be clipped by it. */}
    {active && peOpen && (
      <PeHistory
        ticker={stock.t}
        name={stock.n || name || stock.t}
        eps={metric?.epsQ ?? NO_EPS}
        nowPe={peLive}
        peq={metric?.peQ ?? NO_EPS}
        sectorPe={secAvg?.pe ?? null}
        pending={covered && peState === "pending"}
        loadSeries={loadPeSeries}
        onClose={closePe}
      />
    )}
    {active && fcOpen && forecasts && createPortal(
      <div
        className={`mkm-scrim mkm-scrim-top${cardUp ? " mkm-under" : ""}${fcSticky ? " mkm-fc-pinned" : ""}`}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) closeFc();
        }}
        {...pageGestures}
      >
        <div
          className={`mkm-modal mkm-modal-fc${fcSwap.current ? " mkm-swap" : ""}`}
          data-burst={fcShare.burst ?? undefined}
          role="dialog"
          aria-modal="true"
          aria-label={`${stock.t} analyst ratings`}
        >
          <div className="mkm-titlebar">
            {/* opened from a notification there is no stock card under the list (bare), so the
                header raises it; opened from the card itself it is plain text */}
            {/* company name is the title; what this list is, and how many, is the small line */}
            <div className="mkm-fctitle">
              <div className="mkm-fchd">Analyst ratings · {forecasts.length}</div>
            </div>
            <div className="mkm-fcacts">
              <ShareButton what={`${stock.t} analyst forecasts`} onShare={fcShare.onShare} url={fcShare.url} sheetTitle="Send these forecasts" />
              <CloseButton what={`${stock.t} analyst forecasts`} onClose={closeFc} />
            </div>
          </div>
          {/* the stock as one card: name · sector, what it does, today's price. Opened from an alert
              there is no stock page under the list, so the card is the way in (chevron) */}
          {(() => {
            const body = (
              <>
                <div className="fs-l">
                  <div className="fs-name">
                    <span className="mkm-tkchip">{stock.t}</span>
                    <span className="fs-co">
                      {stock.n || name}
                      {(stock.sec || sector) && <span className="fs-sec"><span className="fs-dot"> · </span>{secLabel(stock.sec || sector)}</span>}
                    </span>
                  </div>
                  {tldr && <div className="fs-tl">{tldr}</div>}
                </div>
                <div className="fs-r">
                  {price != null && (
                    <div className="fs-px">
                      <b>{usd(price)}</b>
                      {dayPct != null && <span className={dayPct > 0 ? "up" : dayPct < 0 ? "dn" : ""}>{pct(dayPct)} today</span>}
                    </div>
                  )}
                  {fcFromHighlight.current && (
                    <svg className="fs-chev" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
                  )}
                </div>
              </>
            );
            return fcFromHighlight.current ? (
              <button type="button" className="fs-card fs-tap" aria-label={`Open ${stock.t} stock page`} onClick={() => setCardUp(true)}>{body}</button>
            ) : (
              <div className="fs-card">{body}</div>
            );
          })()}
          {fcShare.copyFailed && <ShareFail url={fcShare.url} />}
          <div className="mkm-scroll" ref={fcScrollRef} onScroll={onFcScroll}>
            {price != null && price > 0 && stock.pt != null && stock.pt > 0 && (
              <TargetRuler px={price} pt={stock.pt} up={upside} n={totalAnalysts} spread={fcSpread} usd={fcUsd} />
            )}
            <div className="mkm-fcfull mkm-fcfull-modal">
              <div className="mkm-fctable">
                <div className="mkm-fchead">
                  {([
                    ["d", "Date", ""],
                    ["n", "Analyst", ""],
                    ["st", "Track record", ""],
                    ["r", "Rating", ""],
                    ["pt", "Price target", "ar"],
                    ["up", "Upside", "ar"],
                  ] as const).map(([k, l, cls]) => (
                    <span key={k} className={cls}>
                      <button
                        type="button"
                        className={`mkm-fcsort${fcSort?.k === k ? " on" : ""}`}
                        aria-sort={fcSort?.k === k ? (fcSort.dir === 1 ? "ascending" : "descending") : undefined}
                        onClick={() => setFcSort((o) => ({ k, dir: o?.k === k ? (o.dir === 1 ? -1 : 1) : k === "n" || k === "r" ? 1 : -1 }))}
                      >
                        {l}
                        {fcSort?.k === k && <span aria-hidden="true">{fcSort.dir === 1 ? " ↑" : " ↓"}</span>}
                      </button>
                      {k === "st" && <Info tip={TIPS.track} label="track record" />}
                    </span>
                  ))}
                </div>
                {fcRows.map((f, i) => {
                  const up = fcUpside(f.pt);
                  const k = reviewKey(f);
                  const hot = hotKeys.has(k);
                  // the notified rows keep a thin mark after the glow, so a scrolled-to one stays findable
                  const pin = pinKeys.has(k);
                  return (
                    <div className={`mkm-fcfrow${hot ? " mkm-fchot" : ""}${pin ? " mkm-fcpin" : ""}`} key={i}>
                      <span className="mkm-fcdate">{fmtFcDate(f.d)}</span>
                      <span className="mkm-fcan">
                        <b>{f.n || "—"}</b>
                        <small>{f.f || ""}</small>
                      </span>
                      {starRow(f.st)}
                      <span className={`mkm-fcpos ${posClass(f.r)}`}>{(f.r || "—").toUpperCase()}</span>
                      <span className="mkm-fctgt">
                        {f.opt != null ? (
                          <>{fcUsd(f.opt)}<span className="arw">→</span>{fcUsd(f.pt)}</>
                        ) : (
                          fcUsd(f.pt)
                        )}
                      </span>
                      <span className={`mkm-fcup ${livePending ? "skel" : up != null && up < 0 ? "dn" : ""}`}>
                        {livePending ? "—" : up == null ? "" : pct(up)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          {fcToTop && (
            <button type="button" className="mkm-totop" aria-label="Back to top" onClick={fcGoTop}>
              <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true"><path d="M8 13V3.5M3.5 8 8 3.5 12.5 8" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"/></svg>
            </button>
          )}
          {fcShare.burst && <ShareBurst id={fcShare.burst} onDone={fcShare.onBurstDone} />}
        </div>
      </div>,
      document.body,
    )}
    </>
  );
}

/* Where the stock is today against what one analyst now expects, and what they expected before.
   A plain track with three marks; the values sit in a row under it so labels never collide. */
// All analysts at once: today's price, the average target, and how far apart the targets are.
// `up` is the same upside the stock page shows, so the two never disagree.
function TargetRuler({ px, pt, up: upPct, n, spread, usd }: {
  px: number; pt: number; up: number | null; n: number; spread: { lo: number; hi: number } | null; usd: (v: number) => string;
}) {
  const vals = [px, pt];
  const min = Math.min(...vals), max = Math.max(...vals);
  const pad = (max - min) * 0.12 || max * 0.05;
  const lo = Math.max(0, min - pad), hi = max + pad;
  const at = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  const gap = upPct ?? ((pt - px) / px) * 100;
  const up = gap >= 0;
  return (
    <div className="tr-box" role="img" aria-label={`Today ${usd(px)}, average analyst target ${usd(pt)}`}>
      <div className="tr-cap">
        <b>{n > 0 ? `All ${n} analysts` : "All analysts"}</b>
      </div>
      <div className="tr-say">
        Average target is <b className={up ? "up" : "dn"}>{Math.abs(gap).toFixed(1)}% {up ? "above" : "below"}</b> today's price
      </div>
      <div className="tr-track" aria-hidden="true">
        <span className={`tr-band ${up ? "up" : "dn"}`} style={{ left: at(Math.min(px, pt)), width: `calc(${at(Math.max(px, pt))} - ${at(Math.min(px, pt))})` }} />
        <i className="tr-m now" style={{ left: at(px) }} />
        <i className={`tr-m tgt ${up ? "up" : "dn"}`} style={{ left: at(pt) }} />
      </div>
      <div className="tr-keys">
        <span><i className="tr-m now" />Today <b>{usd(px)}</b></span>
        <span><i className={`tr-m tgt ${up ? "up" : "dn"}`} />Average target <b>{usd(pt)}</b></span>
        {spread && spread.hi > spread.lo && <span>Targets <b>{usd(spread.lo)}–{usd(spread.hi)}</b></span>}
      </div>
    </div>
  );
}

/* The shell: scrim, the ‹ › buttons, and the scroll-snap track.

   The track holds one slide per stock in the open list, so scrolling never runs out of
   runway and the scroll offset alone says which stock you are on — there is no window to
   shift and no re-centring, which is what used to make you wait a beat between swipes.
   Only the slides within one of the live one render a card; the rest are empty boxes of the
   same width, so a hard fling flies past blanks and fills in the moment it slows down.

   Everything a card shows except the chart and the live quote is already bundled, so a
   neighbour costs a render and no network. The fetch happens when you land (see `active`
   in StockCard) and is cancelled when you leave. */
const MOUNT_RADIUS = 1;
// a notification with more ratings than this opens the list plain (see the highlight effect)
const MAX_MARKED = 3;
// ponytail: module-level, one modal is open at a time. Shared by every card so the next card's
// ratings list doesn't count the rest of the same trackpad swipe as a new one.
const fcWheel = { acc: 0, last: 0, fired: false };

/* First-open coachmark. Sign-in is optional in this app and a first-time visitor usually has
   no uid, so "once" can only mean once per browser — localStorage is the only store that
   reaches the people this hint is for. A blocked or cleared store reads as "already seen":
   showing the hint twice is a nuisance, nagging someone every visit is worse. */
const COACH_KEY = "mp-swipe-coach";
const COACH_MS = 4000; // keep in step with the mkm-coach-life keyframes
function coachSeen(): boolean {
  try {
    return localStorage.getItem(COACH_KEY) === "1";
  } catch {
    return true; // private window / blocked storage — stay quiet rather than ask every time
  }
}

/* Touch screens page by swiping, so they get swipe cues instead of the ‹ › buttons (hidden by
   CSS on pointer:coarse): page dots under the card, and two small chevrons at its edges that
   fade out over the first SWIPES_RETIRE swipes — once you have swiped a few times you know.
   The count is per browser, like the coachmark; blocked storage reads as "already learned". */
const isTouch = () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
const SWIPES_KEY = "mp-swipes";
const SWIPES_RETIRE = 3;
function readSwipes(): number {
  try {
    return Number(localStorage.getItem(SWIPES_KEY)) || 0;
  } catch {
    return SWIPES_RETIRE;
  }
}

/* iOS-style page dots: at most 7, the outer two on a side shrink when the list goes on past
   them, and the current stock is a wide pill. Decorative — the count is not announced. */
const DOTS_MAX = 7;
function SwipeDots({ n, i }: { n: number; i: number }) {
  const lo = Math.max(0, Math.min(i - 3, n - DOTS_MAX));
  const hi = Math.min(n, lo + DOTS_MAX);
  const more = (d: number, k: number) => (lo > 0 && d === lo + k) || (hi < n && d === hi - 1 - k);
  return (
    <div className="mkm-dots" aria-hidden="true">
      {Array.from({ length: hi - lo }, (_, k) => {
        const d = lo + k;
        const cls = d === i ? " on" : more(d, 0) ? " s2" : more(d, 1) ? " s1" : "";
        return <span key={d} className={`mkm-pdot${cls}`} />;
      })}
    </div>
  );
}

/* Non-touch only: touch screens get the chevron pulse instead (see .mkm-pulse). A mouse cannot
   drag a scroll container, so the hint names the arrows rather than miming a swipe. The scrim
   takes no pointer events, so the arrows it points at work straight through it. */
function SwipeCoach({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="mkm-coach" role="note" aria-label="Use the arrows for the next stock">
      <div className="mkm-coach-in">
        <span className="mkm-coach-keys" aria-hidden="true"><b>‹</b><b>›</b></span>
        <small>ARROWS FOR THE NEXT STOCK</small>
        <button type="button" onClick={onDismiss}>Got it</button>
      </div>
    </div>
  );
}

export default function StockModal({
  stock, list, onIndex, onClose, isTracked, onToggleTrack, isCovered, user, onRequestTrack, confirmTicker, onConfirmDone, markOf, onMark, highlightReviews,
  openView, onViewClosed, onReviewsClosed, onReviewsUnavailable, bare,
}: StockModalProps) {
  const swipeRef = useRef<HTMLDivElement>(null);
  const [fcSticky, setFcSticky] = useState(false);
  const idx = Math.max(0, list.findIndex((s) => s.t === stock.t));
  const idxRef = useRef(idx);
  idxRef.current = idx;

  // Place the track on the open stock once. After that the scroll belongs to the user.
  const placed = useRef(false);
  useLayoutEffect(() => {
    const el = swipeRef.current;
    if (!el || placed.current) return;
    el.scrollLeft = idx * el.clientWidth;
    placed.current = true;
  }, [idx]);

  // Crossing a slide boundary is the page — no settle timer, so a continuous flick keeps up.
  const onSwipeScroll = useCallback(() => {
    const el = swipeRef.current;
    if (!el) return;
    const i = Math.round(el.scrollLeft / (el.clientWidth || 1));
    if (i !== idxRef.current && i >= 0 && i < list.length) onIndex(i);
  }, [list.length, onIndex]);

  /* The ‹ › buttons and the arrow keys scroll the same track a finger does, so every route
     between stocks animates identically. */
  const slideTo = useCallback((i: number) => {
    const el = swipeRef.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: i * el.clientWidth, behavior: reduce ? "auto" : "smooth" });
  }, []);
  // ratings list open: load the neighbours' lists now, so a swipe shows theirs in the same frame
  useEffect(() => {
    if (!fcSticky) return;
    for (const s of [list[idx - 1], list[idx + 1]]) if (s) void fetchForecasts(s.t);
  }, [fcSticky, idx, list]);
  const goPrev = idx > 0 ? () => slideTo(idx - 1) : undefined;
  const goNext = idx < list.length - 1 ? () => slideTo(idx + 1) : undefined;

  // lock body scroll while open
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Show the swipe hint on the very first modal ever opened, and only when there is somewhere
  // to swipe to. Performing the swipe counts as learning it, so a page dismisses it too.
  const [coach, setCoach] = useState(() => list.length > 1 && !coachSeen());
  const dismissCoach = useCallback(() => {
    setCoach(false);
    try {
      localStorage.setItem(COACH_KEY, "1");
    } catch {
      /* nothing to persist to; the hint simply returns next visit */
    }
  }, []);
  const [touch] = useState(isTouch);
  const [swipes, setSwipes] = useState(readSwipes);
  const shownT = useRef(stock.t);
  useEffect(() => {
    if (stock.t === shownT.current) return;
    shownT.current = stock.t; // every page counts, including back to the stock you opened on
    dismissCoach();
    setSwipes((n) => {
      if (n >= SWIPES_RETIRE) return n;
      try {
        localStorage.setItem(SWIPES_KEY, String(n + 1));
      } catch {
        /* the chevrons simply come back next visit */
      }
      return n + 1;
    });
  }, [stock.t, dismissCoach]);
  const chevAlpha = Math.max(0, 1 - swipes / SWIPES_RETIRE);

  // It bows out on its own after 4s, and any touch anywhere takes it away early. The tap
  // listener is capture-phase and passive: it dismisses without consuming the event, so the
  // press still lands on whatever was underneath — the hint never costs you a tap.
  useEffect(() => {
    if (!coach) return;
    const timer = window.setTimeout(dismissCoach, COACH_MS);
    const tap = () => dismissCoach();
    window.addEventListener("pointerdown", tap, { capture: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointerdown", tap, { capture: true });
    };
  }, [coach, dismissCoach]);

  const onBackdrop = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.target === e.currentTarget) onClose();
    },
    [onClose],
  );

  return (
    <div className={`mkm-scrim${bare ? " mkm-bare" : ""}`} onMouseDown={onBackdrop}>
      {/* On touch the first-open hint is the chevrons pulsing (mkm-pulse) rather than the coachmark. */}
      <div className={`mkm-stage${touch && list.length > 1 ? " has-dots" : ""}${touch && coach ? " mkm-pulse" : ""}`}>
        {touch && goPrev && chevAlpha > 0 && <span className="mkm-chev prev" style={{ opacity: chevAlpha }} aria-hidden="true">‹</span>}
        {touch && goNext && chevAlpha > 0 && <span className="mkm-chev next" style={{ opacity: chevAlpha }} aria-hidden="true">›</span>}
        {touch && list.length > 1 && <SwipeDots n={list.length} i={idx} />}
        {goPrev && (
          <button type="button" className="mkm-nav prev" aria-label="Previous stock" onClick={goPrev}>
            ‹
          </button>
        )}
        <div className="mkm-swipe" ref={swipeRef} onScroll={onSwipeScroll}>
          {list.map((s, i) => (
            <div className="mkm-slide" key={s.t}>
              {Math.abs(i - idx) <= MOUNT_RADIUS && (
                <StockCard
                  stock={s}
                  active={i === idx}
                  onClose={onClose}
                  tracked={isTracked(s.t)}
                  onToggleTrack={() => onToggleTrack(s.t)}
                  covered={isCovered(s.t)}
                  user={user}
                  onRequestTrack={onRequestTrack && (() => onRequestTrack(s.t))}
                  confirming={i === idx && confirmTicker === s.t}
                  onConfirmDone={onConfirmDone}
                  mark={markOf(s.t)}
                  onMark={(v) => onMark(s.t, v)}
                  onPrev={goPrev}
                  onNext={goNext}
                  highlightReviews={i === idx ? highlightReviews : null}
                  openView={i === idx ? openView : null}
                  onViewClosed={onViewClosed}
                  onReviewsClosed={i === idx ? onReviewsClosed : undefined}
                  onReviewsUnavailable={i === idx ? onReviewsUnavailable : undefined}
                  fcSticky={fcSticky}
                  onFcSticky={setFcSticky}
                />
              )}
              {coach && !touch && i === idx && <SwipeCoach onDismiss={dismissCoach} />}
            </div>
          ))}
        </div>
        {goNext && (
          <button type="button" className="mkm-nav next" aria-label="Next stock" onClick={goNext}>
            ›
          </button>
        )}
      </div>
    </div>
  );
}

// One button, like prod's: it picks the app that fits the device and says which.
// iPhone/iPad/Mac -> Apple Stocks (the universal link opens the app), Android -> Google
// Finance, anything else -> Yahoo Finance. Still goes through the "You'll leave" confirm.
function pickExternal(): (typeof EXTERNAL)[number] {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  if (/Android/i.test(ua)) return EXTERNAL.find((x) => x.name === "Google Finance")!;
  if (/iPhone|iPad|iPod|Macintosh|Mac OS X/i.test(ua)) return EXTERNAL[0];
  return EXTERNAL.find((x) => x.name === "Yahoo Finance")!;
}
function OpenElsewhere({ ticker, onPick }: { ticker: string; onPick: (x: (typeof EXTERNAL)[number]) => void }) {
  const x = pickExternal();
  return (
    <button type="button" className="mkm-yh mkm-oe1" onClick={() => onPick(x)} title={`Open ${ticker} in ${x.name}`}
            aria-label={`Open ${ticker} in ${x.name}`}>
      <i className="mkm-oe-ic" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 17l5-5 4 4 8-8M15 8h5v5" />
        </svg>
      </i>
      {x.name}
      <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
      </svg>
    </button>
  );
}

// Where the price sits between a low and a high (today's, or the past year's). Shows a
// quiet placeholder until both ends are known; off-hours zeros count as unknown.
function RangeBar({ label, tip, lo, hi, px }: { label: string; tip?: string; lo?: number | null; hi?: number | null; px: number | null }) {
  const ok = lo != null && hi != null && lo > 0 && hi > lo;
  const at = ok && px != null ? Math.max(0, Math.min(1, (px - lo!) / (hi! - lo!))) : null;
  return (
    <div className={`mkm-rg${ok ? "" : " na"}`}>
      <div className="mkm-rg-l">{label}{tip && <Info tip={tip} label={label.toLowerCase()} />}</div>
      <div className="mkm-rg-bar">{at != null && <i style={{ left: `${at * 100}%` }} />}</div>
      <div className="mkm-rg-e"><span>{ok ? usd(lo) : "—"}</span><span>{ok ? usd(hi) : "—"}</span></div>
    </div>
  );
}
