// Counts how often Finnhub had to stand in for CNBC, as GA4 events (analytics.ts sets the sink):
//   finnhub_backup_missing  CNBC has no usable quote for this ticker   { ticker, where }
//   finnhub_backup_outage   CNBC is down and Finnhub carries the table { where }
//   finnhub_backup_search   the search box fell back to Finnhub        { where }
// Each is sent once per page load (missing: once per ticker), so a count reads "visits that needed the
// backup", not raw calls. The reason is in the name: GA4 hides params until they are registered.
// Pure (no Firebase), so useLiveQuotes.ts stays loadable by its check.
type Why = "missing" | "outage" | "search";
type Sink = (event: string, params: Record<string, unknown>) => void;

let sink: Sink | null = null;
const sent = new Set<string>();
let queue: Parameters<Sink>[] = []; // the first fallback usually happens before analytics has loaded

export function countBackup(why: Why, where: "table" | "modal" | "search", ticker?: string): void {
  const key = `${why}|${ticker ?? ""}`;
  if (sent.has(key)) return;
  sent.add(key);
  const e: Parameters<Sink> = [`finnhub_backup_${why}`, ticker ? { ticker, where } : { where }];
  if (sink) sink(...e);
  else queue.push(e);
}

export function setBackupSink(s: Sink): void {
  sink = s;
  for (const e of queue) s(...e);
  queue = [];
}
