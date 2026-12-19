// Guards ci/company-tldr.mjs: a bad model line must never reach the modal, and a company is asked
// once (again only when its name/description changes).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { needsTldr, sanitizeTldr } from "./company-tldr.mjs";
import { hashOf } from "./classify-themes.mjs";

const good = "Designs the chips and software that power most AI data centres";
assert.equal(sanitizeTldr(good), `${good}.`);
assert.equal(sanitizeTldr(`TL;DR: "${good}."`), `${good}.`);
assert.equal(sanitizeTldr("Builds 5G radios and 3D sensors for phones and cars."), "Builds 5G radios and 3D sensors for phones and cars.");
assert.equal(sanitizeTldr("Makes weight-loss drugs that help people with obesity and diabetes."), "Makes weight-loss drugs that help people with obesity and diabetes.");
assert.equal(sanitizeTldr("Sells cloud software to over 2,000 hospitals across the country."), null); // invented number
assert.equal(sanitizeTldr("Sells cloud software, growing revenue 40% a year for hospitals."), null);
assert.equal(sanitizeTldr("An undervalued maker of chips that power AI data centres."), null);
assert.ok(sanitizeTldr("Develops drugs that target disease-causing proteins in cancer patients.")); // "target" alone is fine
assert.equal(sanitizeTldr("Makes chips; analysts raised the price target for the maker."), null);
assert.ok(sanitizeTldr("Develops oral treatments for people living with type 2 diabetes.")); // "type 2" is not a figure
assert.equal(sanitizeTldr("Runs type 2 clinics in over 300 towns across the country."), null);
assert.equal(sanitizeTldr("Makes chips."), null); // too short
assert.equal(sanitizeTldr(`${good}. It also sells networking gear to cloud providers.`), null);
assert.equal(sanitizeTldr("word ".repeat(19)), null); // too long
assert.equal(sanitizeTldr(undefined), null);

const A = { t: "AAA", n: "Alpha", desc: "Makes widgets." };
const B = { t: "BBB", n: "Beta", desc: "" };
assert.deepEqual(needsTldr([A, B], {}).map((s) => s.t), ["AAA"]);
assert.deepEqual(needsTldr([A], { AAA: [hashOf(A), "x"] }), []);
assert.deepEqual(needsTldr([{ ...A, n: "Alpha Corp" }], { AAA: [hashOf(A), "x"] }).map((s) => s.t), ["AAA"]);
assert.deepEqual(needsTldr([A], { AAA: [hashOf(A), null] }), []); // a stored reject isn't asked again

// the committed file keeps the shape the app reads: { T: [hash, line] }, every line still valid
const file = "src/data/company-tldrs.json";
if (existsSync(file)) {
  for (const [t, v] of Object.entries(JSON.parse(readFileSync(file, "utf8")))) {
    assert.ok(Array.isArray(v) && typeof v[0] === "string" && (v[1] === null || sanitizeTldr(v[1]) === v[1]), `${t}: bad entry`);
  }
}
console.log("company-tldr: ok");
