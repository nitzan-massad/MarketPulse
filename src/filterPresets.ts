// Saved filters: named filter sets a signed-in user switches between with one tap.
// Pure rules only (no React, no Firebase) so filterPresets.check.ts can run them;
// the hook that stores them is useFilterPresets.ts (RTDB /presets/<uid>).

/** The toolbar filters a preset holds (same keys as SavedFilters, minus legacy ones). */
export interface FilterSet {
  sectors: string[];
  sectorsExc: string[];
  consensuses: string[];
  consensusesExc: string[];
  cap: number;
  marks: string[];
}

export interface Preset {
  id: string;
  name: string;
  f: FilterSet;
}

// ponytail: a hard cap keeps the chip row to two lines on a phone; a "More" menu is the upgrade path.
export const MAX_PRESETS = 8;
export const MAX_NAME = 24;

/** Trim, collapse spaces, cut to MAX_NAME. */
export function cleanName(s: string): string {
  return s.replace(/\s+/g, " ").trim().slice(0, MAX_NAME).trim();
}

const strs = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/** Any stored value -> a valid FilterSet (missing keys become "any"). */
export function cleanSet(v: unknown): FilterSet {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return {
    sectors: strs(o.sectors),
    sectorsExc: strs(o.sectorsExc),
    consensuses: strs(o.consensuses),
    consensusesExc: strs(o.consensusesExc),
    cap: typeof o.cap === "number" && Number.isFinite(o.cap) ? o.cap : 0,
    marks: strs(o.marks),
  };
}

/** The stored list (RTDB may hand back an array or an index-keyed object) -> clean presets. */
export function parsePresets(v: unknown): Preset[] {
  const arr = Array.isArray(v) ? v : v && typeof v === "object" ? Object.values(v) : [];
  const out: Preset[] = [];
  for (const p of arr) {
    if (!p || typeof p !== "object") continue;
    const o = p as Record<string, unknown>;
    const name = typeof o.name === "string" ? cleanName(o.name) : "";
    if (typeof o.id !== "string" || !o.id || !name) continue;
    if (out.some((q) => q.id === o.id)) continue;
    out.push({ id: o.id, name, f: cleanSet(o.f) });
    if (out.length === MAX_PRESETS) break;
  }
  return out;
}

const key = (f: FilterSet) =>
  JSON.stringify([
    [...f.sectors].sort(),
    [...f.sectorsExc].sort(),
    [...f.consensuses].sort(),
    [...f.consensusesExc].sort(),
    f.cap,
    [...f.marks].sort(),
  ]);

/** Same filters, whatever order the chips were picked in. */
export function sameSet(a: FilterSet, b: FilterSet): boolean {
  return key(a) === key(b);
}

/** No filter at all: nothing worth saving. */
export function isEmptySet(f: FilterSet): boolean {
  return sameSet(f, cleanSet({}));
}

export type AddResult = { list: Preset[]; err?: "name" | "empty" | "full" };

/**
 * Save the current filters under `name`. A name already in the list (any case) is
 * overwritten in place, so "save again" updates a preset rather than duplicating it.
 */
export function addPreset(list: Preset[], name: string, f: FilterSet, id: string): AddResult {
  const n = cleanName(name);
  if (!n) return { list, err: "name" };
  if (isEmptySet(f)) return { list, err: "empty" };
  const i = list.findIndex((p) => p.name.toLowerCase() === n.toLowerCase());
  if (i >= 0) return { list: list.map((p, j) => (j === i ? { ...p, name: n, f: cleanSet(f) } : p)) };
  if (list.length >= MAX_PRESETS) return { list, err: "full" };
  return { list: [...list, { id, name: n, f: cleanSet(f) }] };
}

export function removePreset(list: Preset[], id: string): Preset[] {
  return list.filter((p) => p.id !== id);
}

/** The preset matching the current filters, if any (the chip shown as selected). */
export function activePreset(list: Preset[], f: FilterSet): Preset | undefined {
  return list.find((p) => sameSet(p.f, f));
}
