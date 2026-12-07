// Self-check for route.ts: every URL form round-trips, and junk falls back to the bare table
// instead of opening something. Run with `npm test`, or:
//   npx tsc src/route.ts src/route.check.ts --outDir /tmp/rt \
//     --module commonjs --target es2020 --lib es2020,dom --skipLibCheck \
//   && node /tmp/rt/route.check.js
import { parseRoute, routeUrl, type Route } from "./route";

let failed = 0;
function eq(label: string, got: unknown, want: unknown): void {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) {
    failed++;
    console.error(`FAIL ${label}\n  got:  ${g}\n  want: ${w}`);
  }
}

const parse = (url: string, base = "/"): Route => {
  const u = new URL(url, "https://x.test");
  return parseRoute(u.pathname, u.hash, base);
};

// 1. round trips: parse(url) -> build == url
for (const url of ["/", "/best", "/new", "/watch", "/feed", "/s/AAPL", "/s/TSM/pe", "/s/BRK.B/fc", "/#!feargreed", "/watch#!feargreed"]) {
  eq(`round trip ${url}`, routeUrl(parse(url), "/"), url);
}

// 2. what a URL means
eq("stock target", parse("/s/aapl").target, { kind: "ticker", id: "AAPL" });
eq("legacy hash link still opens the stock", parse("/#AAPL").target, { kind: "ticker", id: "AAPL" });
eq("legacy hash becomes the path form", routeUrl(parse("/#TSM/pe"), "/"), "/s/TSM/pe");
eq("a hash symbol beats the path", parse("/s/AAPL#MSFT").target, { kind: "ticker", id: "MSFT" });
eq("a panel hash does not replace a stock path", parse("/s/AAPL#!feargreed").target, { kind: "ticker", id: "AAPL" });
eq("/s/ nav is the table", parse("/s/AAPL").nav, "table");
eq("trailing slash", parse("/watch/").nav, "watch");
eq("query is ignored", parse("/best?utm_source=x").nav, "best");

// 3. junk falls back
eq("unknown section", parse("/nope"), { nav: "table", target: null });
eq("bad ticker", parse("/s/123").target, null);
eq("unrelated hash", parse("/#section-2").target, null);

// 4. a non-root base
eq("base round trip", routeUrl(parse("/MarketPulse/watch", "/MarketPulse/"), "/MarketPulse/"), "/MarketPulse/watch");
eq("base stock", parse("/MarketPulse/s/NVDA", "/MarketPulse/").target, { kind: "ticker", id: "NVDA" });

if (failed) throw new Error(`${failed} route check(s) failed`);
console.log("route.check: all passed");
