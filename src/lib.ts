import type { Col, Stock, View, ViewId } from "./types";
import seenData from "./data/seen.json";
import themesData from "./data/themes.json";

export const VIEWS: Record<ViewId, View> = {
  analyst: {
    title: 'Analyst <span class="em">Top</span>',
    dek: "The Street's highest-conviction calls — every name, price target and rating, ranked by upside to the top-analyst consensus target.",
    tab: "Analyst Top Stocks", sub: "Biggest gap to analysts' target", sort: "up", dir: -1, hl: "up",
  },
  smart: {
    title: 'Top <span class="em">Pulse Score</span>',
    dek: "Ranked by Pulse Score — an 8-factor quant model blending analysts, hedge funds, insiders, news and technicals into a 1–10 score.",
    tab: "Best Pulse Score", sub: "Our 1–10 score, highest first", sort: "ss", dir: -1, hl: "ss",
  },
  ai: {
    title: 'AI Outlook <span class="em">Top</span>',
    dek: "Ranked by the AI Outlook — a model scoring financials, earnings calls and momentum from 0–100, with its own rating and target.",
    tab: "Top AI picks", sub: "AI rating 0–100, highest first", sort: "ai", dir: -1, hl: "ai",
  },
};

// ⓘ texts, written for someone who has never read a stock screen (owner-approved glossary,
// docs/superpowers/specs/2026-12-12-ux-copy-overhaul.md). One place so the table, the modal
// and the filters say the same thing.
export const TIPS = {
  price: "Latest trade price. Updates live while the market is open.",
  today: "How much the price moved since the previous close.",
  rating: "What most Wall Street analysts recommend. The bar shows how many say buy, hold or sell.",
  target: "The average price analysts expect in 12 months.",
  upside: "How much the stock would rise if it reached the analysts' target.",
  pulse: "A 1–10 score combining 8 signals: analysts, hedge funds, company insiders, news and price trends. 10 is best.",
  ai: "An AI model's 0–100 rating of the company's financials, earnings calls and momentum.",
  aiVerdict: "Whether the AI expects the stock to do better than the market (Outperform), about the same (Neutral) or worse (Underperform).",
  prevClose: "The price when the market last closed. After a weekend or holiday that is the last trading day.",
  aiTarget: "The price the AI model expects in 12 months.",
  sector: "The industry the company belongs to.",
  mc: "Market cap: share price × number of shares. Shows how big the company is.",
  size: "Small = $300M+, Mid = $2B+, Large = $10B+ in company value.",
  updated: "We refresh the data every 3 hours.",
  added: "When the stock joined our lists, or got its latest analyst review.",
  changes: "Either an analyst published a new rating or price target, or the stock joined one of our lists (and why).",
  yours: "Your own 👍 or 👎 on the stock. Only you see it, and you can filter the table by it.",
  crown: "The strongest picks: analysts rate them Strong Buy, the Pulse Score is a perfect 10, and the AI score is in the top 10% of all stocks.",
  tabAnalyst: "Stocks with the biggest gap between today's price and the analysts' target.",
  tabPulse: "Stocks ranked by Pulse Score, highest first.",
  tabAi: "Stocks ranked by the AI score, highest first.",
  mood: "How nervous or confident investors are right now, from 0 (extreme fear) to 100 (extreme greed).",
  split: "How many analysts say buy, hold or sell.",
  avgVol: "Average shares traded per day over 3 months. A day well above average often means news.",
  range52: "The highest and lowest price in the past year.",
  beta: "1 = moves with the market. Above 1 = swings more, below 1 = calmer.",
  pe: "Price ÷ yearly profit per share. Lower can mean cheaper. Blank when the company isn't profitable.",
  fpe: "Price ÷ next year's expected profit per share.",
  sectorPe: "The typical P/E in this industry, for comparison.",
  track: "How accurate this analyst's past calls were, 1 to 5 stars.",
  earnings: "When the company publishes its quarterly results. The stock often moves sharply around this date.",
} as const;

export const COLS: Col[] = [
  { k: "_tk", l: "Stock", cls: "l", sortable: false },
  { k: "px", l: "Price", sortable: true, tip: TIPS.price },
  { k: "chg", l: "Today", sortable: true, tip: TIPS.today },
  { k: "con", l: "Analyst rating", cls: "l", sortable: true, tip: TIPS.rating },
  { k: "pt", l: "Price target", sortable: true, tip: TIPS.target },
  { k: "up", l: "Upside", sortable: true, tip: TIPS.upside },
  { k: "ss", l: "Pulse Score", sortable: true, tip: TIPS.pulse },
  { k: "ai", l: "AI score", cls: "l", sortable: true, tip: TIPS.ai },
  { k: "sec", l: "Sector", cls: "sec l", sortable: true, tip: TIPS.sector },
  { k: "mc", l: "Company value", sortable: true, tip: TIPS.mc },
  { k: "_mk", l: "Yours", cls: "mk c", sortable: false, tip: TIPS.yours }, // your 👍/👎, last data column
  { k: "_go", l: "", cls: "go", sortable: false }, // "Details ›" on row hover
];

// Every date in the app reads in English, month first ("Sep 16, 2026"), whatever the device
// language is: following the device put Hebrew month names inside an English UI.
export const DATE_LOCALE = "en-US";
/** "Sep 16, 2026" */
export const fmtLongDate = (d: Date): string => d.toLocaleDateString(DATE_LOCALE, { month: "short", day: "numeric", year: "numeric" });

export const fmtMc = (m: number | null): string =>
  m == null ? "—" : m >= 1e6 ? "$" + (m / 1e6).toFixed(2) + "T" : m >= 1e3 ? "$" + (m / 1e3).toFixed(1) + "B" : "$" + Math.round(m) + "M";

// Sub-cent quotes get 4dp, matching what the pipeline now STORES (ci/keep.mjs `rndPx`).
// A flat 2dp here rendered a real $0.0034 delisting-track penny stock as "$0.00" — the
// storage fix alone was invisible to the reader, which is the only place it matters.
// Guarded by src/fmtPx.check.ts.
export const fmtPx = (v: number | null): string =>
  v == null ? "—" : "$" + (v >= 100 ? v.toFixed(0) : pxDp(v));
// Decimals for a dollar amount below $100: cents normally, 4dp under a cent so a sub-penny
// quote is not annihilated. Exported because StockModal formats 14 more prices (headline,
// chart axis, targets, OHLC, 52w range, forecast rows) through its own local helpers — they
// need the same rule, and a second private copy of it is how "$0.00" survived the first fix.
export const pxDp = (v: number): string => (v >= 0.01 || v <= -0.01 ? v.toFixed(2) : v.toFixed(4));

// A missing consensus gets NO rating class — it must not fall through to "h" and
// paint as a real Hold. Callers render the neutral "—" placeholder instead (ConsPill).
export function consClass(c: string | null | undefined): string {
  if (c == null || c === "") return "";
  c = c.toLowerCase();
  if (c.includes("strongbuy")) return "sb";
  if (c.includes("strongsell")) return "ss";
  if (c.includes("buy")) return "b";
  if (c.includes("sell")) return "s";
  return "h";
}

/** "CommunicationServices" -> "Communication Services" (the feed sends sectors camel-cased). */
export const secLabel = (s: string | null | undefined): string => (s || "").replace(/([a-z])([A-Z])/g, "$1 $2");

export function consLabel(c: string | null | undefined): string {
  return (c || "—").replace(/([a-z])([A-Z])/g, "$1 $2");
}

// v in 0..max -> red->amber->green
export function scoreColor(v: number | null, max: number): string | null {
  if (v == null) return null;
  const t = Math.max(0, Math.min(1, v / max));
  const h = 4 + t * 128; // 4(red) .. 132(green)
  return `hsl(${h} 64% 37%)`;
}

export interface FilterState {
  q: string;
  sectors: string[]; // included sectors (empty = all)
  sectorsExc: string[]; // excluded sectors: a row in any of these is dropped
  consensuses: string[]; // included consensus ratings (empty = all)
  consensusesExc: string[]; // excluded consensus ratings
  cap: number;
}

// Themes (ci/classify-themes.mjs): AI-classified groups that cut across sectors, offered as extra
// Sector options. A theme with no members yet (backfill still running) is not offered at all.
const THEMES: Record<string, Set<string>> = Object.fromEntries(
  Object.entries(themesData as Record<string, string[]>).map(([k, v]) => [k, new Set(v)]),
);
export const themeNames = Object.keys(THEMES).filter((k) => THEMES[k].size > 0);
/** A sector-filter option matches its real sector, or a theme the company was classified into. */
export const inSector = (s: Stock, name: string): boolean => s.sec === name || !!THEMES[name]?.has(s.t);

/** Ticker, display name, or legal name (`ln`, search-only: "taiwan" finds TSMC) contains `q`.
 *  The one name-search rule, shared by the table filter and the header search box. */
export function nameMatches(s: Stock, q: string): boolean {
  const lc = q.toLowerCase();
  return [s.t, s.n, s.ln].some((x) => (x || "").toLowerCase().includes(lc));
}

export function passes(s: Stock, state: FilterState): boolean {
  if (state.q && !nameMatches(s, state.q)) return false;
  if (state.sectors.length && !state.sectors.some((n) => inSector(s, n))) return false;
  if (state.sectorsExc.some((n) => inSector(s, n))) return false;
  if (state.cap && (s.mc == null || s.mc < state.cap)) return false;
  // Consensus is a membership test over KNOWN ratings only: a row whose rating the feed
  // omitted (con null/"") is KEPT, not dropped, so it can't blink out of the table for a
  // refresh cycle. Its cell renders "—", so it never reads as a match for the selection.
  if (state.consensuses.length && s.con != null && s.con !== "" && !state.consensuses.includes(s.con)) return false;
  if (s.con && state.consensusesExc.includes(s.con)) return false;
  return true;
}

// ---- recently-added tracking ---------------------------------------------
// first-seen dates: "baseline" = present before we started tracking; a date =
// the day the ticker first appeared in the screener. Backfilled from git
// history, maintained by the refresh scripts. "New" = added within the window.
export interface SeenEntry {
  d: string; // first-seen: ISO timestamp (or legacy "YYYY-MM-DD"), or "baseline" (present before tracking)
  ss?: number | null; // Pulse Score at first sighting (baseline for the Changes column)
  ai?: number | null; // AI score at first sighting
  con?: string | null; // consensus at first sighting
  l?: string[]; // which ranking(s) it entered on: "u" upside, "s" Pulse Score, "m" market cap
  // Written by the refresh scripts on every run but previously undeclared — the same
  // "type lies about the data" class as `con: string` did. Declared so a reader can see
  // they exist; both are pipeline bookkeeping and nothing in the UI should render them.
  ls?: string; // last seen in the dynamic screener pull (ISO). FROZEN while a ticker is off-pull.
  ea?: string; // last enrich attempt (ISO) — drives the AI/chg refresh rotation, see ci/refresh-data-ci.mjs
  ba?: string; // last off-pull backfill attempt (universe/outlook, ISO) — drives the keep-set rotation, same reason
}
// human labels for the entry lists (l)
export const LIST_LABEL: Record<string, string> = { u: "Analyst", s: "Pulse Score", a: "AI Top" };
const SEEN = seenData as Record<string, SeenEntry>;
export const NEW_WINDOW_DAYS = 30;

export function addedInfo(t: string): { date: string; daysAgo: number; hoursAgo: number } | null {
  const d = SEEN[t]?.d;
  if (!d || d === "baseline") return null;
  // d is either a date "YYYY-MM-DD" (legacy) or a full ISO timestamp (stamped since we track time)
  const ms = Date.now() - new Date(d.includes("T") ? d : d + "T00:00:00").getTime();
  const days = Math.floor(ms / 86400000);
  if (days < 0 || days > NEW_WINDOW_DAYS) return null;
  return { date: d.slice(0, 10), daysAgo: days, hoursAgo: Math.floor(ms / 3600000) };
}
export const isNew = (t: string): boolean => addedInfo(t) != null;
// within 2 days we show hours (24–48h as "1d Nh"); older names fall back to whole days
export const agoLabel = (days: number, hours: number): string => {
  if (days >= 2) return `${days}d ago`;
  if (days === 1) {
    const h = hours - 24;
    return h <= 0 ? "1d ago" : `1d ${h}h ago`;
  }
  return hours <= 0 ? "just now" : `${hours}h ago`;
};
// baseline metrics captured when the ticker first appeared (for the Changes column)
export const firstSeen = (t: string): SeenEntry | null => SEEN[t] ?? null;

// A metric APPEARING or DISAPPEARING is a real change. The New Arrivals change row used to
// require both sides non-null, so a stock losing its Pulse Score / AI score showed nothing —
// silently, exactly when it mattered. "—" marks the missing side and the direction is null,
// because up/down against an absent value is meaningless. Two nulls, or an equal pair, is no
// change. Guarded by src/metricChange.check.ts.
export function metricChange(o: number | null | undefined, n: number | null | undefined):
  { o: string; n: string; dir: "up" | "down" | null } | null {
  const a = o ?? null;
  const b = n ?? null;
  if (a === b) return null; // includes both-null
  return {
    o: a == null ? "—" : String(a),
    n: b == null ? "—" : String(b),
    dir: a == null || b == null ? null : b > a ? "up" : "down",
  };
}

export function sortRows(rows: Stock[], sort: keyof Stock, dir: number): Stock[] {
  return [...rows].sort((a, b) => {
    // Consensus sorts on the analyst mix, not the rating string: desc = most buys,
    // then fewest holds, then fewest sells. asc mirrors all three. Never reads `con`,
    // so a null rating can't throw or skew the ordering key.
    // It does NOT follow that an unrated row sorts last: `con` and the b/h/s
    // distribution are independent fields, so a row can have con: null with a real,
    // non-zero mix (refresh-data-ci.mjs reads the consensus label and distribution
    // separately; keep.mjs can miss CON_NAME while still copying nB/nH/nS). Such a
    // row sorts by its real mix and displays "—" — deliberate, since the analyst
    // counts are genuine data even when the label is missing. Don't "fix" this to
    // compare the rating string.
    if (sort === "con") return dir * (a.b - b.b || b.h - a.h || b.s - a.s);
    const x = a[sort];
    const y = b[sort];
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    if (typeof x === "string") return dir * x.localeCompare(y as string);
    return dir * ((x as number) - (y as number));
  });
}

// A ticker with no snapshot row (off-universe search, or a watched stock CI hasn't backfilled
// yet): the UI shows live price/chart and "—" for the ranking metrics.
export const stubStock = (t: string): Stock => ({
  t, n: "", sec: "", px: null, chg: null, pt: null, up: null, con: "",
  b: 0, h: 0, s: 0, ss: null, ai: null, air: null, aipt: null, mc: null, desc: null,
});
