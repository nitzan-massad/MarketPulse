import { useEffect, useState } from "react";
import tldrsUrl from "./data/company-tldrs.json?url";

// One-line "what it does" per ticker, written by ci/company-tldr.mjs: { T: [hash, line|null] }.
// Shared by the alerts list; fetched on first use, once. ponytail: no retry — a miss shows no line.
let MAP: Record<string, [string, string | null]> | null = null;
let loading: Promise<void> | null = null;

function load(): Promise<void> {
  loading ??= fetch(tldrsUrl)
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}))
    .then((j) => void (MAP = j));
  return loading;
}

/** The summary line for a ticker, or null until loaded / when there is none. */
export function tldrOf(t: string): string | null {
  return MAP?.[t]?.[1] ?? null;
}

/** Loads the summaries when `on` first turns true; returns true once they are in. */
export function useTldrs(on: boolean): boolean {
  const [ready, setReady] = useState(MAP != null);
  useEffect(() => {
    if (!on || ready) return;
    let live = true;
    void load().then(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, [on, ready]);
  return ready;
}
