// Dependency-free self-check for navHide.ts. No test framework by design
// (mirrors fmtPx.check.ts).
//
// Run:
//   npx tsc src/navHide.ts src/navHide.check.ts --outDir /tmp/nh \
//     --module commonjs --target es2020 --lib es2020,dom --skipLibCheck \
//   && node /tmp/nh/navHide.check.js
import { navStep, type NavScroll } from "./navHide";

function eq(a: unknown, b: unknown, msg: string) {
  if (a !== b) throw new Error(`${msg}: expected ${b}, got ${a}`);
}
const run = (start: NavScroll, ys: number[]) => ys.reduce(navStep, start);
const shown = (anchor: number): NavScroll => ({ hidden: false, anchor });
const hid = (anchor: number): NavScroll => ({ hidden: true, anchor });

eq(navStep(shown(200), 260).hidden, true, "scroll down hides");
eq(navStep(hid(260), 200).hidden, false, "scroll up shows");
eq(navStep(hid(300), 304).hidden, true, "jitter keeps hidden");
eq(navStep(shown(300), 296).hidden, false, "jitter keeps shown");
eq(navStep(hid(500), 40).hidden, false, "top zone always shows");
eq(navStep(hid(10), -30).hidden, false, "rubber-band above top shows");
// slow drags (a few px per frame) must accumulate against the anchor, not reset it
eq(run(shown(300), [304, 308, 312]).hidden, true, "slow scroll down hides");
eq(run(hid(1500), [1496, 1492, 1488]).hidden, false, "slow scroll up shows");
eq(run(shown(300), [304, 300, 304, 300]).hidden, false, "back-and-forth jitter never hides");

console.log("navHide.check: ok");
