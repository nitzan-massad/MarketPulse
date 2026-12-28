// Pure diff engine for analyst-review notifications. Dependency-free (no React/Firebase)
// so it can be unit-checked — see reviewAlerts.check.ts.
//
// Each analyst review gets a stable identity key. A key we've never seen is "new" —
// that covers a brand-new analyst AND an existing analyst re-issuing on a new date or
// with a changed target/rating, which is exactly "a new review dropped".

// Minimal shape needed for identity (a structural subset of forecasts.ts `Forecast`).
export interface ReviewLike {
  n: string | null; // analyst
  f: string | null; // firm
  d: string; // rating date
  r: string | null; // Buy / Hold / Sell
  pt: number | null; // price target
}

// Invisible bidi/zero-width marks the upstream feed pads some names with. The pipeline now strips them
// (ci/forecast-merge.mjs cleanName), but users' stored seen-keys still carry them — so strip on
// BOTH sides, or the cleaned rows re-ring the bell as "new" once. Keep in step with cleanName.
const MARKS = /[\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\u061c\ufeff]/g;
export const unmark = (k: string): string => k.replace(MARKS, "");

export function reviewKey(f: ReviewLike): string {
  return unmark([f.n ?? "", f.f ?? "", f.d ?? "", f.r ?? "", f.pt ?? ""].join("|"));
}

// How old a rating may be and still count as news. Same window as the feed the push Worker reads
// (ci/build-reviews-recent.mjs RECENT_DAYS). An older one the feed only now picked up (a July one,
// first seen in December) still rings the open tab's bell, but labeled older, and does not lead the
// stock's ratings card.
export const NEW_REVIEW_DAYS = 7;
export const reviewCutoff = (now: number): string => new Date(now - NEW_REVIEW_DAYS * 864e5).toISOString().slice(0, 10);

// Keys present in `current` but not in `seen`, de-duplicated, order preserved (newest first).
// With `since` ("YYYY-MM-DD"), reviews dated before it are never new.
export function newReviewKeys(current: ReviewLike[], seen: readonly string[], since?: string): string[] {
  const s = new Set(seen.map(unmark));
  const out: string[] = [];
  for (const f of current) {
    const k = reviewKey(f);
    if (since && f.d < since) continue;
    if (!s.has(k)) {
      s.add(k);
      out.push(k);
    }
  }
  return out;
}

// Every key in a forecast set — used to baseline a ticker we're seeing for the first time.
export function allReviewKeys(current: ReviewLike[]): string[] {
  return current.map(reviewKey);
}

// The rating date inside a key ("analyst|firm|YYYY-MM-DD|rating|target").
export const keyDate = (k: string): string => k.split("|")[2] ?? "";

// A notification whose ratings are all dated before the window counted back from when it rang:
// ratings the feed picked up late, not new ones.
export function lateOnly(keys: readonly string[], at: number): boolean {
  const since = reviewCutoff(at);
  return keys.length > 0 && keys.every((k) => keyDate(k) < since);
}
