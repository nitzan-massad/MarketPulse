// Historic trailing P/E for the stock modal's "P/E history" overlay.
//
// Inputs, all already fetched elsewhere: 5Y weekly closes, split-adjusted only — CNBC's, via the
// Worker's /bars?range=PE live or ci/cache/pe in CI (worker/bars.js splitOnlyCloses; Twelve
// Data's 5Y series only as the fallback) — and two Finnhub series from the same
// /stock/metric?metric=all response the modal already makes: `series.quarterly.eps` and
// `series.quarterly.peTTM`.
//
// Per quarter we settle ONE trailing-12-month EPS in the price's currency, then every week's
// P/E is that week's close / the newest quarter's TTM that had been REPORTED by then:
//   - US filers: the sum of 4 consecutive quarters of EPS. Exact, and split-adjusted on both
//     sides (verified on NVDA/AVGO/WMT/CMG across their splits).
//   - Foreign filers report EPS in home currency per ordinary share (TSM: TWD, ~5x off; ASND
//     EUR, ~18% off). Finnhub's own quarterly peTTM is in the listing's currency, so for them
//     TTM = quarter-end close / peTTM — per quarter, so FX drift is followed too.
//   - No EPS series at all (banks: BAC) -> the same implied TTM from peTTM.
// Shared by ci/scrape-pe.mjs (imported directly) and the app's live fallback, so they cannot drift.

export interface EpsPoint {
  d: string; // quarter end, YYYY-MM-DD
  v: number; // EPS for that quarter (or, for a peTTM series, the P/E at that quarter end)
}
export interface PePoint {
  d: string;
  v: number | null; // null = gap: no positive TTM earnings, or not meaningful (see PE_MAX)
  loss?: true; // the gap is because trailing earnings were <= 0 — the chart marks it "Unprofitable"
  high?: true; // the gap is because the P/E was above PE_MAX — the chart marks it "Over 1000×"
}

const DAY = 864e5;
/** Quarters are dated by period END but published weeks later. Using the end date leaked each
 *  quarter ~1 month early (AVGO's chart jumped 62x -> 129x six weeks before the report). */
export const REPORT_LAG_DAYS = 35;
/** No new quarter for this long after it would have been reported: stopped reporting. */
const STALE_DAYS = 200;
/** Adjacent quarter ends further apart than this are not consecutive quarters (a data hole,
 *  or a half-year filer whose 6-month figure would be summed as if it were 3). */
const MAX_QUARTER_GAP_DAYS = 120;
/** Not meaningful: beyond these a P/E says more about a one-off than about valuation (CRIS hit
 *  0.04x from a one-off gain; earnings a hair above zero make 10,000x+). Shown as a gap.
 *  This was 200 once, which hid real, sustained valuations (a stock at 244x for two years drew
 *  no line at all, and its median/range came from the years before). 200-1000x is now a value,
 *  and the chart's scale grows to fit it.
 *  ponytail: fixed bounds; a per-stock percentile clip if these ever hide something real. */
export const PE_MAX = 1000;
export const PE_MIN = 3; // loss-makers with a one-off gain otherwise chart a "median" of 2-3x
/** US filers' summed-EPS P/E sits within ~5% of Finnhub's; beyond this it is a currency gap. */
const CURRENCY_TOLERANCE = 0.07;

const days = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) / DAY;

/** A Finnhub quarterly series (`eps`, `peTTM`) -> oldest-first points. Malformed rows dropped. */
export function parseEps(raw: unknown): EpsPoint[] {
  if (!Array.isArray(raw)) return [];
  const pts = raw
    .map((p) => ({ d: String((p as { period?: unknown }).period ?? ""), v: Number((p as { v?: unknown }).v) }))
    .filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.d) && Number.isFinite(p.v))
    .sort((a, b) => (a.d < b.d ? -1 : 1));
  // Finnhub sometimes lists one quarter twice, under its fiscal AND calendar end (CAVA:
  // 2025-12-28 and 2025-12-31). Summed as two quarters that made CAVA's TTM ~4x too big.
  // Two "quarters" under 60 days apart are one: keep the later.
  const out: EpsPoint[] = [];
  for (const p of pts) {
    if (out.length && days(p.d, out[out.length - 1].d) < 60) out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}

/** Sum of eps[i-3..i] when those are 4 consecutive quarters, else null. */
export function ttmSum(eps: EpsPoint[], i: number): number | null {
  if (i < 3) return null;
  let sum = eps[i].v;
  for (let k = i; k > i - 3; k--) {
    if (days(eps[k].d, eps[k - 1].d) > MAX_QUARTER_GAP_DAYS) return null;
    sum += eps[k - 1].v;
  }
  return sum;
}

/** The last weekly close ON OR BEFORE `d`. Twelve Data stamps a weekly bar with its Monday
 *  but the close is that Friday's, so the bar only counts once Monday + 4 days <= d. Taking
 *  the bar that merely STARTS by `d` paired BAC's 2025-03-31 (a Monday) quarter with the
 *  4 April post-tariff close and knocked its implied EPS ~15%: a +21% P/E step from nothing. */
export function closeAt(stamps: string[], closes: number[], d: string): number | null {
  for (let i = stamps.length - 1; i >= 0; i--) {
    const fri = days(d, stamps[i].slice(0, 10)) - 4; // days from that bar's Friday to d
    if (fri < 0) continue;
    return fri <= 10 && Number.isFinite(closes[i]) ? closes[i] : null;
  }
  return null;
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** One TTM EPS per quarter end, in the price's currency (see the header for the rules). */
const SPLIT_FACTORS = [2, 3, 4, 5, 8, 10, 15, 20, 25, 30, 40, 50, 100];

/** Finnhub sometimes leaves EPS from before a stock split unadjusted (ORLY 15:1 in 2025: 11.41
 *  then 0.63) while prices ARE adjusted, so TTMs straddling the split come out ~15x off. A
 *  quarter-to-quarter EPS drop where the pre-split TTM is a common split factor times Finnhub's
 *  own (adjusted) TTM for that same quarter is a split: earlier quarters are divided by it. A real
 *  earnings collapse has no such factor between the two, so it is left alone. */
export function adjustSplits(eps: EpsPoint[], implied: Map<string, number>): EpsPoint[] {
  const out = eps.map((p) => ({ ...p }));
  for (let k = out.length - 1; k > 0; k--) {
    const a = out[k - 1].v, b = out[k].v;
    if (!(a > 0 && b > 0) || a / b < 1.8) continue;
    // the split factor = pre-split TTM / Finnhub's adjusted TTM for that same quarter (exact,
    // unlike a/b, which also carries that quarter's real earnings change)
    const raw = ttmSum(out, k - 1);
    const adj = implied.get(out[k - 1].d);
    if (raw == null || adj == null || !(raw > 0)) continue; // no evidence: leave it
    const ratio = raw / adj;
    const f = SPLIT_FACTORS.reduce((best, x) => (Math.abs(Math.log(x / ratio)) < Math.abs(Math.log(best / ratio)) ? x : best));
    if (Math.abs(Math.log(f / ratio)) > Math.log(1.35)) continue; // not near a split factor: a real collapse
    for (let i = 0; i < k; i++) out[i].v /= f;
  }
  return out;
}

export function quarterTtm(epsRaw: EpsPoint[], peq: EpsPoint[], stamps: string[], closes: number[]): EpsPoint[] {
  const implied = new Map<string, number>();
  for (const p of peq) {
    const c = p.v > 0 ? closeAt(stamps, closes, p.d) : null;
    if (c != null) implied.set(p.d, c / p.v);
  }
  const eps = adjustSplits(epsRaw, implied);
  const sums = new Map<string, number>();
  eps.forEach((p, i) => {
    const s = ttmSum(eps, i);
    if (s != null) sums.set(p.d, s);
  });
  // how far the summed EPS sits from the listing-currency one: ~1 for US filers
  const ratios: number[] = [];
  for (const [d, s] of sums) {
    const im = implied.get(d);
    if (im != null && s > 0) ratios.push(im / s);
  }
  const r = ratios.length ? median(ratios) : 1;
  const foreign = Math.abs(r - 1) > CURRENCY_TOLERANCE;

  const out: EpsPoint[] = [];
  for (const d of [...new Set([...sums.keys(), ...implied.keys()])].sort()) {
    const s = sums.get(d);
    const im = implied.get(d);
    // a loss quarter has no positive peTTM, so `im` is absent and the (negative) sum carries it.
    // A non-positive sum while Finnhub's own TTM is positive is a bad EPS row on our side:
    // Finnhub's figure wins.
    let v = !foreign && s != null && !(s <= 0 && im != null) ? s : im != null ? im : s != null ? s * r : null;
    // A foreign filer's implied TTM that is way off its own currency-adjusted sum is one bad
    // Finnhub peTTM row (ONON Q3-24: 209x), not a currency gap: the adjusted sum wins.
    if (foreign && im != null && s != null && s > 0 && (im / (s * r) > 1.5 || (s * r) / im > 1.5)) v = s * r;
    if (v != null) out.push({ d, v });
  }
  return out;
}

/** Weekly P/E. Stamps may carry a time; only the date is used.
 *  `reports` maps a quarter end to the day its results were announced (SEC filings, see
 *  ci/sec-reports.mjs), matched within a week to absorb 52/53-week fiscal calendars. A quarter
 *  with no known date falls back to the REPORT_LAG_DAYS guess. */
export function peSeries(
  stamps: string[], closes: number[], eps: EpsPoint[], peq: EpsPoint[] = [], reports: Record<string, string> = {},
): PePoint[] {
  const q = quarterTtm(eps, peq, stamps, closes);
  const keys = Object.keys(reports);
  const reportOf = (d: string) => {
    const k = keys.find((r) => Math.abs(days(r, d)) <= 7);
    const at = k ? reports[k] : undefined;
    return at && at > d && days(at, d) < 200 ? at : undefined;
  };
  const eff = q.map((x) => reportOf(x.d));
  const effective = (k: number, fri: string) => (eff[k] ? fri >= eff[k]! : days(fri, q[k].d) >= REPORT_LAG_DAYS);
  let j = -1;
  // A price that halves or doubles in one week while no new quarter lands is a corporate action
  // (CTVA's spin-off: 78.52 -> 11.92) that the old per-share EPS doesn't reflect. Blank the
  // weeks from that break until the next quarter is reported, instead of charting a fake collapse.
  let brokenAt = -2;
  return stamps.map((s, i) => {
    const d = s.slice(0, 10);
    // the bar is stamped Monday but closes Friday: judge "reported yet?" at the close
    const fri = new Date(Date.parse(d) + 4 * DAY).toISOString().slice(0, 10);
    const before = j;
    while (j + 1 < q.length && effective(j + 1, fri)) j++;
    if (j !== before) brokenAt = -2;
    else if (i > 0 && closes[i - 1] > 0 && (closes[i] / closes[i - 1] < 0.5 || closes[i] / closes[i - 1] > 2)) brokenAt = j;
    if (j < 0 || days(fri, q[j].d) > REPORT_LAG_DAYS + STALE_DAYS || brokenAt === j) return { d, v: null };
    const ttm = q[j].v;
    if (ttm <= 0) return { d, v: null, loss: true };
    const pe = Number.isFinite(closes[i]) ? closes[i] / ttm : null;
    if (pe != null && pe > PE_MAX) return { d, v: null, high: true };
    return { d, v: pe != null && pe >= PE_MIN ? pe : null };
  });
}

/** The points within the last `years` of the series (by the newest date). */
export function lastYears(pts: PePoint[], years: number): PePoint[] {
  if (!pts.length) return pts;
  const end = Date.parse(pts[pts.length - 1].d);
  return pts.filter((p) => end - Date.parse(p.d) <= years * 365.25 * DAY);
}

const quantile = (sorted: number[], f: number) => {
  const k = f * (sorted.length - 1), i = Math.floor(k);
  return sorted[i] + ((sorted[i + 1] ?? sorted[i]) - sorted[i]) * (k - i);
};

/** Low / medium / high for this stock: the edges that split its own weeks into three equal parts. */
export interface PeLevels { lo: number; hi: number }
export function peLevels(pts: PePoint[]): PeLevels | null {
  const v = pts.map((p) => p.v).filter((x): x is number => x != null).sort((a, b) => a - b);
  if (v.length < 2) return null;
  return { lo: quantile(v, 1 / 3), hi: quantile(v, 2 / 3) };
}

export type PeRange = "1Y" | "2Y" | "5Y";
/** One column of the chart: a calendar period and what its weeks say. */
export interface PeColumn {
  label: string; // "2025", "Q1", "Jan–Feb"
  year: string;
  state: "ok" | "loss" | "high" | "none"; // loss / over PE_MAX / no figure for most of the period
  v: number | null; // the period's median P/E
  lo: number | null;
  hi: number | null;
}
const PAIRS = ["Jan–Feb", "Mar–Apr", "May–Jun", "Jul–Aug", "Sep–Oct", "Nov–Dec"];
// months per column, columns shown: 5 years, 8 quarters, 6 two-month periods
const COLS: Record<PeRange, [number, number]> = { "5Y": [12, 5], "2Y": [3, 8], "1Y": [2, 6] };

const slotOf = (d: string, months: number) => Math.floor((+d.slice(0, 4) * 12 + +d.slice(5, 7) - 1) / months);
const firstSlot = (pts: PePoint[], range: PeRange) => {
  const [months, count] = COLS[range];
  return Math.max(slotOf(pts[0].d, months), slotOf(pts[pts.length - 1].d, months) - count + 1);
};

/** The typical (median) P/E over exactly the weeks the columns of this range cover. A median,
 *  not an average: a few weeks near PE_MAX pulled MRK's 5Y average to 79x while every year sat
 *  between 13x and 66x, so an average line floated above all the columns. */
export function peStats(pts: PePoint[], range: PeRange): { med: number } | null {
  if (!pts.length) return null;
  const from = firstSlot(pts, range), [months] = COLS[range];
  const v = pts.filter((p) => slotOf(p.d, months) >= from).map((p) => p.v).filter((x): x is number => x != null).sort((a, b) => a - b);
  return v.length ? { med: quantile(v, 0.5) } : null;
}

/** Enough real P/E weeks (half a year) to call today low / medium / high and draw a typical
 *  line. A chart can still exist with fewer (hasPeHistory counts "over 1000x" weeks too), but
 *  SPRY's 20 scattered weeks drew three zones and a 566x average over five loss years. */
export const MIN_PE_WEEKS = 26;
export const enoughPe = (pts: PePoint[]): boolean => pts.filter((p) => p.v != null).length >= MIN_PE_WEEKS;

/** Whole calendar periods, oldest first, ending with the one in progress. A period with
 *  no weeks in the middle of the series stays as "none", so time never skips. */
export function peColumns(pts: PePoint[], range: PeRange): PeColumn[] {
  if (!pts.length) return [];
  const [months] = COLS[range];
  const slot = (d: string) => slotOf(d, months);
  const last = slot(pts[pts.length - 1].d);
  const out: PeColumn[] = [];
  for (let k = firstSlot(pts, range); k <= last; k++) {
    const wk = pts.filter((p) => slot(p.d) === k);
    const v = wk.map((p) => p.v).filter((x): x is number => x != null).sort((a, b) => a - b);
    const loss = wk.filter((p) => p.loss).length, high = wk.filter((p) => p.high).length;
    // whichever covers the most weeks speaks for the period; a tie goes to the real numbers
    const top = Math.max(v.length, loss, high);
    const state = !top ? "none" : v.length === top ? "ok" : loss === top ? "loss" : "high";
    const year = Math.floor((k * months) / 12), part = k % (12 / months);
    out.push({
      label: months === 12 ? String(year) : months === 3 ? `Q${part + 1}` : PAIRS[part],
      year: String(year),
      state,
      v: state === "ok" ? quantile(v, 0.5) : null,
      lo: state === "ok" ? v[0] : null,
      hi: state === "ok" ? v[v.length - 1] : null,
    });
  }
  return out;
}

/** Worth a chart: at least half a year of weeks with a P/E (counting "over 200x" weeks, so a
 *  richly valued grower like DDOG still gets one). */
export const hasPeHistory = (pts: PePoint[]): boolean => pts.filter((p) => p.v != null || p.high).length >= 26;
