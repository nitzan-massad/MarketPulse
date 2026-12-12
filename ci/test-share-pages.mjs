// Checks for ci/share-pages.mjs, the per-stock link-preview pages. Run: node ci/test-share-pages.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { latestImage, pageText, renderPage, writePages, SITE, VIEWS, MAX_IMAGE_BYTES } from "./share-pages.mjs";
import { TICKER_VIEWS } from "../src/share.ts";

const row = { t: "AAPL", n: "Apple Inc.", ss: 8.4, up: 14.2, con: "StrongBuy", ai: 71 };
assert.deepEqual(pageText(row), {
  title: "AAPL · Pulse Score 8/10 · Upside +14% | Market Pulse",
  desc: "Apple Inc. · Analysts: Strong Buy · AI Outlook 71/100",
});
// an explicit null is "no data", never rendered as 0
assert.deepEqual(pageText({ t: "X", n: "X Corp", ss: null, up: null, con: null, ai: null }), { title: "X | Market Pulse", desc: "X Corp" });
assert.equal(pageText({ t: "D", n: "D", up: -7.6 }).title, "D · Upside -8% | Market Pulse");

// newest image wins; a longer ticker sharing the prefix never leaks in
const f = (name, size = 1000) => ({ name, size });
const files = [f("AAPL-2026-11-01T00-00-00Z.jpg"), f("AAPL-2026-09-01T00-00-00Z.jpg"), f("AAPLX-2026-12-01T00-00-00Z.jpg"), f("AAPL-notes.txt")];
assert.equal(latestImage(files, "AAPL"), "/post-images/AAPL-2026-11-01T00-00-00Z.jpg");
assert.equal(latestImage(files, "MSFT"), null);
// newest image too big for WhatsApp -> no image (icon), not an older stale one
assert.equal(latestImage([f("BIG-2026-01-01T00Z.jpg", 10), f("BIG-2026-02-01T00Z.jpg", MAX_IMAGE_BYTES + 1)], "BIG"), null);
assert.equal(latestImage([f("OK-2026-01-01T00Z.jpg", MAX_IMAGE_BYTES)], "OK"), "/post-images/OK-2026-01-01T00Z.jpg");

const index = '<html><head><title>Market Pulse</title></head><body><div id="root"></div></body></html>';
const html = renderPage(index, row, "/post-images/a.jpg");
assert.ok(html.includes("<title>AAPL · Pulse Score 8/10 · Upside +14% | Market Pulse</title>"));
assert.ok(html.includes(`<meta property="og:image" content="${SITE}/post-images/a.jpg">`));
assert.ok(html.includes(`<meta property="og:url" content="${SITE}/s/AAPL">`));
assert.ok(html.includes('content="summary_large_image"'));
assert.ok(html.includes('<div id="root"></div>'), "the app shell must survive");
assert.equal((html.match(/<title>/g) || []).length, 1);
// the homepage's own preview block is replaced, never doubled (the real index.html has one)
const real = renderPage(fs.readFileSync(new URL("../index.html", import.meta.url), "utf8"), row, "/post-images/a.jpg");
assert.equal((real.match(/og:image"/g) || []).length, 1, "one og:image per stock page");
assert.ok(real.includes(`${SITE}/post-images/a.jpg`));
assert.ok(renderPage(index, row, null).includes(`${SITE}/icon-512.png`), "no post image -> app icon");
// markup in a company name is escaped, not injected
assert.ok(renderPage(index, { t: "E", n: 'Evil "<script>" & Co' }, null).includes("Evil &quot;&lt;script&gt;&quot; &amp; Co"));
assert.throws(() => renderPage("<html></html>", row, null), /no <title>/);
// the homepage canonical is replaced, never duplicated
const withCanon = '<html><head><title>Market Pulse</title>\n<link rel="canonical" href="https://x/"></head></html>';
const c = renderPage(withCanon, row, null);
assert.equal((c.match(/rel="canonical"/g) || []).length, 1);
assert.ok(c.includes(`<link rel="canonical" href="${SITE}/s/AAPL">`));
// the real index.html carries a homepage canonical (so unknown /s/X fallbacks don't count as duplicates)
assert.match(fs.readFileSync(new URL("../index.html", import.meta.url), "utf8"), /<link rel="canonical" href="https:\/\/marketpulse-app\.web\.app\/">/);

// VIEWS is a copy of share.ts TICKER_VIEWS (ci/ is plain Node); a drift would preview view links as the homepage
assert.deepEqual(VIEWS, [...TICKER_VIEWS]);

// writePages: one file per symbol-shaped ticker, and a stale page from a dropped ticker is removed
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "share-pages-"));
fs.writeFileSync(path.join(tmp, "index.html"), index);
fs.mkdirSync(path.join(tmp, "s"));
fs.writeFileSync(path.join(tmp, "s", "GONE.html"), "old");
assert.equal(writePages(tmp, [row, { t: "BRK.B", n: "Berkshire" }, { t: "../x", n: "bad" }]), 2);
assert.deepEqual(fs.readdirSync(path.join(tmp, "s")).sort(), ["AAPL", "AAPL.html", "BRK.B", "BRK.B.html"]);
assert.deepEqual(fs.readdirSync(path.join(tmp, "s", "AAPL")).sort(), VIEWS.map((v) => v + ".html").sort());
assert.equal(fs.readFileSync(path.join(tmp, "s", "AAPL", "pe.html"), "utf8"), fs.readFileSync(path.join(tmp, "s", "AAPL.html"), "utf8"));
fs.rmSync(tmp, { recursive: true });

// the real data: every shipped ticker gets a page (guards a field rename upstream)
const rows = JSON.parse(fs.readFileSync(new URL("../src/data/stocks.json", import.meta.url), "utf8"));
for (const r of rows) assert.ok(pageText(r).title.startsWith(r.t), `bad title for ${r.t}`);
console.log(`share-pages: ok (${rows.length} real rows checked)`);
