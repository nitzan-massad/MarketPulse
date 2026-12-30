// Ticker changes upstream does NOT redirect (it answers "not covered" for the old symbol), so the row
// would be carried unrefreshed for a year. Runs in site.yml before the data-loss snapshot; a no-op once applied.
// The row and its seen.json entry move to the new symbol. Per-ticker files are deleted, not moved: a
// move to OTC often comes with a reverse split (ACH -> ACCH), and the scrapers fetch a missing file first.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// old symbol -> [company name as listed in stocks.json, new symbol or null to stop listing it]. The name
// must match too: exchanges reuse symbols, and the next company called ACH must not be renamed or dropped.
export const CHANGES = {
  ACH: ["Accendra Health", "ACCH"], // delisted from NYSE, now OTC
  SST: ["System1", "SSTO"], // moved to OTC
  INV: ["Innventure", "INVVQ"], // chapter 11, now OTC
  NXTC: ["NextCure", null], // merged into another company
  VRNS: ["Varonis Systems", null], // bought for cash, off Nasdaq 2026-12-28
  RPID: ["Rapid Micro Biosystems", null], // bought for cash, off Nasdaq 2026-12-09
};

/** Pure: rows + seen with the changes applied, and the old symbols that were changed. */
export function applyChanges(rows, seen, changes) {
  const have = new Set(rows.map((r) => r.t));
  const hit = rows.filter((r) => changes[r.t]?.[0] === r.n).map((r) => r.t);
  const out = { hit, rows: [], seen: { ...seen } };
  for (const r of rows) {
    if (!hit.includes(r.t)) { out.rows.push(r); continue; }
    const to = changes[r.t][1];
    // price targets are per share: null, or a pre-split one is carried when upstream has none
    if (to && !have.has(to)) out.rows.push({ ...r, t: to, pt: null, up: null, aipt: null });
    if (to && seen[r.t]) out.seen[to] ??= seen[r.t];
    delete out.seen[r.t];
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const STOCKS = "src/data/stocks.json", SEEN = "src/data/seen.json", INDEXES = ["public/forecasts/_asOf.json", "public/pe/_asOf.json"];
  const read = (p) => JSON.parse(readFileSync(p, "utf8"));
  const { hit, rows, seen } = applyChanges(read(STOCKS), read(SEEN), CHANGES);
  if (hit.length) {
    writeFileSync(STOCKS, JSON.stringify(rows));
    writeFileSync(SEEN, JSON.stringify(seen));
    for (const t of hit) for (const d of ["public/forecasts", "public/bullbear", "public/pe", "ci/cache/pe"]) rmSync(`${d}/${t}.json`, { force: true });
    for (const p of INDEXES) {
      const raw = readFileSync(p, "utf8"), j = JSON.parse(raw);
      for (const t of hit) delete j[t];
      writeFileSync(p, p.includes("forecasts") ? JSON.stringify(j, null, 1) : JSON.stringify(j) + "\n");
    }
  }
  console.log(`ticker changes applied: ${hit.map((t) => `${t} -> ${CHANGES[t][1] ?? "dropped"}`).join(", ") || "none"}`);
}
