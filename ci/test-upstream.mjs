// ci/upstream.mjs: the wire decoder and the new-shape -> old-shape mappers, end to end through the
// unchanged row mappers. Synthetic fixture (no network); field names as served on 2026-12-15.
import assert from "node:assert/strict";
import { decode, encode, toForecast, toAnalysis } from "./upstream.mjs";
import { forecastsFromPayload } from "./forecast-merge.mjs";
import { rowFromOutlook, forecastFields } from "./keep.mjs";
import { parseBullBearPayload } from "./bullbear-payload.mjs";
import { src } from "./source.mjs";

// --- decode: objects, arrays, strings, numbers, constants, back-references
const s = (v) => ({ t: 1, s: v }), n = (v) => ({ t: 0, s: v });
const obj = (i, kv) => ({ t: 10, i, p: { k: Object.keys(kv), v: Object.values(kv) }, o: 0 });
const shared = obj(3, { a: n(1) });
const wire = obj(0, { x: s("hi"), nul: { t: 2, s: 0 }, yes: { t: 2, s: 2 }, list: { t: 9, i: 2, a: [n(5), shared] }, again: { t: 4, i: 3 } });
const d = decode(wire);
assert.deepEqual(d, { x: "hi", nul: null, yes: true, list: [5, { a: 1 }], again: { a: 1 } });
assert.equal(d.again, d.list[1], "a back-reference is the same object");
assert.throws(() => decode({ t: 99 }), /unknown node type/, "a new node type is a reshape: fail");
assert.throws(() => decode({ t: 2, s: 42 }), /unknown constant/);
assert.equal(decode(obj(0, { u: { t: 2, s: 1 } })).u, undefined, "a serialized undefined stays absent, not null");
// string nodes arrive with the serializer's escapes still in them (seen live: \x3Cp>, \"NVDA\", \n)
// (String.raw = the value exactly as JSON.parse hands it over, backslashes literal)
assert.equal(decode({ t: 1, s: String.raw`\x3Cp>the \"moat\"\nC:\\dir\u2028` }), '<p>the "moat"\nC:\\dir\u2028');
// encode -> decode round trip of a call input
assert.deepEqual(decode(JSON.parse(encode({ ticker: "nvda", tab: "x" })).t), { data: { ticker: "nvda", tab: "x" } });

// --- forecast: inline experts -> old ratings[] + experts[] join -> forecastsFromPayload rows
const rating = (o) => ({ id: "ABC|1", date: "2026-12-01", position: "buy", priceTarget: 50, previousPriceTarget: 40,
  expert: { uid: "u1", name: "Jane Roe", firm: "Big Bank ", rankPercentile: 0.94 }, ...o });
const fc = toForecast({ ratings: [
  rating(),
  rating({ priceTarget: null, expert: { uid: "u2", name: "No Target", firm: "X" } }), // hidden target: dropped
  rating({ expert: { uid: "u3", name: "Model", firm: `${src("aiFirm")} - Some AI` } }), // provider AI: dropped
] }, "ABC");
assert.deepEqual(forecastsFromPayload(fc, "ABC"),
  [{ n: "Jane Roe", f: "Big Bank", r: "Buy", pt: 50, opt: 40, d: "2026-12-01", st: 4.7 }]);
// after a rename the rows come under the new symbol; they are still the requested ticker's
assert.equal(forecastsFromPayload(toForecast({ ratings: [rating({ id: "ABCQ|1" })] }, "ABC"), "ABC").length, 1);
assert.throws(() => toForecast({}, "ABC"), /no ratings/, "reshape: fail, never an empty list");

// --- analysis: profile + headline -> old models.stocks row -> rowFromOutlook / forecastFields
const profile = { name: "Abc", fullName: "Abc Corp.", sector: "consumer-cyclical", description: "d", price: 10,
  priceChangePercent: -2.5, marketCap: 5e9, [src("profileScore")]: 7,
  analystConsensus: { buy: 3, hold: 1, sell: 0, priceTarget: 15, upsidePercent: 50, ratingId: "Moderate Buy" } };
const headline = { score: 72, ratingId: "outperform", priceTarget: 14 };
const an = toAnalysis({ shell: { profile }, page: { headline } }, "ABC");
const row = rowFromOutlook(an, "ABC");
for (const [k, v] of Object.entries({ t: "ABC", n: "Abc", sec: "ConsumerCyclical", px: 10, chg: -2.5, pt: 15, up: 50,
  con: "Buy", b: 3, h: 1, s: 0, ss: 7, ai: 72, air: "Outperform", aipt: 14, mc: 5000 })) assert.equal(row[k], v, `rowFromOutlook ${k}`);
const ff = forecastFields(an, "ABC");
assert.deepEqual([ff.sec, ff.ai, ff.air, ff.aipt, ff.chg], ["ConsumerCyclical", 72, "Outperform", 14, -2.5]);
// enrich never fills best-analyst fields from the all-analyst block (D1: a "Buy" on a 0/0/0 row)
assert.deepEqual([ff.pt, ff.up, ff.con], [null, null, null]);
// no upsidePercent -> no upside key -> computed from pt and px, never a null that reads as "no upside"
const noUp = { ...profile, analystConsensus: { ...profile.analystConsensus } };
delete noUp.analystConsensus.upsidePercent;
assert.equal(rowFromOutlook(toAnalysis({ shell: { profile: noUp }, page: { headline } }, "ABC"), "ABC").up, 50);
// a key PRESENT with a serialized undefined is absent too
const undef = { ...profile, [src("profileScore")]: undefined, analystConsensus: { ...profile.analystConsensus, upsidePercent: undefined } };
const ur = rowFromOutlook(toAnalysis({ shell: { profile: undef }, page: { headline } }, "ABC"), "ABC");
assert.deepEqual([ur.ss, ur.up], [undefined, 50], "undefined score carries; undefined upside is computed");

// null is data, absent is carry — the mappers depend on the difference surviving the adapter
const bare = rowFromOutlook(toAnalysis({ shell: { profile: { name: "Abc", [src("profileScore")]: null, analystConsensus: null } }, page: { headline: null } }, "ABC"), "ABC");
assert.deepEqual([bare.ss, bare.ai, bare.air, bare.aipt, bare.con], [null, null, null, null, "Neutral"], "explicit nulls: no score / no report / no coverage");
const absent = rowFromOutlook(toAnalysis({ shell: { profile: { name: "Abc" } }, page: {} }, "ABC"), "ABC");
assert.deepEqual([absent.ss, absent.ai, absent.con], [undefined, undefined, undefined], "absent keys: carry");
assert.throws(() => toAnalysis({ page: { headline } }, "ABC"), /^Error: not covered upstream \(no profile\)/); // an ETF: final, not retried
// Upside / Risks: positives/negatives -> stocks_extra keyPoints -> parseBullBearPayload
const pt = (t) => ({ title: t, description: `${t} body` });
assert.deepEqual(parseBullBearPayload(toAnalysis({ shell: { profile }, page: { positives: [pt("Up")], negatives: [pt("Down")] } }, "ABC"), "ABC"),
  { bull: [{ t: "Up", b: "Up body" }], bear: [{ t: "Down", b: "Down body" }] });
assert.deepEqual(parseBullBearPayload(toAnalysis({ shell: { profile }, page: { positives: [], negatives: [] } }, "ABC"), "ABC"), { bull: [], bear: [] }, "empty lists: no thesis");
assert.throws(() => parseBullBearPayload(toAnalysis({ shell: { profile }, page: {} }, "ABC"), "ABC"), /ticker not in payload/, "both lists missing: reshape -> failure");
console.log("upstream: decode + forecast/analysis mapping ok");
