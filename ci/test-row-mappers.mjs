// Row mappers + keep-last-known merge (ci/keep.mjs: rowFromScreener, rowFromOutlook, mergeRow).
// Contract: `undefined` = "this source can't see the field -> keep prev", `null` = explicit empty.
// No network; fixtures in ci/fixtures/ are trimmed real payloads (the fixture is the truth).
// Run: node ci/test-row-mappers.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ROW_KEYS, rowFromScreener, rowFromOutlook, mergeRow, refreshedRow } from "./keep.mjs";
import { spawnSync } from "node:child_process";

// Fixtures use ci/source.mjs's neutral default key names; with the real SRC_MAP set (CI job env) re-run without it.
if (process.env.SRC_MAP || process.env.SRC_BASE) {
  const { SRC_MAP, SRC_BASE, ...env } = process.env;
  process.exit(spawnSync(process.execPath, [new URL(import.meta.url).pathname], { env, stdio: "inherit" }).status ?? 1);
}

const fx = (f) => JSON.parse(readFileSync(new URL("./fixtures/" + f, import.meta.url), "utf8"));
const S = fx("screener-items.json");
const aapl = fx("outlook-aapl.json");
const nnnn = fx("outlook-nnnn.json");

assert.equal(ROW_KEYS.length, 18);
assert.deepEqual([...ROW_KEYS], "t,n,sec,px,chg,pt,up,con,b,h,s,ss,ai,air,aipt,mc,desc,ln".split(","));

// AAPL screener item, in pull: best-analyst basis, exactly what the old inline code produced.
{
  const r = rowFromScreener(S.aapl, { inPull: true });
  assert.deepEqual(r, {
    t: "AAPL", n: "Apple", sec: "Technology",
    pt: 339.98, con: "Buy", b: 11, h: 6, s: 5, ss: 7,
    ai: 75, air: "Outperform", aipt: 381,
    desc: S.aapl.tradingInformationData.description,
    ln: null, // "Apple Inc" normalises to the display name "Apple": nothing extra to search
  });
}
// M7: `ln` = the legal company name, ONLY when it differs from the display name `n` (R3 made `n`
// the display name, so "taiwan" stopped finding TSMC). Search-only, never displayed. Not a data-loss
// field: value -> null just means the two names now agree.
{
  const tid = (o) => ({ tradingInformationData: { ticker: "TSM", ...o } });
  const r = rowFromScreener(tid({ companyDisplayName: "TSMC", companyName: "Taiwan Semiconductor Manufacturing Company Limited" }), { inPull: true });
  console.log("M7 screener TSM ->", JSON.stringify({ n: r.n, ln: r.ln }));
  assert.deepEqual([r.n, r.ln], ["TSMC", "Taiwan Semiconductor Manufacturing Company Limited"]);
  assert.equal(rowFromScreener(tid({ companyDisplayName: "Apple", companyName: "Apple Inc." }), { inPull: true }).ln, null, "suffix-only difference -> null");
  assert.equal(rowFromScreener(tid({ companyName: "Tencent Hldgs" }), { inPull: true }).ln, null, "no display name: n IS the legal name");
  assert.equal(rowFromScreener(tid({ companyDisplayName: "TSMC" }), { inPull: true }).ln, undefined, "legal name absent -> carry");
  assert.equal(rowFromScreener(tid({ companyDisplayName: "TSMC", companyName: "" }), { inPull: true }).ln, undefined, "empty legal name -> carry");
  const ap = rowFromOutlook({ models: { stocks: [{ _id: "GOOGL", company: { name: "Google", companyName: "Alphabet Inc Class A" } }] } }, "GOOGL");
  console.log("M7 outlook GOOGL ->", JSON.stringify({ n: ap.n, ln: ap.ln }));
  assert.deepEqual([ap.n, ap.ln], ["Google", "Alphabet Inc Class A"]);
  assert.equal(rowFromOutlook(aapl, "AAPL").ln, null, "AAPL fixture: Apple / Apple Inc -> null");
  assert.equal(mergeRow({ t: "TSM", ln: "Taiwan Semi" }, { t: "TSM" }).ln, "Taiwan Semi", "unknown ln carries");
  assert.equal(mergeRow({ t: "X" }, { t: "X" }).ln, null, "a pre-ln row merges to null, never undefined");
}
// D1: off-pull = all-analyst counts, but pt/up still the best target.
{
  const r = rowFromScreener(S.aapl, { inPull: false });
  assert.deepEqual([r.b, r.h, r.s, r.con], [15, 8, 6, "Buy"]);
  assert.equal(r.pt, 339.98);
}
// No coverage, in pull: explicit empty, as today.
{
  const r = rowFromScreener(S.nocov, { inPull: true });
  assert.deepEqual([r.con, r.b, r.h, r.s, r.pt], [null, 0, 0, 0, null]);
  const o = rowFromScreener(S.nocov, { inPull: false });
  assert.deepEqual([o.con, o.b, o.h, o.s, o.pt], ["Neutral", 0, 0, 0, null]); // legacy-pull parity (D1): no coverage off-pull = Neutral 0/0/0
}
// Only best is null: in pull = no fallback (as today); off pull = all-analyst counts + target.
{
  const a = rowFromScreener(S.bestnull, { inPull: true });
  assert.deepEqual([a.con, a.b, a.pt], [null, 0, null]);
  const r = rowFromScreener(S.bestnull, { inPull: false });
  assert.deepEqual([r.con, r.b, r.h, r.s], ["Buy", 1, 0, 0]);
  assert.equal(r.pt, 88);
}
// Owner decision 2026-11-19 (round 4): `outlookData: null` is the provider's answer "no AI report" ->
// the trio is written null ("—"), on both bases. Only an ABSENT key carries.
for (const inPull of [true, false]) {
  const r = rowFromScreener(S.noai, { inPull });
  console.log(`R4 screener outlookData:null inPull=${inPull} -> ai/air/aipt =`, r.ai, r.air, r.aipt);
  assert.deepEqual([r.ai, r.air, r.aipt], [null, null, null], "explicit null -> null trio");
  const m = mergeRow({ ai: 70, air: "Neutral", aipt: 5 }, r);
  assert.deepEqual([m.ai, m.air, m.aipt], [null, null, null], "and it beats the stale prev trio");
  assert.equal(m.n, "Samsung Electronics Co. Ltd."); // no display name in this item -> legal fallback
  const { outlookData, ...absent } = S.noai;
  const a = rowFromScreener(absent, { inPull });
  assert.deepEqual([a.ai, a.air, a.aipt], [undefined, undefined, undefined], "absent key -> carry");
  assert.deepEqual((({ ai, air, aipt }) => [ai, air, aipt])(mergeRow({ ai: 70, air: "Neutral", aipt: 5 }, a)), [70, "Neutral", 5]);
}
// Owner decision 2026-11-19 (R3): n is the DISPLAY name on every path. Screener:
// tradingInformationData.companyDisplayName, falling back to companyName only when it is absent/empty.
{
  const item = (d, c) => ({ tradingInformationData: { ticker: "IONQ", ...(d === "ABSENT" ? {} : { companyDisplayName: d }), companyName: c } });
  for (const inPull of [true, false]) {
    const r = rowFromScreener(item("IonQ", "Ionq, Inc."), { inPull });
    console.log(`R3 screener inPull=${inPull} -> n =`, r.n);
    assert.equal(r.n, "IonQ", "display name wins over the legal name");
    for (const d of ["ABSENT", null, ""]) assert.equal(rowFromScreener(item(d, "Ionq, Inc."), { inPull }).n, "Ionq, Inc.", `display ${JSON.stringify(d)} -> legal fallback`);
    assert.equal(rowFromScreener(item(null, null), { inPull }).n, undefined, "neither -> carry (strict field, never null)");
  }
  assert.equal(rowFromScreener(S.aapl, { inPull: false }).n, "Apple");
}
// "General" sector is unknown, not a value.
{
  assert.equal(rowFromScreener(S.general, { inPull: true }).sec, undefined);
  assert.equal(mergeRow({ sec: "Technology" }, rowFromScreener(S.general, { inPull: true })).sec, "Technology");
}
// Explicit-null Pulse Score is an answer and survives the merge.
{
  const r = rowFromScreener(S.ssnull, { inPull: true });
  assert.equal(r.ss, null);
  assert.equal(mergeRow({ ss: 7 }, r).ss, null);
}
// Missing parents -> undefined everywhere they feed (off-pull; in-pull consensus/target: see B4).
{
  const r = rowFromScreener({}, { inPull: false });
  for (const k of ROW_KEYS) assert.equal(r[k], undefined, k);
  const m = mergeRow({ t: "X", px: 9, con: "Buy", ss: 3 }, r);
  assert.deepEqual([m.t, m.px, m.con, m.ss], ["X", 9, "Buy", 3]);
  const ip = rowFromScreener({}, { inPull: true });
  for (const k of ROW_KEYS.filter((k) => !["con", "b", "h", "s", "pt", "up"].includes(k))) assert.equal(ip[k], undefined, k);
}

// outlook AAPL: counts from analystRatings.all, target from best.
{
  const r = rowFromOutlook(aapl, "AAPL");
  assert.deepEqual([r.con, r.b, r.h, r.s], ["Buy", 15, 8, 6]);
  assert.equal(r.pt, 339.98);
  assert.equal(r.ss, 7);
  assert.equal(r.n, "Apple", "R3: company.name is the display name (= T0 n 195/195), not companyName");
  assert.equal(r.sec, "Technology");
  for (const k of ["px", "chg", "mc", "up"]) assert.equal(r[k], undefined, `${k} belongs to ci/prices.mjs, never the provider`);
  assert.equal(r.ai, 75);
  assert.equal(r.air, "Outperform");
  assert.equal(typeof r.aipt, "number");
}
// outlook NNNN: no analyst coverage, no AI report.
{
  const r = rowFromOutlook(nnnn, "NNNN");
  assert.ok(r.n);
  assert.equal(r.con, "Neutral"); // legacy-pull parity (D1): no all-analyst coverage = Neutral 0/0/0
  assert.equal(r.b + r.h + r.s, 0);
  assert.equal(r.pt, null);
  assert.equal(r.ai, undefined);
  assert.equal(r.sec, undefined); // "General" is not a trusted sector
  assert.equal(r.ss, 4);
}
// Wrong ticker -> null -> merge keeps prev.
{
  assert.equal(rowFromOutlook(aapl, "MSFT"), null);
  assert.equal(rowFromOutlook({}, "AAPL"), null);
  assert.equal(mergeRow({ px: 1 }, null).px, 1);
  assert.equal(mergeRow(undefined, null), undefined);
}
// mergeRow: NaN counts as unknown; full shape, never undefined.
{
  const m = mergeRow({ px: 5 }, { px: NaN, pt: undefined, ss: null });
  assert.equal(m.px, 5);
  assert.equal(m.pt, null);
  assert.equal(m.ss, null);
  const full = mergeRow(undefined, rowFromScreener(S.noai, { inPull: true }));
  for (const k of ROW_KEYS) {
    assert.ok(k in full, "key " + k);
    assert.notEqual(full[k], undefined, k);
  }
}
// I2a — the data-loss gate's STRICT fields (n, px, mc, desc, sec) never come out of a mapper as
// null: an empty/null/"" there is "can't see it" (undefined -> carry), or every run with one such
// row would trip the gate and freeze the deploy.
{
  const STRICT = ["n", "px", "mc", "desc", "sec"];
  const prev = { t: "X", n: "X Corp", px: 9, mc: 100, desc: "d", sec: "Technology" };
  const blankItem = (v) => ({ tradingInformationData: { ticker: "X", companyName: v, lastClose: v, marketCap: v, description: v, sector: v === "" ? { name: "" } : v } });
  for (const v of [null, ""]) {
    for (const inPull of [true, false]) {
      const r = rowFromScreener(blankItem(v), { inPull });
      for (const k of STRICT) assert.equal(r[k], undefined, `screener ${k}=${JSON.stringify(v)} inPull=${inPull}`);
      const m = mergeRow(prev, r);
      for (const k of STRICT) assert.equal(m[k], prev[k], `screener merge keeps ${k}`);
    }
  }
  const blankAi = (v) => ({ models: { stocks: [{ _id: "X", company: { companyName: v, name: v, description: v, sector: v }, prices: { daily: { priceUSD: v, gain: 0.01 } }, marketCap: { daily: { marketCap: v } } }] } });
  for (const v of [null, ""]) {
    const r = rowFromOutlook(blankAi(v), "X");
    for (const k of STRICT) assert.equal(r[k], undefined, `outlook ${k}=${JSON.stringify(v)}`);
    const m = mergeRow(prev, r);
    for (const k of STRICT) assert.equal(m[k], prev[k], `outlook merge keeps ${k}`);
  }
  // a real value still lands
  const real = rowFromScreener({ tradingInformationData: { ticker: "X", companyName: "New", lastClose: 2, marketCap: 3e6, description: "nd", sector: { name: "Energy" } } }, { inPull: true });
  assert.deepEqual([real.n, real.px, real.mc, real.desc, real.sec], ["New", undefined, undefined, "nd", "Energy"]);
}
// B3 — explicit null vs absent, field by field (CLAUDE.md: an explicit provider null is data; only
// an ABSENT key carries the previous value).
{
  const prev = { t: "X", ss: 7, con: "Buy", b: 3, h: 1, s: 0, pt: 20, up: 10 };
  const ai = (s) => ({ models: { stocks: [{ _id: "X", company: { companyName: "X Corp" }, prices: { daily: { priceUSD: 5, gain: 0.01 } }, ...s }] } });
  // stockScore
  const ssNull = rowFromOutlook(ai({ stockScore: null }), "X");
  console.log("B3 outlook stockScore:null -> ss =", ssNull.ss, "| merged over ss 7 ->", mergeRow(prev, ssNull).ss);
  assert.equal(ssNull.ss, null, "stockScore: null = no Pulse Score -> ss null, not carry");
  assert.equal(mergeRow(prev, ssNull).ss, null, "and it beats the stale prev.ss");
  assert.equal(rowFromOutlook(ai({ stockScore: { value: null } }), "X").ss, null, "value: null -> null");
  assert.equal(rowFromOutlook(ai({}), "X").ss, undefined, "stockScore absent -> carry");
  assert.equal(rowFromOutlook(ai({ stockScore: { update: "2026-11-15" } }), "X").ss, undefined, "value key absent (reshaped) -> carry");
  assert.equal(rowFromOutlook(ai({ stockScore: { value: 9 } }), "X").ss, 9);
  // analystRatings
  const arNull = rowFromOutlook(ai({ analystRatings: null }), "X");
  assert.deepEqual([arNull.con, arNull.b, arNull.h, arNull.s, arNull.pt], ["Neutral", 0, 0, 0, null], "analystRatings: null = no coverage (D1 legacy-pull parity), not carry");
  const arAbsent = rowFromOutlook(ai({}), "X");
  assert.deepEqual([arAbsent.con, arAbsent.b, arAbsent.pt], [undefined, undefined, undefined], "analystRatings absent -> carry");
  const allAbsent = rowFromOutlook(ai({ analystRatings: { best: { priceTarget: { value: 30, upside: 0.5 } } } }), "X");
  assert.deepEqual([allAbsent.con, allAbsent.b, allAbsent.h, allAbsent.s], [undefined, undefined, undefined, undefined], "all absent (reshaped) -> counts carry, not 'no coverage'");
  assert.equal(allAbsent.pt, 30, "the best target still lands");
  const bothAbsent = rowFromOutlook(ai({ analystRatings: {} }), "X");
  assert.deepEqual([bothAbsent.con, bothAbsent.pt], [undefined, undefined], "best and all absent -> carry");
  // R3: company.name (display) first, companyName only when name is absent/empty; neither -> carry
  const nm = (c) => rowFromOutlook(ai({ company: c }), "X").n;
  assert.equal(nm({ name: "IonQ", companyName: "Ionq, Inc." }), "IonQ");
  for (const v of [undefined, null, ""]) assert.equal(nm({ name: v, companyName: "Ionq, Inc." }), "Ionq, Inc.", `name ${JSON.stringify(v)} -> companyName`);
  assert.equal(nm({ name: null, companyName: null }), undefined, "neither -> carry");
  // AI trio (owner decision round 4): report: null -> null trio; report absent -> carry
  const repNull = rowFromOutlook(ai({ report: null }), "X");
  console.log("R4 outlook report:null -> ai/air/aipt =", repNull.ai, repNull.air, repNull.aipt);
  assert.deepEqual([repNull.ai, repNull.air, repNull.aipt], [null, null, null], "report: null = no AI report -> null trio");
  assert.deepEqual((({ ai, air, aipt }) => [ai, air, aipt])(mergeRow({ ai: 70, air: "Neutral", aipt: 5 }, repNull)), [null, null, null]);
  const repAbs = rowFromOutlook(ai({}), "X");
  assert.deepEqual([repAbs.ai, repAbs.air, repAbs.aipt], [undefined, undefined, undefined], "report absent -> carry");
  // a null-filled peer stub is not a row (else stockScore/analystRatings null would wipe ss/consensus)
  assert.equal(rowFromOutlook({ models: { stocks: [{ _id: "X", company: null, analystRatings: null, stockScore: null, prices: null, report: null, marketCap: null }] } }, "X"), null, "stub only -> no row -> prev kept");

  // screener: scoreData
  const sc = (e) => ({ tradingInformationData: { ticker: "X" }, essentialData: e });
  for (const inPull of [true, false]) {
    const r = rowFromScreener(sc({ scoreData: null }), { inPull });
    console.log(`B3 screener scoreData:null inPull=${inPull} -> ss =`, r.ss);
    assert.equal(r.ss, null, "scoreData: null = no Pulse Score (old in-pull wrote null)");
    assert.equal(rowFromScreener(sc({}), { inPull }).ss, undefined, "absent -> carry");
    assert.equal(rowFromScreener(sc({ scoreData: {} }), { inPull }).ss, undefined, "score key absent (reshaped) -> carry");
    assert.equal(rowFromScreener(sc({ scoreData: { score: null } }), { inPull }).ss, null);
  }
}
// B4 — in-pull basis is best-analysts only, no fallback (D1). The old in-pull mapper (c242d0cc4
// ci/refresh-data-ci.mjs: `bc = e.bestAnalystsConsensusData || {}`, `bpt = e.bestPriceTargetData || {}`,
// row built fresh, no prev merge) wrote con null, b/h/s 0, pt/up null whether the best objects were
// null OR absent. Carrying prev there mixed in an off-pull row's all-analyst counts.
{
  const prev = { t: "X", con: "StrongBuy", b: 30, h: 2, s: 0, pt: 99, up: 40 }; // all-analyst basis from an off-pull run
  const item = (e) => ({ tradingInformationData: { ticker: "X" }, ...(e === "omit" ? {} : { essentialData: e }) });
  const all = { analystsConsensusData: { analystConsensus: { name: "Buy" }, distribution: { buy: 9, hold: 1, sell: 0 } }, priceTargetData: { convertedPriceTarget: 50, upside: 0.2 } };
  for (const [label, e] of [["best keys absent", { ...all }], ["best keys null", { ...all, bestAnalystsConsensusData: null, bestPriceTargetData: null }], ["essential data absent", "omit"], ["essential data null", null]]) {
    const m = mergeRow(prev, rowFromScreener(item(e), { inPull: true }));
    console.log(`B4 in-pull, ${label} ->`, JSON.stringify([m.con, m.b, m.h, m.s, m.pt]));
    assert.deepEqual([m.con, m.b, m.h, m.s, m.pt], [null, 0, 0, 0, null], `in-pull ${label}: old empty basis, never prev's all-analyst counts`);
  }
  // off-pull keeps carry-on-absent (D1 all-analyst basis, best->all fallback)
  const off = mergeRow(prev, rowFromScreener(item({}), { inPull: false }));
  assert.deepEqual([off.con, off.b, off.pt], ["StrongBuy", 30, 99], "off-pull, keys absent -> carry");
}
// R1 (e2e) — VRCA: the provider sends the best-target OBJECT with a null value. Off-pull / outlook rows
// fall back to the all-analyst target (D1 "best falling back to all"); in-pull rows never fall back.
{
  const e = { analystsConsensusData: { analystConsensus: { name: "Buy" }, distribution: { buy: 3, hold: 0, sell: 0 } },
    bestPriceTargetData: { convertedPriceTarget: null, upside: null }, priceTargetData: { convertedPriceTarget: 13.67, upside: 2.8418 } };
  const item = { tradingInformationData: { ticker: "VRCA", lastClose: 3.56 }, essentialData: e };
  const off = rowFromScreener(item, { inPull: false });
  console.log("R1 VRCA off-pull pt ->", off.pt);
  assert.equal(off.pt, 13.67, "off-pull: empty best target -> all-analyst target");
  const inp = rowFromScreener(item, { inPull: true });
  assert.equal(inp.pt, null, "in-pull: no fallback (D1)");
  // both empty -> explicit null (data), not carry
  const both = rowFromScreener({ ...item, essentialData: { ...e, priceTargetData: { convertedPriceTarget: null, upside: null } } }, { inPull: false });
  assert.equal(both.pt, null);
  // best has a value -> best wins over all
  const bw = rowFromScreener({ ...item, essentialData: { ...e, bestPriceTargetData: { convertedPriceTarget: 20, upside: 4.618 } } }, { inPull: false });
  assert.equal(bw.pt, 20);
  // outlook payload: analystRatings.best.priceTarget { value: null } -> all's target
  const ap = (ar) => rowFromOutlook({ models: { stocks: [{ _id: "VRCA", company: { name: "Vera" }, analystRatings: ar }] } }, "VRCA");
  const a1 = ap({ best: { priceTarget: { value: null, upside: null } }, all: { enumId: 5, buy: 3, hold: 0, sell: 0, priceTarget: { value: 13.67, upside: 2.8418 } } });
  console.log("R1 VRCA outlook pt ->", a1.pt);
  assert.equal(a1.pt, 13.67, "outlook: empty best target -> all-analyst target");
  const a2 = ap({ best: { priceTarget: null }, all: { enumId: 5, buy: 3, hold: 0, sell: 0, priceTarget: { value: 13.67, upside: 2.8418 } } });
  assert.equal(a2.pt, 13.67, "outlook: best.priceTarget null -> all");
  const a3 = ap({ best: { priceTarget: { value: 20, upside: 4.618 } }, all: { enumId: 5, priceTarget: { value: 13.67, upside: 2.8418 } } });
  assert.equal(a3.pt, 20, "outlook: best wins when it has a value");
}
// Reshaped or empty targets: pt is written null; both target keys absent -> pt carries. (`up` always
// follows pt in ci/prices.mjs — ci/test-prices.mjs — so it can never sit next to a "—" target.)
{
  const ap = (ar) => mergeRow({ t: "X", pt: 20 }, rowFromOutlook({ models: { stocks: [{ _id: "X", company: { name: "X Co" }, analystRatings: ar }] } }, "X")).pt;
  const all = { enumId: 5, buy: 1, hold: 0, sell: 0 };
  assert.equal(ap({ best: { priceTarget: { value: null } }, all }), null, "best value null, all has no priceTarget");
  assert.equal(ap({ best: { priceTarget: null }, all: { ...all, priceTarget: { value: null } } }), null, "best priceTarget null, all value null");
  assert.equal(ap({ best: { priceTarget: {} }, all }), null, "best value key absent");
  assert.equal(ap({ best: { priceTarget: 7 }, all }), null, "best priceTarget a scalar (reshaped)");
  assert.equal(ap({}), 20, "best and all keys both absent -> pt carries");
}
// M1: a backfill source with no row for the ticker is NOT a refresh. mergeRow(prev, null) returns prev
// (truthy .t), so the refresh scripts counted "no row in payload" as fromPayload, hid real carries,
// and the carried>30% health rule could never fire on a reshaped outlook payload.
{
  const prev = { t: "KPTI", n: "Karyopharm", px: 1 };
  assert.equal(refreshedRow(prev, rowFromOutlook({ models: { stocks: [] } }, "KPTI")), null, "ticker not in models.stocks -> null (carry)");
  assert.equal(refreshedRow(prev, rowFromOutlook({ models: {} }, "KPTI")), null, "reshaped models -> null (carry)");
  assert.equal(refreshedRow(prev, null), null);
  assert.equal(refreshedRow(prev, rowFromScreener({}, { inPull: false })), null, "an item with no ticker is no row either");
  const r = refreshedRow(prev, { t: "KPTI", px: 2 });
  assert.deepEqual([r.t, r.n, r.px], ["KPTI", "Karyopharm", 2], "a real row merges over prev as before");
  for (const p of ["ci/refresh-data-ci.mjs", "scripts/refresh-data.mjs"]) {
    const src = readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
    const raw = src.match(/mergeRow\([^;\n]*rowFrom(Outlook|Screener)\([^;\n]*inPull: false|mergeRow\([^;\n]*rowFromOutlook/g) || [];
    console.log(`M1 ${p}: backfill rows via refreshedRow=${(src.match(/refreshedRow\(/g) || []).length}, raw mergeRow=${raw.length}`);
    assert.equal(raw.length, 0, `${p}: backfill rows must go through refreshedRow, not mergeRow`);
    assert((src.match(/refreshedRow\(/g) || []).length >= 2, `${p}: universe + payload paths use refreshedRow`);
  }
}
console.log("row-mappers OK");
