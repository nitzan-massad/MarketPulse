// Parse the provider's Upside/Risks thesis out of the per-ticker analysis payload.
//
// Why JSON: since 2026-11-22 Cloudflare hard-blocks GitHub runner IPs on the HTML stock page
// (the previous source), while the JSON payload still passes. The same points live at
// models.stocks_extra[_id === T].aiAnalysis.keyPoints[] as {sentiment, title, description}.
//
// Missing JSON / no stocks_extra list -> THROWS (challenge page, error body, reshape = failure).
// Ticker missing from stocks_extra -> THROWS. Entry present, no keyPoints -> empty (no thesis).

// FlareSolverr wraps a JSON body in <pre> with HTML entities; a plain fetch returns it raw.
export function extractJson(s) {
  try { return JSON.parse(s); } catch { /* wrapped: fall through */ }
  const pre = s.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
  if (!pre) throw new Error("no JSON in response");
  // &amp; last, so "&amp;lt;" stays the literal text "&lt;"
  return JSON.parse(pre[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, "\u00a0").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, "&"));
}

// Tripwire: did a run that wrote nothing hit a dead source? Counts only tickers that had a thesis within
// 14 days of the NEWEST file. Never-covered and long-gone tickers are retried every run and say nothing
// about the source. Measured from the newest file, not today, so it stays red while the source is down.
export function sourceLooksDead(targets, ages, ok) {
  const newest = Math.max(0, ...ages.values());
  const expected = targets.filter((t) => ages.get(t) > 0 && newest - ages.get(t) <= 14 * 864e5);
  return ok === 0 && expected.length >= 10;
}

export function parseBullBearPayload(json, ticker) {
  const list = json?.models?.stocks_extra;
  if (!Array.isArray(list)) throw new Error("no stocks_extra in payload");
  const entry = list.find((e) => String(e?._id ?? "").toUpperCase() === ticker.toUpperCase());
  if (!entry) throw new Error("ticker not in payload"); // reshape / wrong ticker: a failure, never "empty"
  const kp = (entry.aiAnalysis?.keyPoints || []).filter(Boolean);
  const pick = (s) => kp.filter((k) => String(k.sentiment).toLowerCase() === s)
    .map((k) => ({ t: (k.title || "").trim(), b: (k.description || "").trim() }))
    .filter((x) => x.t && x.b); // ci/test-payload-files.mjs rejects an empty body in the data gate
  return { bull: pick("bullish"), bear: pick("bearish") };
}
