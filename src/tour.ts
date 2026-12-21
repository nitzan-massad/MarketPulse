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
}

export const TOUR_KEY = "mp_tour_v1";

export const TOUR_STEPS: TourStep[] = [
  { id: "hello", sel: [], title: "Welcome to Market Pulse", body: "US stocks ranked by analysts, our Pulse Score and AI. Quick tour?" },
  { id: "menu", sel: ['.sp-burger', '.sp-nav'], title: "Menu", body: "Stocks, Best picks, New stocks and your Watchlist." },
  { id: "best", sel: ['[data-tour="nav-best"]'], title: "Best picks", body: "Stocks that pass our 3 tests: analysts, Pulse Score and AI." },
  { id: "search", sel: [".sp-topsearch"], title: "Search", body: "Find any US stock by name or ticker." },
  { id: "mood", sel: [".sp-topmood"], title: "Market mood", body: "Are investors fearful or greedy today?" },
  { id: "bell", sel: [".sp-topbell"], title: "Alerts", body: "Sign in to hear about new analyst ratings on stocks you follow." },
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

/** Show the tour on a first visit to the home list only — never over a shared stock link. */
export function shouldShowTour(seen: string | null, nav: string, stockOpen: boolean): boolean {
  return seen == null && nav === "table" && !stockOpen;
}
