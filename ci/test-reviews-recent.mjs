// ci/build-reviews-recent.mjs — public/reviews-recent.json, read by New Arrivals and the push Worker.
// Run: node ci/test-reviews-recent.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(path.join(tmpdir(), "reviews-recent-"));
try {
  const day = (ago) => new Date(Date.now() - ago * 864e5).toISOString().slice(0, 10);
  const r = (n, d) => ({ n, f: "Firm", r: "Buy", pt: 10, opt: null, d });
  mkdirSync(path.join(dir, "public/forecasts"), { recursive: true });
  const put = (t, v) => writeFileSync(path.join(dir, `public/forecasts/${t}.json`), JSON.stringify(v));
  put("AAA", [r("Ann", day(1)), r("Bob", day(1)), r("Old", day(30))]);
  put("BBB", [r("Old", day(30))]);
  put("_asOf", { AAA: "x" });
  mkdirSync(path.join(dir, "src/data"), { recursive: true });
  writeFileSync(path.join(dir, "src/data/stocks.json"), JSON.stringify([{ t: "AAA", n: "Aaa Inc." }]));
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./build-reviews-recent.mjs", import.meta.url))], { cwd: dir, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const { items } = JSON.parse(readFileSync(path.join(dir, "public/reviews-recent.json"), "utf8"));
  assert.deepEqual(items, [{ t: "AAA", c: "Aaa Inc.", ...r("Ann", day(1)), keys: [`Ann|Firm|${day(1)}|Buy|10`, `Bob|Firm|${day(1)}|Buy|10`] }],
    "the newest review per ticker, plus the key of every one in the window");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("reviews-recent: ok");
