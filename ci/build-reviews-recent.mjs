// Build public/reviews-recent.json — the newest analyst review per ticker whose date is
// within RECENT_DAYS — by reading the already-scraped public/forecasts/<T>.json files.
// New Arrivals loads this one small file instead of fetching hundreds of forecast files.
// `keys`: every review of that ticker in the window, for the push Worker (worker/push.js): a second
// firm's rating from the same day can sort below one the user has already seen.
// `c`: the company's name (src/data/stocks.json), so a phone alert can lead with it.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { reviewKey } from "../src/reviewAlerts.ts";

const DIR = "public/forecasts";
const OUT = "public/reviews-recent.json";
const RECENT_DAYS = Number(process.env.RECENT_DAYS || 7);
const cutoff = new Date(Date.now() - RECENT_DAYS * 864e5).toISOString().slice(0, 10); // "YYYY-MM-DD"

// a stock missing from the list (one added by "Track this stock") just has no name
const names = new Map();
try {
  for (const s of JSON.parse(readFileSync("src/data/stocks.json", "utf8"))) if (s?.t && s.n) names.set(s.t, s.n);
} catch { /* no list: alerts fall back to the ticker alone */ }

const items = [];
for (const file of readdirSync(DIR)) {
  if (!file.endsWith(".json")) continue;
  const t = file.slice(0, -5);
  let arr;
  try {
    arr = JSON.parse(readFileSync(`${DIR}/${file}`, "utf8"));
  } catch {
    continue;
  }
  if (!Array.isArray(arr) || !arr.length) continue;
  const r0 = arr[0]; // forecasts are stored newest-first
  if (!r0 || !r0.d || r0.d < cutoff) continue; // string compare is valid for YYYY-MM-DD
  // fields match reviewAlerts.reviewKey (n|f|d|r|pt) so the modal can highlight this exact row
  items.push({ t, c: names.get(t) ?? null, n: r0.n ?? null, f: r0.f ?? null, r: r0.r ?? null, pt: r0.pt ?? null, opt: r0.opt ?? null, d: r0.d, keys: arr.filter((r) => r?.d >= cutoff).map(reviewKey) });
}
items.sort((a, b) => (b.d || "").localeCompare(a.d || ""));
writeFileSync(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), days: RECENT_DAYS, items }));
console.log(`reviews-recent: ${items.length} ticker(s) with a review since ${cutoff}`);
