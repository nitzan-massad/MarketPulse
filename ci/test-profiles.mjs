// Company profile: ci/profiles.mjs (names, sector, a new ticker's first description) and
// ci/company-profile.mjs (descriptions from annual filings). No network. Run: node ci/test-profiles.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sectorName } from "./keep.mjs";
import { applyProfiles, csvRows, displayName, FD_SECTORS, FD_SRC, joinDb, legalName, PROFILES, readProfiles, writeProfiles, SECTOR_FIX } from "./profiles.mjs";
import { businessText, dueRows, EXCERPT_CHARS, htmlToText, latestAnnual, REVIEW_BATCH, run, sanitizeDesc, promptFor } from "./company-profile.mjs";

delete process.env.RUNNER_TEMP; // the failures faked here must not reach the real run's Health gate
const dir = mkdtempSync(path.join(tmpdir(), "profiles-"));
const file = (name, data = {}) => { const f = path.join(dir, name); writeProfiles(data, f); return f; };
const NOW = Date.parse("2026-12-30T12:00:00Z");

// --- names -----------------------------------------------------------------------------------------
for (const [raw, want] of Object.entries({
  "Apple Inc.": "Apple", "The Goldman Sachs Group, Inc.": "Goldman Sachs Group", "Eli Lilly and Company": "Eli Lilly",
  "Wells Fargo & Co": "Wells Fargo", "Chime Financial, Inc. Class A": "Chime Financial", "Sequans Communications SA": "Sequans Communications",
  "Willis Towers Watson Public Limited Company": "Willis Towers Watson", "GE Aerospace": "GE Aerospace", "Cisco": "Cisco", "Visa": "Visa", "Sea Ltd": "Sea",
})) assert.equal(displayName(raw), want, raw);
for (const v of [null, undefined, "", "  "]) assert.equal(displayName(v), null);
assert.equal(legalName("Apple Inc.", "Apple"), null, "only a legal suffix differs");
assert.equal(legalName("TAIWAN SEMICONDUCTOR MANUFACTURING CO LTD", "TSMC"), "TAIWAN SEMICONDUCTOR MANUFACTURING CO LTD");

// --- sectors: every mapped name is one of the app's, and all 11 real ones are reachable -------------
for (const [fd, app] of Object.entries(FD_SECTORS)) assert.equal(sectorName(app), app, fd);
for (const [t, app] of Object.entries(SECTOR_FIX)) assert.equal(sectorName(app), app, t);
assert.equal(new Set(Object.values(FD_SECTORS)).size, 11);

// --- the join --------------------------------------------------------------------------------------
assert.deepEqual([...csvRows('a,"b, ""x""\ny",\n1,,3')], [["a", 'b, "x"\ny', ""], ["1", "", "3"]]);
const HEAD = "symbol,name,summary,sector,cik\n";
{
  const db = joinDb(HEAD + [
    'AAPL,Apple Inc.,"Makes phones, ""Macs"".",Information Technology,0000320193', "AAPL.MX,Apple MX,no,Energy,0000320193",
    "KPTI,Karyo,Cancer drugs.,Health Care,1503802", "REUSED,Old Co,Old.,Energy,111", "BRK-B,Berkshire,Insurance.,Financials,1067983", "ODD,Odd,Odd.,Not A Sector,5",
  ].join("\n"), [{ t: "AAPL", cik: "0000320193" }, { t: "KPTIQ", cik: "0001503802" }, { t: "REUSED", cik: "222" }, { t: "BRK.B" }, { t: "ODD" }, { t: "NONE" }]);
  assert.deepEqual(db.get("AAPL"), { sec: "Technology", name: "Apple Inc.", desc: 'Makes phones, "Macs".' }, "the US listing, not the foreign one");
  assert.equal(db.get("KPTIQ").sec, "Healthcare", "a renamed ticker is found by CIK");
  assert.equal(db.has("REUSED"), false, "the symbol belongs to another company now: never its data");
  assert.equal(db.get("BRK.B").sec, "Financial", "class shares, no CIK known");
  assert.equal(db.get("ODD").sec, null, "an unknown sector is not passed through");
  assert.equal(db.has("NONE"), false);
  assert.throws(() => joinDb("ticker,name\nA,B", []), /columns changed/);
}

// --- applyProfiles ----------------------------------------------------------------------------------
const co = { AAA: { cik: "1", name: "Alpha Industries Inc." }, NEW: { cik: "2", name: "NEW WIDGETS CORP" } };
const company = async (t) => co[t] ?? null;
const old = () => ({ t: "AAA", n: "Alpha", ln: null, sec: "Technology", desc: "saved text" });
const fresh = () => ({ t: "NEW", n: null, ln: null, sec: null, desc: null });
const db = new Map([["AAA", { sec: "Industrials", name: "Alpha", desc: "fd alpha" }], ["NEW", { sec: "Healthcare", name: "New Widgets, Inc.", desc: "Makes widgets." }]]);
{
  const f = file("a.json"), rows = [old(), fresh()];
  const r = await applyProfiles(rows, { file: f, company, loadDb: async () => db, now: NOW });
  assert.deepEqual(rows[0], { t: "AAA", n: "Alpha", ln: "Alpha Industries Inc.", sec: "Industrials", desc: "saved text" }, "saved name and description stay; sector and legal name follow the sources");
  assert.deepEqual(rows[1], { t: "NEW", n: "New Widgets", ln: null, sec: "Healthcare", desc: "Makes widgets." }, "a new ticker gets all of them at once, with no AI involved");
  const fix = [{ ...old(), t: "AMTX", sec: "BasicMaterials" }];
  await applyProfiles(fix, { file: file("fix.json"), company, loadDb: async () => new Map([["AMTX", { sec: "Technology", name: null, desc: null }]]), now: NOW });
  assert.equal(fix[0].sec, "BasicMaterials", "a known-wrong FinanceDatabase sector is overridden");
  assert.deepEqual(r, { changed: ["AAA Technology -> Industrials"], left: [] });
  const p = readProfiles(f);
  assert.deepEqual([p.NEW.src, p.NEW.fd, p.AAA.src], [FD_SRC, "2026-12-30", undefined]);
  // joined already: no download until it is a month old, or a new ticker arrives
  let loads = 0;
  const load = async () => { loads++; return db; };
  await applyProfiles(rows, { file: f, company, loadDb: load, now: NOW + 5 * 864e5 });
  assert.equal(loads, 0);
  await applyProfiles([...rows, { ...fresh(), t: "NEW2" }], { file: f, company, loadDb: load, now: NOW + 5 * 864e5 });
  assert.equal(loads, 1);
  await applyProfiles(rows, { file: f, company, loadDb: load, now: NOW + 40 * 864e5 });
  assert.equal(loads, 2);
}
// never null: every source down, or a source that answers with blanks, leaves the saved values
for (const [name, o] of Object.entries({
  down: { company: async () => { throw new Error("SEC HTTP 403"); }, loadDb: async () => { throw new Error("HTTP 500"); } },
  empty: { company: async () => null, loadDb: async () => new Map() },
  blanks: { company, loadDb: async () => new Map([["AAA", { sec: null, name: null, desc: null }]]) },
})) {
  const rows = [old()];
  await applyProfiles(rows, { file: file(`${name}.json`), now: NOW, ...o });
  assert.deepEqual([rows[0].n, rows[0].sec, rows[0].desc], ["Alpha", "Technology", "saved text"], name);
}
// a new ticker is retried after a failed download, and takes the SEC's name when nothing else has one
{
  const f = file("retry.json"), rows = [fresh()];
  await applyProfiles(rows, { file: f, company, loadDb: async () => { throw new Error("offline"); }, now: NOW });
  assert.deepEqual([rows[0].n, rows[0].sec, readProfiles(f).NEW?.fd], ["NEW WIDGETS", null, undefined]);
  await applyProfiles(rows, { file: f, company, loadDb: async () => db, now: NOW });
  assert.deepEqual([rows[0].n, rows[0].sec, rows[0].desc], ["NEW WIDGETS", "Healthcare", "Makes widgets."]);
}
for (const p of ["ci/refresh-data-ci.mjs", "scripts/refresh-data.mjs", "ci/track-requests.mjs"]) {
  const src = readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  assert.ok(src.indexOf("await applyPrices(") < src.indexOf("await applyProfiles("), `${p}: prices (which name a new row), then profiles`);
  assert.ok(src.includes("await applyProfiles("), `${p} must fill the company profile`);
}

{ // SEC down: no join by symbol alone (a reused ticker), and it is tried again next run
  const f = file("nosec.json"), rows = [old(), fresh()];
  let loads = 0;
  const loadDb = async () => { loads++; return db; };
  await applyProfiles(rows, { file: f, company: async () => { throw new Error("SEC HTTP 503"); }, loadDb, now: NOW });
  assert.deepEqual([loads, rows[0].sec, rows[1].desc, readProfiles(f)], [0, "Technology", null, {}]);
  await applyProfiles(rows, { file: f, company, loadDb, now: NOW });
  assert.deepEqual([loads, rows[0].sec, rows[1].desc], [1, "Industrials", "Makes widgets."]);
}
{ // a blank row takes the summary, but a stored paragraph from a filing is kept
  const kept = { src: "10-K", desc: "From the filing.", acc: "a", seen: "a" }, f = file("kept.json", { NEW: kept }), rows = [fresh()];
  await applyProfiles(rows, { file: f, company, loadDb: async () => db, now: NOW });
  assert.deepEqual([rows[0].desc, readProfiles(f).NEW.desc, readProfiles(f).NEW.src], ["Makes widgets.", kept.desc, "10-K"]);
}
{ // a damaged profiles.json carries everything and is left alone
  const f = file("broken.json"); writeFileSync(f, '{"AAA": {');
  const rows = [old()];
  await applyProfiles(rows, { file: f, company, loadDb: async () => db, now: NOW });
  assert.deepEqual([rows[0], readFileSync(f, "utf8")], [old(), '{"AAA": {']);
}

// --- filing text ------------------------------------------------------------------------------------
const body = "Acme builds rockets in Austin. ".repeat(80);
const doc = (o = {}) => `<html><head><title>x</title></head><ix:header><p>Item 1. Business hidden</p></ix:header>
<table><tr><td>${o.toc ?? "Item 1."}</td><td>Business</td><td>4</td></tr><tr><td>Item 1A.</td><td>Risk Factors</td></tr></table>
<p>${o.head ?? "<b>I</b><b>TEM&#160;1.</b> BUSINESS"}</p><p>${o.body ?? body}</p><p>Item 1A. Risk Factors</p><p>Risks. See Item 1. Business.</p><p>Item 2. Properties</p></html>`;
assert.equal(htmlToText("<p>A&amp;B&nbsp;&#8217;s <span>wo</span><span>rd</span></p><style>x{}</style><p>two</p>"), "A&B ’s word\ntwo");
{
  const t = businessText(doc(), "10-K");
  assert.ok(t.startsWith("Acme builds rockets"), "the section, not the contents line or a cross-reference");
  assert.ok(!/Risk/.test(t), "ends at the next item");
  for (const head of ["PART I. ITEM 1. BUSINESS", "Item 1 – Description of Business", "Items 1. and 2. Business and Properties", "ITEM 1:<br>Our Business"])
    assert.ok(businessText(doc({ head }), "10-K")?.startsWith("Acme"), head);
  const long = businessText(doc({ body: body.repeat(20) }), "10-K");
  assert.ok(long.length <= EXCERPT_CHARS && long.endsWith("."), "cut at a sentence");
  assert.equal(businessText(doc({ body: "See our Annual Report, incorporated by reference." }), "10-K"), null, "a cross-reference is not a section");
  assert.equal(businessText("<p>No items here</p>", "10-K"), null);
  const para = `<p>${"Acme builds rockets in Austin for research groups. ".repeat(8)}</p>`;
  const indexed = `<p>About Acme</p><p>4</p><p>Risk Factors</p><p>9</p><p>ABOUT ACME. ${"Acme builds rockets. ".repeat(20)}</p>${para.repeat(8)}<p>Item 1. Business 4-7</p><p>Item 1A. Risk Factors 9</p>`;
  assert.match(businessText(indexed, "10-K"), /^Acme builds rockets/, "no Item 1 heading: the About section, not its contents line");
  assert.equal(businessText(doc(), "40-F"), null, "a 40-F keeps it in an exhibit");
  const f20 = `<p>Item 4. Information on the Company</p><p>A. History</p><p>${"Founded long ago. ".repeat(100)}</p><p>B. Business Overview</p><p>${body}</p><p>Item 4A. Unresolved Staff Comments</p><p>Item 5. Operating</p>`;
  assert.match(businessText(f20, "20-F"), /^B\. Business Overview\nAcme/, "20-F: the overview, not the history");
}
{
  const f = (form, filingDate) => ({ form, filingDate, acc: `${form}-${filingDate}`, doc: "d.htm" });
  assert.equal(latestAnnual([f("10-Q", "2026-11-01"), f("10-K", "2025-02-01"), f("10-K", "2026-02-01"), f("10-K/A", "2026-04-01")]).filingDate, "2026-02-01");
  assert.equal(latestAnnual([f("10-Q", "2026-11-01")]), null);
}

// --- output validation ------------------------------------------------------------------------------
const SRC = "Acme was founded in 1998 and runs 12 plants in 3 countries. 5G parts.";
const good = "Acme designs and builds small rockets that carry research satellites into orbit for universities and government agencies. Founded in 1998, it runs 12 plants and sells launch services, engines and 5G ground equipment. The company also trains technicians and is based in Austin, Texas.";
assert.equal(sanitizeDesc(`"${good}"`, SRC), good);
for (const [why, bad] of Object.entries({
  "invented number": good.replace("1998", "1997"), "percent": good.replace("12 plants", "12% of plants"), "stock talk": good.replace("technicians", "shareholders"),
  "rating talk": good.replace("small", "undervalued"), "first person": good.replace("The company also", "We also"), "two paragraphs": good.replace(". The", ".\nThe"),
  "cut off": good.slice(0, -1), "too short": "Acme builds rockets.", "too long": `${good} `.repeat(5).trim(), "preamble": `Here is the description: ${good}`, "filing talk": good.replace("The company", "The filing says it"),
})) assert.equal(sanitizeDesc(bad, SRC), null, why);
for (const ok of [good.replace("research satellites", "Phase I trial kits"), good.replace("universities", "retail investors"), good.replace("engines", "revenue cycle software")])
  assert.equal(sanitizeDesc(ok, SRC), ok, "ordinary business words pass");
for (const [why, bad] of Object.entries({
  url: good.replace("Austin, Texas", "Austin; see evil.example"), advice: good.replace("The company also", "Investors should buy it, and it"),
  praise: good.replace("designs and builds", "is the leading and best company that builds"), ticker: good.replace("The company also", "Its ticker is ACME and it also"),
})) assert.equal(sanitizeDesc(bad, SRC), null, why);
assert.equal(sanitizeDesc(good, SRC, ["Globex", "Globex Corp"]), null, "a paragraph about another company");
assert.equal(sanitizeDesc(good, SRC, ["The Acme Group", null]), good);
assert.ok(!/planted/.test(htmlToText('<p>a</p><div style="display: none">planted</div><p>b</p>')), "hidden text never reaches the prompt");
assert.equal(htmlToText('<p>a</p><div style="display:none"><div>x</div><div/>planted<div>y</div> more</div><p>b</p><span style="display:none"/><p>c</p>').replace(/\s+/g, " "), "a b c", "nested hidden blocks too");
assert.equal(htmlToText('<ul><li style="display:none">x</li><li>a</li></ul><font style="display:none">y</font><br style="display:none"><p style="display:none">never closed<p>b</p>').replace(/\s+/g, " "), "a b", "any tag, closed or not");
assert.equal(promptFor({ n: "A" }, 'x """ y').match(/"""/g).length, 2, "a filing cannot close the quoted block");
for (const v of [undefined, null, ""]) assert.equal(sanitizeDesc(v, SRC), null);

// --- the AI step and its safety switch ----------------------------------------------------------------
const stocks = (n) => Array.from({ length: n }, (_, i) => ({ t: `T${i}`, n: `Acme ${i}`, desc: "old" }));
const filing = { form: "10-K", filingDate: "2026-02-01", acc: "acc-1", doc: "d.htm" };
const deps = (o = {}) => ({ ask: async () => ["Acme designs and builds small rockets that carry research satellites into orbit for universities and for government agencies. It also sells launch services, engines and ground equipment, trains technicians, and is based in Austin."],
  live: false, cik: async () => "1", filings: async () => [filing], doc: async () => doc(), loadDb: async (w) => new Map(w.map((x) => [x.t, { desc: "fd text" }])), now: NOW, maxCalls: 4, ...o });
{
  const s = stocks(40), p = {};
  let prompt;
  const d = deps(); const ask = d.ask; d.ask = async (a) => { prompt = a.prompt; return ask(a); };
  const r = await run(s, p, d);
  assert.deepEqual([r.calls, r.wrote, r.applied], [4, 4, 0], "capped per run");
  assert.ok(s.every((x) => x.desc === "old"), "OFF: stocks.json is not touched");
  const e = Object.values(p)[0];
  assert.deepEqual([e.src, e.acc, e.filed, e.seen, e.checked], ["10-K", "acc-1", "2026-02-01", "acc-1", "2026-12-30"]);
  assert.match(prompt, /Acme builds rockets in Austin/);
  for (let i = 0; i < 10; i++) await run(s, p, deps());
  assert.equal(Object.keys(p).length, REVIEW_BATCH, "OFF: stops at the review batch");
  assert.ok(s.every((x) => x.desc === "old"));
  const on = await run(s, p, deps({ live: true }));
  assert.equal(on.applied, REVIEW_BATCH + 4, "ON: the reviewed ones go live and the backfill carries on");
  assert.equal(s.filter((x) => x.desc === "old").length, 40 - REVIEW_BATCH - 4, "the rest keep the old text until replaced");
}
// asked once per filing: not again next week, again when a newer one is filed
{
  const s = stocks(1), p = {};
  let asked = 0, docs = 0;
  const d = (o) => deps({ live: true, doc: async () => { docs++; return doc(); }, ...o, ask: async (a) => { asked++; return deps().ask(a); } });
  await run(s, p, d());
  assert.equal(dueRows(s, p, NOW + 8 * 864e5).length, 1, "filed 332 days ago: a new one can appear, look weekly");
  assert.equal(dueRows(s, p, NOW + 864e5).length, 0);
  await run(s, p, d({ now: NOW + 8 * 864e5 }));
  assert.deepEqual([asked, docs], [1, 1], "same filing: neither read nor rewritten");
  await run(s, p, d({ now: NOW + 60 * 864e5, filings: async () => [filing, { ...filing, filingDate: "2027-02-01", acc: "acc-2" }] }));
  assert.deepEqual([asked, p.T0.acc], [2, "acc-2"]);
  // a bad reply for the next filing keeps the older paragraph
  const before = p.T0.desc;
  await run(s, p, d({ now: NOW + 420 * 864e5, filings: async () => [{ ...filing, filingDate: "2028-02-01", acc: "acc-3" }], doc: async () => "<p>nothing</p>" }));
  assert.deepEqual([p.T0.desc, p.T0.acc, p.T0.seen, s[0].desc], [before, "acc-2", "acc-3", before]);
}
// no usable filing, or a rejected reply -> FinanceDatabase; nothing there either -> the saved text stays
for (const [why, o] of Object.entries({ "40-F": { filings: async () => [{ ...filing, form: "40-F" }] }, "no filing": { filings: async () => [] }, "no CIK": { cik: async () => null }, rejected: { ask: async () => ["Buy it."] } })) {
  const s = stocks(1), p = {};
  await run(s, p, deps({ live: true, ...o }));
  assert.deepEqual([p.T0.src, s[0].desc], [FD_SRC, "fd text"], why);
  const s2 = stocks(1), p2 = {};
  await run(s2, p2, deps({ live: true, ...o, loadDb: async () => new Map() }));
  assert.equal(s2[0].desc, "old", `${why}, not in FinanceDatabase`);
}
// a failed AI call is not an answer: asked again next run. A 403 from the SEC stops the run.
{
  const s = stocks(5), p = {};
  await run(s, p, deps({ ask: async () => [] }));
  assert.equal(dueRows(s, p, NOW).length, 5);
  // calls that always fail go behind the untried ones, so they cannot block the queue
  const s4 = stocks(8), p4 = {}, dead = new Set(dueRows(s4, p4, NOW).slice(0, 4).map((x) => x.n));
  const flaky = deps({ ask: async (a) => [...dead].some((n) => a.prompt.startsWith(`Company: ${n}\n`)) ? [] : deps().ask(a) });
  await run(s4, p4, flaky);
  assert.equal((await run(s4, p4, flaky)).wrote, 4);
  // rejected replies count toward the review batch
  const s5 = stocks(40), p5 = {};
  let spent = 0;
  for (let i = 0; i < 12; i++) spent += (await run(s5, p5, deps({ ask: async () => ["Buy it."] }))).calls;
  assert.equal(spent, REVIEW_BATCH);
  // out of time: stops before the next company, so what it has is saved
  assert.equal((await run(stocks(5), {}, deps({ budgetMs: 0 }))).looked, 0);
  let hits = 0;
  await run(s, p, deps({ filings: async () => { hits++; throw new Error("SEC HTTP 403"); } }));
  assert.equal(hits, 1);
}

// --- committed data + wiring -------------------------------------------------------------------------
const yml = readFileSync(new URL("../.github/workflows/site.yml", import.meta.url), "utf8");
const pos = ["Generate social post", "Write company descriptions", "Classify sector themes", "Write company TL;DRs", "Check data for loss and format errors", "Commit refreshed data"].map((n) => yml.indexOf(`- name: ${n}`));
assert.ok(pos.every((x, i) => x > 0 && (i === 0 || x > pos[i - 1])), "after the post, before the re-asks, the gate and the commit");
assert.match(yml, /^ {10}APPLY_AI_DESCRIPTIONS: "(true|false)"$/m);
const saved = readProfiles(new URL(`../${PROFILES}`, import.meta.url));
for (const [t, p] of Object.entries(saved)) {
  if (p.sec != null) assert.equal(sectorName(p.sec), p.sec, `${t}: bad sector`);
  if (p.desc !== undefined) assert.ok(typeof p.desc === "string" && p.desc.trim() && /^(10-KT?|20-F|financedatabase)$/.test(p.src), `${t}: bad description entry`);
  if (p.src && p.src !== FD_SRC) assert.match(p.acc, /^\d{10}-\d{2}-\d{6}$/, `${t}: no accession number`);
}
rmSync(dir, { recursive: true });
console.log(`profiles: ok (${Object.keys(saved).length} committed entries)`);
