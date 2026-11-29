// Phone bottom bar: hide while scrolling down, show again on scroll up.
// Pure so navHide.check.ts can cover it without React.

export const NAV_TOP_ZONE = 80; // px from the top where the bar is always shown
export const NAV_JITTER = 8; // px of movement ignored (iOS rubber-band, tiny drags)

export interface NavScroll {
  hidden: boolean;
  anchor: number; // scrollY at the last decision; slow drags accumulate against it
}

export function navStep(s: NavScroll, y: number): NavScroll {
  if (y < NAV_TOP_ZONE) return { hidden: false, anchor: y };
  const d = y - s.anchor;
  if (d > NAV_JITTER) return { hidden: true, anchor: y };
  if (d < -NAV_JITTER) return { hidden: false, anchor: y };
  return s;
}
