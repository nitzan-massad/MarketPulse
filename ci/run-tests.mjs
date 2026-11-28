// The one command that runs every check in this repo: `npm test`.
//
// There is no test framework here by design (see ci/README.md → Tests). Every check is a
// plain script that asserts with `node:assert` (or a local `eq()` helper) and exits
// non-zero when it is unhappy. This runner's whole job is to FIND them, run each one in
// its own child process, and turn "one of them exited 1" into "the CI job is red".
//
// Discovery is by pattern, never a hardcoded list — drop in `ci/test-foo.mjs` or
// `src/bar.check.ts` and it is picked up with no edit here:
//   • ci/test-*.mjs      run directly on this Node
//   • src/*.check.ts     compiled first with the repo's own `typescript` devDependency
//   • ci/keep.mjs        module with a built-in self-check behind an `import.meta.url` guard
//
// Two rules it enforces beyond pass/fail:
//   1. A check that exits 0 having produced no output, or whose source contains no
//      assertion at all, is reported as FAIL — a silently-vacuous test is worse than no
//      test, because it reads green forever.
//   2. `.ts` imports from a `.mjs` check need native type stripping (Node >= 22.18).
//      On an older Node the runner says so in one line instead of leaking
//      ERR_UNKNOWN_FILE_EXTENSION. See ci/README.md for why the workflows pin Node 24.
//
// No network access, no writes outside node_modules/.tmp/.

import { execFile, spawnSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const CI_DIR = path.join(ROOT, "ci");
const SRC_DIR = path.join(ROOT, "src");
/** tsc output lands under node_modules (already gitignored, and `require("react")`
 *  resolves naturally from there — no NODE_PATH needed). */
const TS_OUT = path.join(ROOT, "node_modules", ".tmp", "checks");
const TSC = path.join(ROOT, "node_modules", "typescript", "bin", "tsc");
const TIMEOUT_MS = 120_000;
const rel = (p) => path.relative(ROOT, p) || p;

// ---------------------------------------------------------------- discovery --

const list = (dir, re) =>
  (existsSync(dir) ? readdirSync(dir) : []).filter((f) => re.test(f)).sort().map((f) => path.join(dir, f));

// SKIP_CHECKS=<regex on the path> leaves checks out. Only for a run that provably cannot affect
// them — the lite track run skips post-compose (8s rasterising post images it never touches).
// site.yml never sets it; its data gate uses ONLY_CHECKS (`npm run check:data`) instead.
const SKIP = process.env.SKIP_CHECKS ? new RegExp(process.env.SKIP_CHECKS) : null;
// ONLY_CHECKS=<regex on the path> runs just the matching checks (`npm run check:data`).
const ONLY = process.env.ONLY_CHECKS ? new RegExp(process.env.ONLY_CHECKS) : null;
const skipped = [];
const keep = (f) => (SKIP?.test(rel(f)) || (ONLY && !ONLY.test(rel(f))) ? (skipped.push(rel(f)), false) : true);
const mjsChecks = list(CI_DIR, /^test-.+\.mjs$/).filter(keep);
const tsChecks = list(SRC_DIR, /\.check\.ts$/).filter(keep);
const selfChecks = [path.join(CI_DIR, "keep.mjs")].filter(existsSync).filter(keep);

// -------------------------------------------------------- vacuity heuristics --

/** Drop block comments and `//` comments, whole-line AND trailing, so a commented-out
 *  assertion never counts toward the vacuity check below — `foo(); // assert(x)` used to.
 *  The `[^:]` guard is what keeps "https://…" intact: it requires the character before the
 *  `//` to not be a colon, so a URL scheme is never mistaken for a comment. */
const stripComments = (src) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .map((l) => l.replace(/(^|[^:])\/\/.*$/, "$1"))
    .join("\n");

const ASSERT_PATTERNS = [
  /\bassert\s*\(/g, // assert(cond, "msg")            — ci/keep.mjs
  /\bassert\s*\.\s*\w+\s*\(/g, // assert.equal(...)   — ci/test-*.mjs
  /\beq\s*\(/g, // eq("label", got, want)             — src/*.check.ts
  /\bexpect\s*\(/g, // in case a framework ever lands
  /\bthrow new \w*Error\b/g, // the `if (failed) throw` tail
];

function countAssertions(file) {
  let src;
  try {
    src = stripComments(readFileSync(file, "utf8"));
  } catch {
    return 0;
  }
  return ASSERT_PATTERNS.reduce((n, re) => n + (src.match(re)?.length ?? 0), 0);
}

/** Lines that look like a check reporting a satisfied expectation. Deliberately loose and
 *  NOT line-anchored, because the checks genuinely say it mid-line ("ai-scale OK — 344/351
 *  rows scored", "staleness queue: ok"). It is only ever a "prove it" hint — never a
 *  verdict — which is exactly why it needs the hard counterpart below. */
const EVIDENCE_RE = /\b(ok|OK|pass|PASS|passed)\b|✓/;

/** …the counterpart: a check that PRINTED a failure and still exited 0 is broken, and a
 *  stray "ok" elsewhere in its output would otherwise let EVIDENCE_RE wave it through.
 *  This one IS a verdict. Both markers are ones the checks in this repo actually emit
 *  (`FAIL <label>` from the src/*.check.ts `eq()` helper). */
const FAILURE_RE = /^\s*(FAIL|not ok)\b/m;

/** A `.mjs` check that imports a `.ts` module needs Node's native type stripping. */
const TS_IMPORT_RE = /(?:from|import\s*\(?)\s*["'][^"']+\.ts["']/;
const CAN_STRIP_TYPES = Boolean(process.features.typescript);

// ------------------------------------------------------------------ running --

/** @returns {{name:string, ok:boolean, ms:number, notes:string[], out:string}} */
async function runCheck(name, argv, { source, needsTypeStripping = false }) {
  const notes = [];
  const assertions = countAssertions(source);
  if (assertions === 0) {
    return { name, ok: false, ms: 0, out: "", notes: ["no assertion found in the source — vacuous check"] };
  }
  if (needsTypeStripping && !CAN_STRIP_TYPES) {
    return {
      name,
      ok: false,
      ms: 0,
      out: "",
      notes: [
        `imports a .ts module, which needs Node >= 22.18 native type stripping — this is ${process.version}`,
        "the CI workflows pin Node 24; upgrade locally (nvm install 24) or run this check on 24+",
      ],
    };
  }

  const t0 = Date.now();
  const r = await new Promise((resolve) =>
    execFile(process.execPath, argv, { cwd: ROOT, encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => resolve({
        stdout, stderr,
        status: err ? (typeof err.code === "number" ? err.code : null) : 0,
        signal: err?.signal ?? null,
        error: err && typeof err.code !== "number" ? err : null,
      })));
  const ms = Date.now() - t0;
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;

  if (r.error?.code === "ETIMEDOUT" || r.signal) {
    notes.push(r.signal ? `killed by ${r.signal} after ${TIMEOUT_MS / 1000}s` : String(r.error));
    return { name, ok: false, ms, out, notes };
  }
  if (r.status !== 0) {
    notes.push(`exited ${r.status}`);
    return { name, ok: false, ms, out, notes };
  }
  // exit 0 from here on — now look for signs it actually did something
  if (out.trim() === "") {
    notes.push("exited 0 without printing anything — cannot tell it ran; make it say so");
    return { name, ok: false, ms, out, notes };
  }
  if (FAILURE_RE.test(out)) {
    notes.push("printed a FAIL line but exited 0 — the check is not propagating its own failure");
    return { name, ok: false, ms, out, notes };
  }
  if (!EVIDENCE_RE.test(out)) {
    notes.push("exited 0 but printed no ok/pass line — verify it is not short-circuiting");
  }
  notes.push(`${assertions} assertion${assertions === 1 ? "" : "s"}`);
  return { name, ok: true, ms, out, notes };
}

// ------------------------------------------------------------------- report --

const results = [];
const t0 = Date.now();
const total = selfChecks.length + mjsChecks.length + tsChecks.length;

console.log(`MarketPulse checks — ${process.version} on ${process.platform}, ${total} discovered`);
console.log(
  `  ci/keep.mjs self-check: ${selfChecks.length}   ci/test-*.mjs: ${mjsChecks.length}   src/*.check.ts: ${tsChecks.length}`,
);
if (!CAN_STRIP_TYPES) {
  console.log(`  note: ${process.version} cannot import .ts (native type stripping needs >= 22.18)`);
}
if (skipped.length) console.log(`  skipped (SKIP_CHECKS/ONLY_CHECKS): ${skipped.join(", ")}`);
console.log("");

// src/*.check.ts import their subjects without a file extension ("./lib") and one pulls in
// React + JSX, so Node cannot load them directly even with type stripping — they get one
// tsc pass into a CommonJS out-dir. Flags mirror the `npx tsc …` lines in each file's header.
if (tsChecks.length) {
  if (!existsSync(TSC)) {
    console.error(`cannot compile src/*.check.ts: ${rel(TSC)} is missing — run \`npm ci\`\n`);
    process.exit(1);
  }
  rmSync(TS_OUT, { recursive: true, force: true });
  mkdirSync(TS_OUT, { recursive: true });
  // The repo root is "type": "module"; tsc emits CommonJS here, so mark the out-dir
  // explicitly or Node parses the emitted .js as ESM and dies on `exports`.
  writeFileSync(path.join(TS_OUT, "package.json"), '{ "type": "commonjs" }\n');

  const ct0 = Date.now();
  const c = spawnSync(
    process.execPath,
    [
      TSC, ...tsChecks,
      "--outDir", TS_OUT,
      "--rootDir", SRC_DIR,
      "--module", "commonjs",
      "--target", "es2020",
      "--lib", "es2020,dom",
      "--jsx", "react-jsx",
      // --strict, because tsconfig.json sets "strict": true and `npm run build` runs
      // `tsc && vite build` against it. Without this flag the DATA GATE compiled the
      // checks more permissively than the build it exists to protect: a posts.json with
      // several hook kinds passed `npm test` 29/29 and then failed the build with TS2352,
      // after the commit-and-push step had already put it on main. The gate must never be
      // weaker than the build.
      "--strict",
      "--esModuleInterop",
      "--resolveJsonModule",
      "--skipLibCheck",
    ],
    { cwd: ROOT, encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
  );
  const cms = Date.now() - ct0;
  if (c.status === 0) {
    console.log(`tsc  ${tsChecks.length} TypeScript check(s) compiled  ${(cms / 1000).toFixed(1)}s\n`);
  } else {
    // Record as its own failure but keep going: tsc emits despite type errors, so the
    // checks it did produce can still report real regressions in the same run.
    results.push({
      name: `tsc (${tsChecks.length} x src/*.check.ts)`,
      ok: false,
      ms: cms,
      out: `${c.stdout ?? ""}${c.stderr ?? ""}`,
      notes: [`tsc exited ${c.status}`],
    });
    console.log(`tsc  FAILED (exit ${c.status}) — running whatever it emitted anyway\n`);
  }
}

// Every check is its own process and none writes outside node_modules/.tmp, so they run
// side by side; results keep discovery order for the report.
const jobs = [
  ...selfChecks.map((f) => () => runCheck(rel(f), [f], { source: f })),
  ...mjsChecks.map((f) => () => runCheck(rel(f), [f], { source: f, needsTypeStripping: TS_IMPORT_RE.test(readFileSync(f, "utf8")) })),
  ...tsChecks.map((f) => () => {
    const js = path.join(TS_OUT, path.basename(f).replace(/\.ts$/, ".js"));
    if (!existsSync(js)) return { name: rel(f), ok: false, ms: 0, out: "", notes: ["tsc emitted no JavaScript for this file"] };
    return runCheck(rel(f), [js], { source: f });
  }),
];
const done = new Array(jobs.length);
let next = 0;
await Promise.all(Array.from({ length: Math.min(availableParallelism(), jobs.length) }, async () => {
  while (next < jobs.length) { const i = next++; done[i] = await jobs[i](); }
}));
results.push(...done);

const width = Math.max(0, ...results.map((r) => r.name.length));
for (const r of results) {
  const secs = `${(r.ms / 1000).toFixed(1)}s`.padStart(6);
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name.padEnd(width)} ${secs}  ${r.notes.join("; ")}`);
  if (!r.ok && r.out.trim()) {
    for (const line of r.out.trimEnd().split("\n")) console.log(`        | ${line}`);
  }
}

const failed = results.filter((r) => !r.ok);
const suspicious = results.filter((r) => r.ok && r.notes.some((n) => n.startsWith("exited 0 but")));
console.log("");
console.log(
  `${results.length} check(s): ${results.length - failed.length} passed, ${failed.length} failed` +
    ` in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
);
if (suspicious.length) console.log(`suspicious (passed, but prove it): ${suspicious.map((r) => r.name).join(", ")}`);
if (failed.length) {
  console.log(`FAILED: ${failed.map((r) => r.name).join(", ")}`);
  process.exit(1);
}
if (!results.length && ONLY) {
  console.error(`ONLY_CHECKS=${process.env.ONLY_CHECKS} matched no checks`);
  process.exit(1);
}
if (!results.length) {
  console.error("no checks discovered at all — ci/test-*.mjs and src/*.check.ts are both empty?");
  process.exit(1);
}
console.log("all checks passed");
