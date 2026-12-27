// First-visit tour: the pure half (which steps, where the card sits, whether to show).
// The component (components/Tour.tsx) only measures the page and draws.

export interface TourStep {
  id: string;
  /** CSS selectors tried in order; the first one that is on screen is the step's target.
   *  Empty = a centred card with no target (the welcome). A step whose selectors all miss
   *  (say, the desktop rail on a phone) is skipped. */
  sel: string[];
  title: string;
  body: string;
  /** Text for someone already signed in, where `body` asks them to sign in. */
  bodyIn?: string;
}

export const TOUR_KEY = "mp_tour_v1";

/** Keys the app has written since well before the tour shipped (2026-12-21). One of them at boot
 *  means this browser has been here before: an existing user, who never gets the first-visit tour. */
const RETURNING_KEYS = ["mp_filters", "mp_watchlist", "mp_colw", "mp_recent", "mp_auth_user", "mp_review_seen",
  "mp_notifs", "mp_notifs_cache", "mp_watch_meta", "mp_marks"];
export function isReturningVisitor(keys: string[]): boolean {
  return keys.some((k) => RETURNING_KEYS.includes(k));
}
/** Read once, as the first module main.tsx loads, before anything this visit writes a key. */
export const RETURNING_AT_BOOT: boolean = (() => {
  try {
    return typeof localStorage !== "undefined" && isReturningVisitor(Object.keys(localStorage));
  } catch {
    return false;
  }
})();

export const TOUR_STEPS: TourStep[] = [
  { id: "hello", sel: [], title: "Welcome to Market Pulse", body: "US stocks ranked by analysts, our Pulse Score and AI. Quick tour?" },
  { id: "menu", sel: ['.sp-burger', '.sp-nav'], title: "Menu", body: "Stocks, Best picks, New stocks and your Watchlist." },
  { id: "best", sel: ['[data-tour="nav-best"]'], title: "Best picks", body: "Stocks that pass our 3 tests: analysts, Pulse Score and AI." },
  { id: "search", sel: [".sp-topsearch"], title: "Search", body: "Find any US stock by name or ticker." },
  { id: "mood", sel: [".sp-topmood"], title: "Market mood", body: "Are investors fearful or greedy today?" },
  { id: "bell", sel: [".sp-topbell"], title: "Alerts", body: "Sign in to hear about new analyst ratings on stocks you follow.", bodyIn: "New analyst ratings on stocks you follow show up here." },
  { id: "tabs", sel: ["#tabs"], title: "Rank the list", body: "By analysts' target, Pulse Score or AI score." },
  { id: "row", sel: ["tbody tr.row-open"], title: "Open a stock", body: "Tap any row for targets, scores and the chart." },
  { id: "watch", sel: ['[data-tour="nav-watch"]'], title: "Watchlist", body: "Tap ☆ on a stock to keep it here." },
];

export interface Box { x: number; y: number; w: number; h: number }

/** Where the card goes: under the target if it fits, else above, else centred. The card is
 *  kept `pad` px inside the viewport horizontally. Returns the card's top-left and which side
 *  the arrow points from, plus the arrow's x inside the card. */
export function placeCard(
  target: Box | null,
  card: { w: number; h: number },
  vp: { w: number; h: number },
  gap = 12,
  pad = 12,
): { x: number; y: number; side: "top" | "bottom" | "none"; arrowX: number } {
  if (!target) return { x: (vp.w - card.w) / 2, y: (vp.h - card.h) / 2, side: "none", arrowX: card.w / 2 };
  const cx = target.x + target.w / 2;
  const x = Math.min(Math.max(cx - card.w / 2, pad), Math.max(pad, vp.w - pad - card.w));
  const arrowX = Math.min(Math.max(cx - x, 18), card.w - 18);
  const below = target.y + target.h + gap;
  if (below + card.h <= vp.h - pad) return { x, y: below, side: "top", arrowX };
  const above = target.y - gap - card.h;
  if (above >= pad) return { x, y: above, side: "bottom", arrowX };
  // a tall target (the desktop rail): beside it, to the right
  const right = target.x + target.w + gap;
  if (right + card.w <= vp.w - pad) {
    return { x: right, y: Math.min(Math.max(target.y, pad), vp.h - pad - card.h), side: "none", arrowX: card.w / 2 };
  }
  return { x, y: (vp.h - card.h) / 2, side: "none", arrowX };
}

/** Show the tour on a first visit to the home list only. Never when the visit began on a link
 *  to something (a shared stock, the mood panel): that stock can take seconds to resolve, so
 *  "no stock open yet" is not proof there won't be one. Never over another overlay either. */
export function shouldShowTour(
  seen: string | null,
  nav: string,
  opts: { cameFromLink: boolean; overlayOpen: boolean },
): boolean {
  return seen == null && nav === "table" && !opts.cameFromLink && !opts.overlayOpen;
}

/** On sign-in: the tour this browser saw signed out counts for `uid` too, unless another
 *  account has used the tour here (a shared browser), where it may not have been them.
 *  `keys` = every localStorage key. Returns the flag to adopt, or null. */
export function adoptAnonTour(uid: string, anon: string | null, keys: string[]): string | null {
  if (anon == null) return null;
  const mine = `${TOUR_KEY}:${uid}`;
  return keys.some((k) => k.startsWith(`${TOUR_KEY}:`) && k !== mine) ? null : anon;
}
