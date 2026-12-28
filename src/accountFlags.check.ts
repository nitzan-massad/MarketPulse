// Dependency-free self-check for accountFlags.ts.
// Run:
//   npx tsc src/accountFlags.ts src/accountFlags.check.ts --outDir /tmp/af --module commonjs --target es2020 --lib es2020,dom --skipLibCheck && node /tmp/af/accountFlags.check.js
import { emailHash, hasFlag } from "./accountFlags";

let fails = 0;
const assert = (cond: boolean, msg: string) => { if (!cond) { fails++; console.error("FAIL:", msg); } };

(async () => {
  assert((await emailHash("abc")) === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "sha-256 of abc");
  assert((await emailHash("  ABC ")) === (await emailHash("abc")), "trims and lowercases");
  assert(await hasFlag("savedFilters", "dev@localhost"), "dev user has the flag");
  assert(await hasFlag("savedFilters", "DEV@localhost"), "case-insensitive");
  assert(!(await hasFlag("savedFilters", "someone@example.com")), "others do not");
  assert(!(await hasFlag("savedFilters", null)), "signed out does not");
  assert(!(await hasFlag("savedFilters", "")), "empty email does not");
  assert(await hasFlag("push", "dev@localhost"), "push is open to the testers");
  assert(!(await hasFlag("push", "someone@example.com")), "and to nobody else");
  if (fails) process.exit(1);
  console.log("accountFlags: all checks pass");
})();
