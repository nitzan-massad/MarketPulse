// A one-line TL;DR of what each company does, shown in bold above its description in the stock
// modal (StockModal "About"). Same shape as ci/classify-themes.mjs: each company is asked once, by
// the same free AI provider the posts use, and asked again only when its name or description
// changes (the hash). MAX_CALLS bounds a run, so the first backfill spreads over a few runs.
//
//   src/data/company-tldrs.json   { T: [hash, "Designs the chips that …"] }   read by the app
//
// A line that fails `sanitizeTldr` is not stored, so the company is asked again next run and the
// modal shows no TL;DR meanwhile — never a bad line.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { makeProvider } from "./provider.mjs";
import { isExhausted } from "./cf-budget.mjs";
import { hashOf } from "./classify-themes.mjs";

const STOCKS = "src/data/stocks.json";
const OUT = "src/data/company-tldrs.json";
const MAX_CALLS = Number(process.env.TLDR_MAX_CALLS || 50);
const MIN_WORDS = 6;
const MAX_WORDS = 18;
const MAX_CHARS = 110;

/** Words that turn "what it does" into a stock claim. Narrower than company-descriptor.mjs's list
 *  on purpose: "loss" / "gain" are real business words here (weight-loss drugs, hearing-loss). */
const CLAIM_RE =
  /\b(upside|downside|buy|sell|rating|price target|target price|undervalued|overvalued|bullish|bearish|analysts?|outperform\w*|underperform\w*|stock|shares)\b/i;

/** The model's raw reply -> one clean line, or null. Bare numbers ("2024", "$5B", "40%") are
 *  rejected (the model would be inventing them); digits inside a word (5G, 3D) are fine. */
export function sanitizeTldr(raw) {
  let s = String(raw ?? "").trim().replace(/^\W*(tl;?dr|tldr)\s*:?\s*/i, "");
  s = s.replace(/^["'“”‘’*]+|["'“”‘’*]+$/g, "").trim();
  if (!s || /[\n\r]/.test(s)) return null;
  if (/[$%]/.test(s) || /\b\d[\d,.]*\b/.test(s.replace(/\btype [12]\b/gi, "")) || CLAIM_RE.test(s)) return null;
  if (/[.!?]\s+\S/.test(s)) return null; // a second sentence
  const words = s.split(/\s+/).length;
  if (words < MIN_WORDS || words > MAX_WORDS || s.length > MAX_CHARS) return null;
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

/** Companies that need a TL;DR: none yet, or the name/description changed. No description = skip. */
export function needsTldr(stocks, saved = {}) {
  return stocks.filter((s) => s.desc && saved[s.t]?.[0] !== hashOf(s));
}

export const SYSTEM =
  "You write a one-line TL;DR of what a public company does, for people who have never heard of it. " +
  "10 to 14 plain words, one sentence, starting with a verb (e.g. \"Designs the chips that power most AI data centres.\"). " +
  "Use what you know about the company plus the description given. Do not name the company or its ticker. " +
  "No numbers, no dollar or percent signs, nothing about its stock, valuation, analysts or performance. " +
  "Reply with the sentence only.";

export const promptFor = (s) => `Company: ${s.n}\nDescription: ${String(s.desc).slice(0, 1200)}`;

if (import.meta.url === `file://${process.argv[1]}`) {
  const stocks = JSON.parse(readFileSync(STOCKS, "utf8"));
  const saved = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : {};
  const ask = makeProvider();
  let calls = 0;
  // ONLY=T1,T2 (track-requests.yml): just the stocks that run fetched
  const only = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;
  for (const s of needsTldr(only ? stocks.filter((r) => only.has(r.t)) : stocks, saved)) {
    if (calls >= MAX_CALLS || isExhausted()) {
      console.log(`tldr: stopped at ${calls} calls — the rest are asked next run`);
      break;
    }
    calls++;
    const [text] = await ask({ system: SYSTEM, prompt: promptFor(s), temperature: 0 });
    if (text === undefined) continue; // the call failed (budget spent, network): not a reject, asked again next run
    const line = sanitizeTldr(text);
    // a reject is stored as null: temperature 0 would give the same reply every run, so it is only
    // asked again when the name or description changes. Either way the old line goes.
    saved[s.t] = [hashOf(s), line];
    if (!line) console.log(`tldr: ${s.t} rejected ${JSON.stringify(text)} — asked again when its description changes`);
  }
  // ponytail: rows that left the snapshot are kept (tiny), so a ticker that comes back costs nothing.
  writeFileSync(OUT, JSON.stringify(saved, null, 1) + "\n");
  console.log(`tldr: ${calls} asked, ${needsTldr(stocks, saved).length} still to ask, ${Object.keys(saved).length} stored`);
}
