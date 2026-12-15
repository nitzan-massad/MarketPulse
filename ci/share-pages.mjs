// Writes one static page per stock, `<outDir>/s/<T>.html`, so a shared /s/<T> link previews as
// that stock (title, numbers, post image) in WhatsApp/Slack/Google. Link-preview bots never run
// JS and never see a `#…`, which is why hash links always previewed as the bare homepage.
// Each page is the built index.html with its <title> swapped and og:/twitter: tags added; the
// app itself is unchanged (src/route.ts reads /s/<T>).
// firebase.json serves these at /s/<T> (cleanUrls) and falls back to index.html for symbols
// without a page (off-universe searches).
//
//   node ci/share-pages.mjs [outDir=dist]      # `npm run build` runs it after vite build
//
// ponytail: pages are only as fresh as the last build (CI rebuilds every 3h). Upgrade path:
// a Cloud Function that renders tags per request, if previews ever need live prices.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SITE = "https://marketpulse-app.web.app";
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const conLabel = (c) => (c ? String(c).replace(/([a-z])([A-Z])/g, "$1 $2") : "");
const pct = (n) => (n > 0 ? "+" : "") + Math.round(n) + "%";

/** Title + description for one stock row. Missing numbers are left out, never shown as 0. */
export function pageText(row) {
  const bits = [row.t];
  if (row.ss != null) bits.push(`Pulse Score ${Math.round(row.ss)}/10`); // ss is 1–10
  if (row.up != null && Number.isFinite(row.up)) bits.push(`Upside ${pct(row.up)}`);
  const desc = [row.n, row.con ? `Analysts: ${conLabel(row.con)}` : "", row.ai != null ? `AI Outlook ${Math.round(row.ai)}/100` : ""]
    .filter(Boolean)
    .join(" · ");
  return { title: `${bits.join(" · ")} | Market Pulse`, desc };
}

// WhatsApp drops preview images over roughly 300–600KB; a bigger one would show no image at all.
// ponytail: too-big images fall back to the app icon (12 of 175 today). Upgrade path: have
// ci/post-compose.mjs also write a ~1200x630 preview under 300KB.
export const MAX_IMAGE_BYTES = 600 * 1024;

/** Newest post image for a ticker (`T-<iso stamp>.jpg`) under maxBytes, site-absolute, or null.
 *  `files` is [{ name, size }]. */
export function latestImage(files, t, maxBytes = MAX_IMAGE_BYTES) {
  const mine = files
    .filter((f) => f.name.startsWith(t + "-") && f.name.endsWith(".jpg") && /^\d{4}-/.test(f.name.slice(t.length + 1)))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const f = mine.at(-1);
  return f && f.size <= maxBytes ? `/post-images/${f.name}` : null;
}

// Views a link can open on top of the stock (share.ts TICKER_VIEWS); each gets its own page so
// `/s/TSM/pe` previews as TSM too. Keep in step with share.ts.
export const VIEWS = ["pe", "fc"];

/** index.html with this stock's title and preview tags. The canonical is the plain stock URL. */
export function renderPage(indexHtml, row, image) {
  const { title, desc } = pageText(row);
  const url = `${SITE}/s/${row.t}`;
  const img = SITE + (image ?? "/icon-512.png");
  const tags = [
    `<meta name="description" content="${esc(desc)}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="Market Pulse">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(desc)}">`,
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:image" content="${img}">`,
    `<meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}">`,
  ].join("\n");
  if (!/<title>[^<]*<\/title>/.test(indexHtml)) throw new Error("index.html has no <title> to replace");
  return indexHtml
    .replace(/\s*<link rel="canonical"[^>]*>/, "") // the homepage's own canonical; ours goes in below
    .replace(/\s*<!-- og -->[\s\S]*?<!-- \/og -->/, "") // the homepage's own preview tags
    .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>\n${tags}`);
}

export function writePages(outDir, rows) {
  const indexHtml = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
  const imgDir = path.join(outDir, "post-images");
  const files = fs.existsSync(imgDir)
    ? fs.readdirSync(imgDir).map((name) => ({ name, size: fs.statSync(path.join(imgDir, name)).size }))
    : [];
  const dir = path.join(outDir, "s");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  for (const row of rows) {
    if (!/^[A-Z][A-Z0-9]{0,4}(\.[A-Z]{1,2})?$/.test(row.t)) continue; // same whitelist as share.ts
    const page = renderPage(indexHtml, row, latestImage(files, row.t));
    fs.writeFileSync(path.join(dir, `${row.t}.html`), page);
    fs.mkdirSync(path.join(dir, row.t), { recursive: true });
    for (const v of VIEWS) fs.writeFileSync(path.join(dir, row.t, `${v}.html`), page);
    n++;
  }
  return n;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const outDir = path.resolve(root, process.argv[2] ?? "dist");
  const rows = JSON.parse(fs.readFileSync(path.join(root, "src/data/stocks.json"), "utf8"));
  console.log(`share-pages: wrote ${writePages(outDir, rows)} pages to ${path.relative(root, outDir)}/s/`);
}
