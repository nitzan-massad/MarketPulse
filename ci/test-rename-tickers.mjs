import assert from "node:assert/strict";
import { applyChanges } from "./rename-tickers.mjs";

const ch = { OLD: ["Old Co", "NEW"], GONE: ["Gone Co", null] };
const old = { t: "OLD", n: "Old Co", px: 1, pt: 5, up: 400, aipt: 2 }, gone = { t: "GONE", n: "Gone Co" }, A = { t: "A", n: "A" };
const a = applyChanges([A, old, gone], { A: 1, OLD: { d: "x" }, GONE: 2 }, ch);
assert.deepEqual(a.rows, [A, { t: "NEW", n: "Old Co", px: 1, pt: null, up: null, aipt: null }], "renamed in place without per-share targets, dropped");
assert.deepEqual(a.seen, { A: 1, NEW: { d: "x" } }, "first-seen date survives the rename");
assert.deepEqual(a.hit, ["OLD", "GONE"]);
assert.deepEqual(applyChanges(a.rows, a.seen, ch), { hit: [], rows: a.rows, seen: a.seen }, "second run is a no-op");
const nw = { t: "NEW", n: "Old Co", px: 2 };
const b = applyChanges([old, nw], { OLD: 1, NEW: 2 }, ch);
assert.deepEqual([b.rows, b.seen], [[nw], { NEW: 2 }], "new symbol already listed: no duplicate");
const other = [{ t: "OLD", n: "Another Co" }, { t: "GONE", n: "Another Co 2" }];
assert.deepEqual(applyChanges(other, { OLD: 1, GONE: 2 }, ch), { hit: [], rows: other, seen: { OLD: 1, GONE: 2 } }, "a reused symbol is left alone");
console.log("rename-tickers: rename, drop, no-op, no duplicate, reused symbol ok");
