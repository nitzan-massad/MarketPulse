import type { User } from "firebase/auth";
import { useEffect, useRef } from "react";
import { DEV_AUTH, useFb } from "./watchlist";

// The toolbar filter state that follows a user around. Signed in -> Realtime
// DB at /filters/<uid> (syncs across devices, same as the watchlist); signed
// out -> this-device localStorage. Requires the matching DB rule:
//   "filters": { "$uid": {
//       ".read":  "auth != null && auth.uid === $uid",
//       ".write": "auth != null && auth.uid === $uid" } }
// Older single-select shape may still be in a user's localStorage/DB; App's
// applyFilters migrates it. Both key sets are optional here so a stale record
// still deserializes without throwing.
export interface SavedFilters {
  q: string;
  sectors?: string[];
  sectorsExc?: string[];
  /** legacy: true meant "exclude the selected sectors"; migrated to sectorsExc on load */
  sectorNot?: boolean;
  consensuses?: string[];
  consensusesExc?: string[];
  cap: number;
  /** subset of "up" | "down" | "none"; empty = all. */
  marks?: string[];
  /** legacy single choice: "all" | "up" | "down" | "reviewed" | "unseen"; migrated to marks */
  markFilter?: string;
  sector?: string; // legacy
  consensus?: string; // legacy
}

const LS_KEY = "mp_filters";

function readLocal(): SavedFilters | null {
  try {
    const v = JSON.parse(localStorage.getItem(LS_KEY) || "null");
    return v && typeof v === "object" ? (v as SavedFilters) : null;
  } catch {
    return null;
  }
}

export function useSavedFilters(
  user: User | null,
  filters: SavedFilters,
  onLoad: (f: SavedFilters) => void,
): void {
  // serialized value we last loaded or wrote — guards against the write→read→
  // write loop when a remote/local load triggers the save effect
  const lastSynced = useRef<string>("");
  // Set by a load, cleared by the next save. Effects run in declaration order, so on
  // mount the hydrate below calls onLoad (which only SCHEDULES a state update) and then
  // the save effect runs in the same commit — still seeing the component's INITIAL
  // filters, which it would write straight over the record just loaded. The hydrate
  // effect then re-runs when `user` resolves, reads back the value it clobbered, and
  // applies that. Any filter whose default differed from the saved value could therefore
  // never survive a reload. Skipping exactly one save per load closes the window, and it
  // is a window no user input can land in — it is the same tick as the load.
  const skipNextSave = useRef(false);
  // False until THIS user's stored filters have loaded. The account is known at boot now (the
  // cached sign-in), so without this the save effect ran on the defaults before the remote
  // record arrived and wrote them over it — every reload reset the saved filters.
  const loaded = useRef(false);
  const onLoadRef = useRef(onLoad);
  onLoadRef.current = onLoad;
  // Firebase only when signed in for real; dev/localhost stays on localStorage.
  const fb = useFb();
  const f = DEV_AUTH ? null : fb;

  // hydrate: signed in -> live remote; otherwise localStorage (once)
  useEffect(() => {
    loaded.current = false;
    const local = readLocal();
    if (user && f) {
      // paint this device's last copy at once; the remote record replaces it when it lands
      if (local) onLoadRef.current(local);
      const r = f.ref(f.db, `filters/${user.uid}`);
      return f.onValue(r, (snap) => {
        const v = snap.val() as SavedFilters | null;
        if (v && typeof v === "object") {
          lastSynced.current = JSON.stringify(v);
          onLoadRef.current(v);
        }
        // No skipNextSave here: this callback is async, so the next save run already sees the
        // loaded filters (equal to lastSynced -> no write). Setting it could swallow the user's
        // next real change if the load didn't alter the filters.
        loaded.current = true;
      });
    }
    loaded.current = true;
    if (local) {
      lastSynced.current = JSON.stringify(local);
      onLoadRef.current(local);
    }
    skipNextSave.current = true; // nothing stored is still a completed load
  }, [f, user]);

  // persist on change (skip the value we just loaded)
  useEffect(() => {
    if (!loaded.current) return; // the stored filters haven't arrived yet — don't overwrite them
    if (skipNextSave.current) {
      skipNextSave.current = false;
      return; // this run still holds the pre-load filters — writing it would clobber
    }
    const s = JSON.stringify(filters);
    if (s === lastSynced.current) return;
    lastSynced.current = s;
    try {
      localStorage.setItem(LS_KEY, s);
    } catch {
      /* ignore */
    }
    if (user && f) void f.set(f.ref(f.db, `filters/${user.uid}`), filters).catch(() => {});
  }, [f, filters, user]);
}
