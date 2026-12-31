// Company profile for stocks.json: display name, legal name and sector, plus a first description for a
// new ticker. None of them is read from the provider (ci/keep.mjs leaves n/ln/sec/desc undefined, so
// mergeRow carries the saved value).
//   n     saved names never change; a new ticker gets CNBC's (ci/prices.mjs), else FinanceDatabase's, else the SEC's
//   ln    the SEC's name for the ticker, only when it differs from n (search only)
//   sec   FinanceDatabase (github.com/JerBouma/FinanceDatabase, MIT), joined by ticker and CIK
//   desc  only a blank one is filled here, with FinanceDatabase's summary; ci/company-profile.mjs
//         writes the ones from annual filings
// Used by refresh-data-ci.mjs, scripts/refresh-data.mjs and track-requests.mjs, after applyPrices.
//
//   src/data/profiles.json  { T: { sec, fd, src, desc, form, acc, filed, seen, checked } }   CI only, never bundled
//     fd = day last joined with FinanceDatabase; the rest belongs to ci/company-profile.mjs
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { normName } from "./backfill-plan.mjs";
import { secCompany } from "./sec-reports.mjs";
import { health } from "./src-fetch.mjs";

export const PROFILES = "src/data/profiles.json";
export const FD_SRC = "financedatabase";
const FD_URL = "https://raw.githubusercontent.com/JerBouma/FinanceDatabase/main/compression/equities.bz2";
const DAY = 864e5;
// The file is ~20 MB, so it is fetched only when a ticker needs it: never joined, a blank field (at most
// once a day), or last joined a month ago. A fetch re-joins every row.
const FD_MAX_AGE = 30 * DAY;

// FinanceDatabase's sectors (GICS) -> the app's names (APP_SECTORS in ci/keep.mjs)
export const FD_SECTORS = {
  "Communication Services": "CommunicationServices", "Consumer Discretionary": "ConsumerCyclical", "Consumer Staples": "ConsumerDefensive",
  Energy: "Energy", Financials: "Financial", "Health Care": "Healthcare", Industrials: "Industrials",
  "Information Technology": "Technology", Materials: "BasicMaterials", "Real Estate": "RealEstate", Utilities: "Utilities",
};

// FinanceDatabase has these wrong (an ethanol maker as Technology, a film streamer as ConsumerCyclical)
export const SECTOR_FIX = { AMTX: "BasicMaterials", CNVS: "CommunicationServices" };

const LEGAL = /[\s,]+(?:inc|incorporated|corp|corporation|co|company|ltd|limited|public limited company|plc|llc|l\.?p|s\.?a|n\.?v|ag|se|a\/s|(?:sponsored )?adr|class [a-c]|common stock)\.?$/i;
/** "The Goldman Sachs Group, Inc." -> "Goldman Sachs Group": the form the saved names have. */
export function displayName(raw) {
  let s = String(raw ?? "").replace(/\s+/g, " ").trim();
  for (let prev; prev !== s; ) { prev = s; s = s.replace(LEGAL, "").replace(/(?:[\s,]+(?:&|and)|,)$/i, ""); }
  return s.replace(/^the\s+(?=\S)/i, "") || null;
}

/** The legal name, or null when it is the display name with a legal suffix ("Apple" / "Apple Inc."). */
export const legalName = (legal, n) => (normName(legal) === normName(n) ? null : legal);

/** CSV text -> one array per record (quoted fields may hold commas, newlines and ""). */
export function* csvRows(s) {
  let row = [];
  for (let i = 0; i < s.length; ) {
    let v = "";
    if (s[i] === '"') {
      for (let j = i + 1; ; ) {
        const k = s.indexOf('"', j);
        if (k < 0) throw new Error("unterminated quote");
        v += s.slice(j, k);
        if (s[k + 1] !== '"') { i = k + 1; break; }
        v += '"'; j = k + 2;
      }
    } else { const m = i; while (i < s.length && s[i] !== "," && s[i] !== "\n") i++; v = s.slice(m, i).replace(/\r$/, ""); }
    row.push(v);
    if (s[i] === ",") { i++; if (i < s.length && s[i] !== "\n") continue; row.push(""); }
    while (i < s.length && s[i] !== "\n") i++;
    i++;
    yield row; row = [];
  }
}

/** CSV + [{t, cik}] -> Map<t, {sec, name, desc}>. By US symbol; when both CIKs are known and differ the
 *  symbol belongs to another company now, so the CIK decides. It also finds a renamed ticker (KPTI -> KPTIQ). */
export function joinDb(csv, want) {
  const it = csvRows(csv);
  const head = it.next().value ?? [];
  const at = Object.fromEntries(["symbol", "name", "summary", "sector", "cik"].map((k) => [k, head.indexOf(k)]));
  if (Object.values(at).includes(-1)) throw new Error("FinanceDatabase columns changed");
  const sym = (t) => t.replace(/[./]/g, "-");
  const syms = new Set(want.map((w) => sym(w.t))), ciks = new Set(want.map((w) => Number(w.cik)).filter(Boolean));
  const bySym = new Map(), byCik = new Map();
  for (const r of it) {
    const s = r[at.symbol], cik = Number(r[at.cik]);
    if (s.includes(".")) continue; // a foreign listing
    const e = { cik, sec: FD_SECTORS[r[at.sector]] ?? null, name: r[at.name] || null, desc: r[at.summary]?.trim() || null };
    if (syms.has(s)) bySym.set(s, e);
    if (ciks.has(cik) && !(byCik.get(cik)?.sec && byCik.get(cik).desc)) byCik.set(cik, e);
  }
  const out = new Map();
  for (const w of want) {
    const cik = Number(w.cik);
    let e = bySym.get(sym(w.t));
    if (e && cik && e.cik && e.cik !== cik) e = undefined;
    e ??= byCik.get(cik);
    if (e) out.set(w.t, { sec: e.sec, name: e.name, desc: e.desc });
  }
  return out;
}

/** Download FinanceDatabase's US rows for `want`. bzip2 is on macOS and the Actions runners; Node has no decoder. */
export async function financeDb(want) {
  const r = await fetch(FD_URL, { signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const csv = execFileSync("bzip2", ["-dc"], { input: Buffer.from(await r.arrayBuffer()), maxBuffer: 1 << 30, timeout: 60_000 });
  if (csv.length < 20e6) throw new Error(`only ${csv.length} bytes`); // ~110 MB: a stub must not be stamped as joined
  return joinDb(csv.toString("utf8"), want);
}

export const readProfiles = (file = PROFILES) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch (e) { if (e.code === "ENOENT") return {}; throw e; } };
export const writeProfiles = (p, file = PROFILES) => writeFileSync(file, JSON.stringify(p, null, 1) + "\n");

/** n / ln / sec on every row, in place, and desc where it is blank. A source that fails or lacks the
 *  ticker leaves the saved value; nothing here can turn a value into null (except `ln`, which may be). */
export async function applyProfiles(rows, { file = PROFILES, company = secCompany, loadDb = financeDb, now = Date.now() } = {}) {
  let profiles;
  // a damaged file must not cost the whole refresh (stocks.json is written after this); left as it is, git has the good one
  try { profiles = readProfiles(file); } catch (e) { health(`${file} is unreadable (${e.message}): names and sectors carried`); return { changed: [], left: [] }; }
  const co = new Map();
  let secOk = true;
  try { for (const r of rows) { const c = await company(r.t); if (c) co.set(r.t, c); } } catch (e) { secOk = false; console.log(`  profiles: SEC names failed (${e.message}), carried`); }

  const blank = (r) => r.n == null || r.sec == null || r.desc == null;
  const due = rows.filter((r) => !(now - Date.parse(profiles[r.t]?.fd) < (blank(r) ? DAY : FD_MAX_AGE)));
  let db = new Map();
  // without the SEC's CIKs a reused symbol would join another company's row: next run instead
  if (due.length && !secOk) console.log("  profiles: FinanceDatabase skipped without the SEC, sectors carried");
  else if (due.length) {
    try {
      db = await loadDb(rows.map((r) => ({ t: r.t, cik: co.get(r.t)?.cik })));
      for (const r of rows) (profiles[r.t] ??= {}).fd = new Date(now).toISOString().slice(0, 10);
    } catch (e) { console.log(`  profiles: FinanceDatabase failed (${e.message}), sectors carried`); }
  }

  const changed = [];
  for (const r of rows) {
    const hit = db.get(r.t), legal = co.get(r.t)?.name;
    r.n ??= displayName(hit?.name) ?? displayName(legal);
    if (legal) r.ln = legalName(legal, r.n);
    if (hit?.sec) profiles[r.t].sec = hit.sec;
    const sec = SECTOR_FIX[r.t] ?? profiles[r.t]?.sec;
    if (sec && sec !== r.sec) { if (r.sec) changed.push(`${r.t} ${r.sec} -> ${sec}`); r.sec = sec; }
    if (r.desc == null && hit?.desc) {
      r.desc = hit.desc;
      if (!profiles[r.t].desc) Object.assign(profiles[r.t], { src: FD_SRC, desc: hit.desc }); // never over a filing's paragraph
    }
  }
  writeProfiles(profiles, file);
  const left = rows.filter(blank).map((r) => r.t);
  if (changed.length) console.log(`  sector changes: ${changed.join(", ")}`);
  console.log(`profiles: ${co.size}/${rows.length} on SEC, FinanceDatabase ${due.length ? `joined ${db.size}/${rows.length}` : "not needed"}, ${changed.length} sector changes, ${left.length} rows still missing a field${left.length ? ` (${left.slice(0, 20).join(",")})` : ""}`);
  if (left.length && due.length && !db.size) health(`profiles: ${secOk ? "FinanceDatabase" : "SEC"} unavailable, ${left.length} row(s) missing a name, sector or description`);
  return { changed, left };
}
