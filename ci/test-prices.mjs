// ci/prices.mjs: CNBC first, Finnhub for the few it lacks, else carry; `up` always follows pt and px.
// No network. Run: node ci/test-prices.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyPrices, FINNHUB_MAX, pricesHealth, upside } from "./prices.mjs";

const cn = (symbol, last, change_pct, mktcapView, o = {}) => ({ symbol, code: 0, realTime: "true", currencyCode: "USD", last, change: "0.10", change_pct, mktcapView, ...o });
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const quotes = (rows) => json({ FormattedQuoteResult: { FormattedQuote: rows } });
const opts = (fetchImpl, o = {}) => ({ fetchImpl, finnhubKey: "k", sleep: async () => {}, ...o });
const row = (t, o = {}) => ({ t, px: 10, chg: 1, mc: 100, pt: 20, up: 999, ...o });

assert.equal(upside(15, 10), 50);
assert.equal(upside(339.98, 351.91), -3.4);
for (const [pt, px] of [[null, 10], [undefined, 10], [15, null], [15, 0]]) assert.equal(upside(pt, px), null, `${pt}/${px}`);

// CNBC price lands, sub-dollar keeps 4dp, class shares map to the dotted form, a delayed quote counts
{
  const rows = [...["AAA", "PNY", "BRK-B", "OTC"].map((t) => row(t, { mc: null })), row("NOPT", { pt: null })];
  const calls = [];
  const r = await applyPrices(rows, opts(async (u) => {
    calls.push(u);
    return quotes([cn("AAA", "1,250.555", "+2.345%", "5.02T"), cn("PNY", "0.0341", "UNCH", "890.4K"), cn("BRK.B", "500", "-1%", "1T"),
      cn("OTC", "0.45", "-3%", "9M", { realTime: "false" }), cn("NOPT", "5", "1%", "")]);
  }));
  assert.equal(calls.length, 1, "Finnhub is not asked when CNBC has every symbol");
  assert.deepEqual([rows[0].px, rows[0].chg, rows[0].mc], [1250.56, 2.35, 5020000]);
  assert.deepEqual([rows[1].px, rows[1].chg, rows[1].mc], [0.0341, 0, 1]);
  assert.equal(rows[2].px, 500);
  assert.equal(rows[3].px, 0.45);
  assert.deepEqual([rows[4].up, rows[4].mc], [null, 100], "no target -> no upside; a blank market cap keeps the row's");
  for (const x of rows) assert.equal(x.up, upside(x.pt, x.px), `${x.t}: up follows pt and px`);
  assert.deepEqual([r.cnbc, r.finnhub, r.carried], [5, 0, []]);
}
// a reverse split: the price is right, the day change is not one
{
  const rows = [row("SPL", { px: 0.185 })];
  await applyPrices(rows, opts(async () => quotes([cn("SPL", "7.39", "+3,961.54%", "1M")])));
  assert.deepEqual([rows[0].px, rows[0].chg], [7.39, null]);
}
// not on CNBC -> Finnhub; unknown there too -> last-known values stay, up still follows a new target
{
  const rows = [row("FHB"), row("DEAD", { pt: 30 })];
  const r = await applyPrices(rows, opts(async (u) => {
    if (u.includes("cnbc")) return quotes([{ symbol: "FHB", code: 1 }]);
    if (u.includes("DEAD")) return json({ c: 0, dp: null });
    return json(u.includes("profile2") ? { marketCapitalization: 321.6, currency: "USD" } : { c: 8, dp: -4.567 });
  }));
  assert.deepEqual([rows[0].px, rows[0].chg, rows[0].mc, rows[0].up], [8, -4.57, 322, 150]);
  assert.deepEqual([rows[1].px, rows[1].chg, rows[1].mc, rows[1].up], [10, 1, 100, 200]);
  assert.deepEqual([r.cnbc, r.finnhub, r.carried], [0, 1, ["DEAD"]]);
}
// a quote from a symbol that stopped trading is weeks old: carry, on either source
{
  const old = Date.now() - 16 * 864e5, day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const rows = [row("ACCH", { px: 1.96 }), row("OLD"), row("NEW")];
  const r = await applyPrices(rows, opts(async (u) => {
    if (u.includes("cnbc")) return quotes([cn("OLD", "3", "1%", "1M", { last_time: day(old) }), cn("NEW", "4", "1%", "1M", { last_time: day(Date.now() - 864e5) })]);
    return json({ c: 0.081, dp: -12, t: old / 1000 });
  }));
  assert.deepEqual([rows.map((x) => x.px), r.carried], [[1.96, 10, 4], ["ACCH", "OLD"]]);
}
// CNBC down: every row carries, the Finnhub calls stay capped, and it reaches the health gate
{
  const rows = Array.from({ length: 150 }, (_, i) => row(`T${i}`));
  let cnbc = 0, fh = 0;
  const r = await applyPrices(rows, opts(async (u) => { if (u.includes("cnbc")) { cnbc++; return json({}, 503); } fh++; return json({}, 429); }));
  assert.equal(cnbc, 4, "2 chunks, one retry each");
  assert.equal(fh, FINNHUB_MAX, "the fallback never tries to replace CNBC");
  assert.equal(r.carried.length, 150);
  assert.ok(rows.every((x) => x.px === 10 && x.mc === 100), "nothing is blanked");
  assert.match(pricesHealth(r, 150), /150\/150/);
  assert.equal(pricesHealth({ carried: ["A"] }, 150), null);
}
// no Finnhub key (local runs): carry, never a call with an undefined token
{
  const rows = [row("X")];
  let fh = 0;
  await applyPrices(rows, opts(async (u) => { if (!u.includes("cnbc")) fh++; return quotes([]); }, { finnhubKey: "" }));
  assert.equal(fh, 0);
}
// a new ticker takes the quote's name in the saved form, from either source; a saved name never changes
{
  const rows = [row("NEW", { n: null }), row("OLD", { n: "Saved Name" }), row("FH", { n: null })];
  await applyPrices(rows, opts(async (u) => u.includes("cnbc") ? quotes([cn("NEW", "5", "1%", "1M", { name: "The New Widgets Company, Inc." }), cn("OLD", "5", "1%", "1M", { name: "Renamed Corp" })])
    : json(u.includes("profile2") ? { name: "Finn Hub Ltd" } : { c: 8, dp: 1 })));
  assert.deepEqual(rows.map((r) => r.n), ["New Widgets", "Saved Name", "Finn Hub"]);
}
// every writer of stocks.json rows goes through it
for (const p of ["ci/refresh-data-ci.mjs", "scripts/refresh-data.mjs", "ci/track-requests.mjs"])
  assert.match(readFileSync(new URL(`../${p}`, import.meta.url), "utf8"), /await applyPrices\(/, `${p} must price its rows`);
// a cap that jumps needs Finnhub's agreement (in dollars); an AI target on another share basis is dropped
{
  const rows = [row("SPLT", { px: 0.185, mc: 25, aipt: 0.177 }), row("REAL"), row("ILS"), row("ILS2"), row("NEW", { mc: null }), row("SAME", { aipt: 12 })];
  const cap = { SPLT: { marketCapitalization: 41, currency: "USD" }, REAL: { marketCapitalization: 290, currency: "USD" }, ILS: { marketCapitalization: 900, currency: "ILS" }, ILS2: { marketCapitalization: 330, currency: "USD" } };
  await applyPrices(rows, opts(async (u) => u.includes("cnbc")
    ? quotes([cn("SPLT", "7.16", "1%", "1.024B"), cn("REAL", "30", "1%", "300M"), cn("ILS", "10", "1%", "2M"), cn("ILS2", "10", "1%", "2M"), cn("NEW", "10", "1%", "5M"), cn("SAME", "10", "1%", "110M")])
    : json(cap[/symbol=(\w+)/.exec(u)[1]])));
  assert.deepEqual(rows.map((r) => r.mc), [41, 290, 100, 100, 5, 110]);
  assert.deepEqual([rows[0].aipt, rows[5].aipt], [null, 12]);
}
// no usable Finnhub cap: CNBC's is taken when price and day change moved with it, else the saved cap follows the price; neither across a split
{
  const rows = [row("RISE"), row("SPLIT"), row("ODD"), row("DROP"), row("DRIFT")];
  const r = await applyPrices(rows, opts(async (u) => u.includes("cnbc")
    ? quotes([cn("RISE", "16", "60%", "160M"), cn("SPLIT", "20", "1%", "200M"), cn("ODD", "10", "0%", "300M"), cn("DROP", "4", "-60%", "40M"), cn("DRIFT", "11", "10%", "900M")])
    : json({ marketCapitalization: 1100, currency: "CNY" })));
  assert.deepEqual(rows.map((x) => x.mc), [160, 100, 100, 40, 110]);
  assert.deepEqual(r.stuck, ["SPLIT", "ODD", "DRIFT"]);
  assert.equal(pricesHealth(r, 5), null, "a few are normal");
  assert.match(pricesHealth({ ...r, stuck: Array(11).fill("X") }, 100), /market cap of 11/);
}
// ...and small steps on a small cap add up over runs
{
  const rows = [row("TINY", { mc: 10 })];
  for (let i = 1; i <= 30; i++) await applyPrices(rows, opts(async (u) => u.includes("cnbc") ? quotes([cn("TINY", String(10 * 1.02 ** i), "2%", "900M")]) : json({})));
  assert.ok(Math.abs(rows[0].mc / rows[0].px - 1) < 0.01, `cap ${rows[0].mc} follows price ${rows[0].px}`);
}
// CNBC hanging: the step stops asking and still returns
{
  const rows = Array.from({ length: 300 }, (_, i) => row(`H${i}`));
  let n = 0;
  const r = await applyPrices(rows, opts(async () => { n++; throw new Error("timeout"); }, { budgetMs: 0 }));
  assert.deepEqual([n, r.carried.length], [0, 300]);
}
assert.match(pricesHealth({ carried: [], cnbc: 100, noPct: 100 }, 100), /day change/);
assert.match(pricesHealth({ carried: [], cnbc: 100, noCap: 40 }, 100), /market cap/);
assert.equal(pricesHealth({ carried: [], cnbc: 100, noPct: 5, noCap: 20 }, 100), null);
console.log("prices: ok");
