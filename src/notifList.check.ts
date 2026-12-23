// Dependency-free self-check for notifList.ts (RTDB notifications -> the bell's list).
// Run:
//   npx tsc src/notifList.ts src/notifList.check.ts --outDir /tmp/notifList --module commonjs --target es2020 \
//     --lib es2020,dom --skipLibCheck && node /tmp/notifList/notifList.check.js
import { notifList } from "./notifList";

let failed = 0;
function eq(label: string, got: unknown, want: unknown): void {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { failed++; console.error(`FAIL ${label}: got ${g}, want ${w}`); }
  else console.log(`ok   ${label}`);
}
eq("nothing stored", notifList(null), []);
eq("newest first, with ids", notifList({ a: { ticker: "A", at: 1, type: "review" }, b: { ticker: "B", at: 2, type: "review" } }).map((n) => n.id), ["b", "a"]);
eq("rows from before `type` are price alerts", notifList({ a: { ticker: "A", at: 1 } })[0].type, "price");
// the hourly push run stamps `pushed` on an entry the user cleared a moment earlier
eq("a leftover stamp is not a notification", notifList({ a: { pushed: 5 }, b: { ticker: "B", at: 2 } }).map((n) => n.id), ["b"]);

if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
