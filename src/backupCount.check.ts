// Dependency-free self-check for backupCount.ts. No test framework by design.
//   npx tsc src/backupCount.ts src/backupCount.check.ts --outDir /tmp/bc \
//     --module commonjs --target es2020 --strict --skipLibCheck \
//   && node /tmp/bc/backupCount.check.js
import { countBackup, setBackupSink } from "./backupCount";

let failed = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { failed++; console.error(`FAIL ${name}: got ${g}, want ${w}`); }
};
const got: unknown[] = [];

countBackup("missing", "table", "VRNS");
countBackup("missing", "modal", "VRNS");
countBackup("outage", "table");
eq("nothing is sent before analytics loads", got, []);
setBackupSink((e, p) => got.push([e, p]));
eq("early events are kept, one per ticker", got, [
  ["finnhub_backup_missing", { ticker: "VRNS", where: "table" }],
  ["finnhub_backup_outage", { where: "table" }],
]);
got.length = 0;
countBackup("outage", "table");
countBackup("missing", "table", "RPID");
countBackup("search", "search");
eq("later events go straight out, repeats do not", got, [
  ["finnhub_backup_missing", { ticker: "RPID", where: "table" }],
  ["finnhub_backup_search", { where: "search" }],
]);

if (failed) { console.error(`${failed} backupCount check(s) failed`); process.exit(1); }
console.log("backupCount checks passed");
