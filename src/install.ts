// "Add to home screen": when to offer it, kept pure so install.check.ts can test it without a browser.
// Offered once the person has come back VISITS_BEFORE times (one count per browser session),
// never inside the installed app, and not again for SNOOZE_DAYS after "Not now".

export const VISITS_BEFORE = 5;
export const SNOOZE_DAYS = 14;
export const VISITS_KEY = "mp_visits";
export const A2HS_KEY = "mp_a2hs"; // "done", or the ms time until which it stays quiet

export type Platform = "prompt" | "ios" | "none"; // a browser install prompt / iPhone steps / can't install

export function shouldOffer(o: {
  visits: number;
  stored: string | null;
  standalone: boolean;
  platform: Platform;
  now: number;
}): boolean {
  if (o.standalone || o.platform === "none") return false;
  if (o.visits < VISITS_BEFORE) return false;
  if (o.stored === "done") return false;
  const until = Number(o.stored);
  if (o.stored != null && Number.isFinite(until) && until > o.now) return false;
  return true;
}

export const snoozeUntil = (now: number): string => String(now + SNOOZE_DAYS * 86400000);

/** iPhone / iPad Safari: no install prompt exists there, so the card shows the two taps instead. */
export function isIos(ua: string, maxTouch: number, platform: string): boolean {
  return /iPhone|iPad|iPod/.test(ua) || (platform === "MacIntel" && maxTouch > 1); // iPadOS reports a Mac
}
