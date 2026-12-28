// Pure helper for the 1-day intraday chart's session state. No React (only quotes.ts's clock rules),
// so it can be unit-checked — see chartSession.check.ts.
//
// The 1D feed (CNBC 5-minute bars, regular hours) can span more than one session (Twelve
// Data's fallback feed always does mid-session). Keeping only the latest session lets the
// chart draw a fixed 9:30–16:00 axis (9:30–13:00 on a half day) with the untraded remainder shaded.
import { sessionClose } from "./quotes";

export const SESSION_OPEN = 9 * 60 + 30; // 9:30 -> 570

/** Intraday bars without the prints after their own day's close; daily stamps pass through. Both
 *  feeds are trimmed to 16:00, so a half day still carries 13:05-15:55 after-hours prints.
 *  Nothing left -> null (no series). */
export function trimToClose(s: { closes: number[]; stamps: string[] }): { closes: number[]; stamps: string[] } | null {
  const keep = s.stamps.map((x) => {
    const [d, t] = x.split(" ");
    if (!t) return true;
    const [hh, mm] = t.split(":").map(Number);
    return hh * 60 + mm <= sessionClose(d);
  });
  const closes = s.closes.filter((_, i) => keep[i]);
  return closes.length ? { closes, stamps: s.stamps.filter((_, i) => keep[i]) } : null;
}

export interface SessionSlice {
  closes: number[];
  mins: number[]; // minute-of-day per kept bar, parallel to closes
  dStart: number; // x-domain start (minutes)
  dEnd: number; // x-domain end (minutes)
  lastMin: number; // minute of the latest bar ("now")
  live: boolean; // market is open RIGHT NOW -> partial session, shade the remainder
  date: string; // the kept session's "YYYY-MM-DD"
}

// Wall-clock "now" in US-Eastern (where the US bars are stamped).
export interface EasternNow {
  date: string; // "YYYY-MM-DD"
  min: number; // minute-of-day
}

// closes/stamps are parallel, oldest-first; stamps are "YYYY-MM-DD HH:MM".
// `now` is the current US-Eastern wall clock; pass null when unknown (never claims live).
// Returns null when the stamps aren't intraday-parseable or there are too few bars,
// so the caller can fall back to the plain index-based chart.
export function sessionSlice(closes: number[], stamps: string[], now: EasternNow | null): SessionSlice | null {
  // One bar is enough: at 9:30-9:35 today's session has exactly one (a dot, then the line grows).
  if (closes.length !== stamps.length || closes.length < 1) return null;
  const parsed = stamps.map((s) => {
    const [d, t] = (s || "").split(" ");
    if (!t) return null;
    const [hh, mm] = t.split(":").map(Number);
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
    return { d, min: hh * 60 + mm };
  });
  if (parsed.some((p) => p === null)) return null;
  const p = parsed as { d: string; min: number }[];
  const lastDate = p[p.length - 1].d;
  const close = sessionClose(lastDate);
  const keep: number[] = [];
  for (let i = 0; i < p.length; i++) if (p[i].d === lastDate) keep.push(i);
  if (!keep.length) return null;
  const mins = keep.map((i) => p[i].min);
  const lastMin = mins[mins.length - 1];
  // Live ONLY if the latest bar is today's session AND the Eastern clock is inside
  // regular hours. On any non-trading day there's no bar dated today -> not live,
  // so an illiquid stock whose last print was before 16:00 no longer reads as open.
  const live = !!now && lastDate === now.date && now.min >= SESSION_OPEN && now.min < close;
  return {
    closes: keep.map((i) => closes[i]),
    mins,
    dStart: Math.min(SESSION_OPEN, mins[0]),
    dEnd: Math.max(close, lastMin),
    lastMin,
    live,
    date: lastDate,
  };
}

// Is the US market open right now? Weekday + regular hours in Eastern, half days included. (Holidays aren't
// modeled — a rare weekday false-positive — but weekends/nights are correct.)
export function marketOpen(now: EasternNow = easternNow()): boolean {
  const [y, m, d] = now.date.split("-").map(Number);
  const dow = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12)).getUTCDay(); // 0=Sun … 6=Sat
  return dow >= 1 && dow <= 5 && now.min >= SESSION_OPEN && now.min < sessionClose(now.date);
}

// Current US-Eastern wall clock, via Intl (handles DST). Browser/Node both have Date here.
export function easternNow(): EasternNow {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date());
  const g: Record<string, string> = {};
  for (const x of parts) g[x.type] = x.value;
  let hh = parseInt(g.hour, 10);
  if (hh === 24) hh = 0; // some engines emit 24 at midnight
  return { date: `${g.year}-${g.month}-${g.day}`, min: hh * 60 + parseInt(g.minute, 10) };
}

// Index of the point whose x is nearest to `x` — drives the chart scrubber, so a drag
// always snaps to a real data point. `xs` is ascending; returns -1 when empty.
export function nearestIndex(xs: readonly number[], x: number): number {
  if (!xs.length) return -1;
  let best = 0;
  let bestD = Math.abs(xs[0] - x);
  for (let i = 1; i < xs.length; i++) {
    const d = Math.abs(xs[i] - x);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

// minute-of-day -> "H:MM" (no timezone math; the exchange stamps are already local to it)
export function fmtMin(min: number): string {
  const h = Math.floor(min / 60);
  const m = ("" + (min % 60)).padStart(2, "0");
  return `${h}:${m}`;
}
