// Dependency-free self-check for realVisitor.ts. No test framework by design.
//
// Run:
//   npx tsc src/realVisitor.ts src/realVisitor.check.ts --outDir /tmp/rv \
//     --module commonjs --target es2020 --lib es2020,dom --skipLibCheck \
//   && node /tmp/rv/realVisitor.check.js
import { isRealVisitor } from "./realVisitor";

let failed = 0;
function eq(label: string, got: unknown, want: unknown): void {
  if (got !== want) { failed++; console.error(`FAIL ${label}: got ${got}, want ${want}`); }
}

eq("prod host", isRealVisitor("marketpulse-app.web.app", false), true);
eq("prod host, webdriver undefined", isRealVisitor("marketpulse-app.web.app", undefined), true);
eq("webdriver on prod", isRealVisitor("marketpulse-app.web.app", true), false);
eq("localhost (npm run preview)", isRealVisitor("localhost", false), false);
eq("127.0.0.1", isRealVisitor("127.0.0.1", false), false);
eq("127.x loopback", isRealVisitor("127.1.2.3", false), false);
eq("ipv6 loopback", isRealVisitor("[::1]", false), false);
eq("0.0.0.0", isRealVisitor("0.0.0.0", false), false);
eq("*.localhost", isRealVisitor("app.localhost", false), false);
eq("no hostname (non-browser)", isRealVisitor(undefined, undefined), false);
eq("empty hostname", isRealVisitor("", false), false);
eq("lookalike host is real", isRealVisitor("localhost.example.com", false), true);

if (failed) { console.error(`${failed} realVisitor check(s) failed`); process.exit(1); }
console.log("realVisitor checks passed");
