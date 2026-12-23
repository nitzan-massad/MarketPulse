// Dependency-free self-check for filterPresets.ts (saved filters).
// Run:
//   npx tsc src/filterPresets.ts src/filterPresets.check.ts --outDir /tmp/fp --module commonjs --target es2020 \
//     --lib es2020,dom --skipLibCheck && node /tmp/fp/filterPresets.check.js
import { activePreset, addPreset, cleanName, cleanSet, isEmptySet, MAX_PRESETS, parsePresets, removePreset, sameSet } from "./filterPresets";

let failed = 0;
function eq(label: string, got: unknown, want: unknown): void {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { failed++; console.error(`FAIL ${label}: got ${g}, want ${w}`); }
  else console.log(`ok   ${label}`);
}

const bio = cleanSet({ sectors: ["Healthcare"], consensuses: ["StrongBuy", "Buy"] });
const big = cleanSet({ cap: 10e9 });

eq("name trimmed and collapsed", cleanName("  Biotech   buys "), "Biotech buys");
eq("name cut to 24", cleanName("x".repeat(40)).length, 24);
eq("missing keys read as any", cleanSet({ cap: "5" }), { sectors: [], sectorsExc: [], consensuses: [], consensusesExc: [], cap: 0, marks: [] });
eq("empty set", isEmptySet(cleanSet({})), true);
eq("order does not matter", sameSet(bio, cleanSet({ sectors: ["Healthcare"], consensuses: ["Buy", "StrongBuy"] })), true);
eq("different cap differs", sameSet(bio, { ...bio, cap: 2e9 }), false);

let r = addPreset([], "Biotech buys", bio, "a");
eq("add", r.list.map((p) => p.name), ["Biotech buys"]);
eq("blank name refused", addPreset(r.list, "   ", big, "b").err, "name");
eq("no filters refused", addPreset(r.list, "All", cleanSet({}), "b").err, "empty");
r = addPreset(r.list, "big caps", big, "b");
r = addPreset(r.list, "BIOTECH BUYS", big, "c");
eq("same name (any case) overwrites in place", r.list.map((p) => [p.id, p.name, p.f.cap]), [["a", "BIOTECH BUYS", 10e9], ["b", "big caps", 10e9]]);

let full = r.list;
for (let i = full.length; i < MAX_PRESETS; i++) full = addPreset(full, `p${i}`, big, `id${i}`).list;
eq("cap reached", full.length, MAX_PRESETS);
eq("ninth refused", addPreset(full, "one more", big, "z").err, "full");
eq("ninth with an existing name still updates", addPreset(full, "p3", bio, "z").err, undefined);

eq("remove", removePreset(r.list, "a").map((p) => p.id), ["b"]);
eq("active preset by filters", activePreset([{ id: "a", name: "Bio", f: bio }], cleanSet({ consensuses: ["Buy", "StrongBuy"], sectors: ["Healthcare"] }))?.id, "a");
eq("no active preset", activePreset([{ id: "a", name: "Bio", f: bio }], big), undefined);

eq("parse: RTDB object form, junk dropped, dupes dropped",
  parsePresets({ 0: { id: "a", name: " Bio ", f: { cap: 1 } }, 1: { id: "a", name: "dup" }, 2: { name: "no id" }, 3: null }).map((p) => [p.id, p.name, p.f.cap]),
  [["a", "Bio", 1]]);
eq("parse: null", parsePresets(null), []);

if (failed) { console.error(`${failed} failed`); process.exit(1); }
