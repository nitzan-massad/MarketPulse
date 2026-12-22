// Dependency-free self-check for install.ts (when to offer "Add to home screen").
// Run:
//   npx tsc src/install.ts src/install.check.ts --outDir /tmp/install --module commonjs --target es2020 \
//     --lib es2020,dom --skipLibCheck && node /tmp/install/install.check.js
import { isIos, shouldOffer, snoozeUntil, VISITS_BEFORE } from "./install";

let failed = 0;
function eq(label: string, got: unknown, want: unknown): void {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { failed++; console.error(`FAIL ${label}: got ${g}, want ${w}`); }
  else console.log(`ok   ${label}`);
}
const now = 1_800_000_000_000;
const base = { visits: VISITS_BEFORE, stored: null, standalone: false, platform: "prompt" as const, now };

eq("5th visit offers", shouldOffer(base), true);
eq("4th visit waits", shouldOffer({ ...base, visits: VISITS_BEFORE - 1 }), false);
eq("installed app never offers", shouldOffer({ ...base, standalone: true }), false);
eq("no way to install, no offer", shouldOffer({ ...base, platform: "none" }), false);
eq("iPhone offers the steps", shouldOffer({ ...base, platform: "ios" }), true);
eq("added: never again", shouldOffer({ ...base, stored: "done" }), false);
eq("not now: quiet while snoozed", shouldOffer({ ...base, stored: snoozeUntil(now) }), false);
eq("not now: back after the snooze", shouldOffer({ ...base, now: now + 15 * 86400000, stored: snoozeUntil(now) }), true);
eq("iPhone UA", isIos("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", 5, "iPhone"), true);
eq("iPad as Mac", isIos("Mozilla/5.0 (Macintosh)", 5, "MacIntel"), true);
eq("Mac desktop", isIos("Mozilla/5.0 (Macintosh)", 0, "MacIntel"), false);
eq("Android", isIos("Mozilla/5.0 (Linux; Android 15)", 5, "Linux armv8l"), false);

if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
