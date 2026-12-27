// Dependency-free self-check for tour.ts (first-visit tour placement and gating).
// Run:
//   npx tsc src/tour.ts src/tour.check.ts --outDir /tmp/tour --module commonjs --target es2020 \
//     --lib es2020,dom --skipLibCheck && node /tmp/tour/tour.check.js
import { isReturningVisitor, adoptAnonTour, placeCard, shouldShowTour, TOUR_STEPS } from "./tour";

let failed = 0;
function eq(label: string, got: unknown, want: unknown): void {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { failed++; console.error(`FAIL ${label}: got ${g}, want ${w}`); }
  else console.log(`ok   ${label}`);
}
eq("adopt: seen signed out, nobody else here", adoptAnonTour("A", "done", ["mp_tour_v1", "x"]), "done");
eq("adopt: not seen", adoptAnonTour("A", null, []), null);
eq("adopt: another account used the tour here", adoptAnonTour("A", "done", ["mp_tour_v1", "mp_tour_v1:B"]), null);
eq("adopt: own key doesn't block", adoptAnonTour("A", "skip", ["mp_tour_v1:A"]), "skip");
const vp = { w: 375, h: 812 }, card = { w: 300, h: 150 };

// no target: centred
eq("welcome is centred", placeCard(null, card, vp), { x: 37.5, y: 331, side: "none", arrowX: 150 });
// bell top-right on a phone: card goes below, clamped inside the right edge, arrow under the bell
const bell = { x: 330, y: 10, w: 36, h: 36 };
const b = placeCard(bell, card, vp);
eq("bell: below", b.side, "top");
eq("bell: clamped to right edge", b.x, 375 - 12 - 300);
eq("bell: arrow kept off the card corner", b.arrowX, 300 - 18);
// a row near the bottom: card goes above
eq("low row: above", placeCard({ x: 16, y: 700, w: 340, h: 56 }, card, vp).side, "bottom");
// desktop rail, full height: beside it
const rail = placeCard({ x: 0, y: 0, w: 72, h: 800 }, card, { w: 1280, h: 800 });
eq("rail: to the right", rail.x, 84);
// gating
const calm = { cameFromLink: false, overlayOpen: false };
eq("first visit home: show", shouldShowTour(null, "table", calm), true);
eq("seen (done): hide", shouldShowTour("done", "table", calm), false);
eq("seen (skip): hide", shouldShowTour("skip", "table", calm), false);
eq("visit began on a shared link: hide", shouldShowTour(null, "table", { ...calm, cameFromLink: true }), false);
eq("a stock / sign-in / mood panel is open: hide", shouldShowTour(null, "table", { ...calm, overlayOpen: true }), false);
eq("other section: hide", shouldShowTour(null, "best", calm), false);
eq("signed-in bell text doesn't ask to sign in", /sign in/i.test(TOUR_STEPS.find((s) => s.id === "bell")!.bodyIn ?? "sign in"), false);
// copy stays short (owner asked for short, clear text)
eq("every body under 70 chars", TOUR_STEPS.every((s) => s.body.length <= 70), true);
eq("every signed-in body under 70 chars", TOUR_STEPS.every((s) => (s.bodyIn ?? "").length <= 70), true);
eq("no 'usual' wording", TOUR_STEPS.some((s) => /usual/i.test(s.title + s.body + (s.bodyIn ?? ""))), false);

// existing users: any key the app wrote before the tour shipped
eq("brand-new browser: not returning", isReturningVisitor([]), false);
eq("only this visit's flags: not returning", isReturningVisitor(["mp:ff", "mp_visits", "mp_tour_v1"]), false);
eq("had filters saved: returning", isReturningVisitor(["mp_filters"]), true);
eq("was signed in here: returning", isReturningVisitor(["mp_auth_user", "mp:ff"]), true);

if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log("tour.check: all passed");
