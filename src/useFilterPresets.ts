import type { User } from "firebase/auth";
import { useCallback, useEffect, useState } from "react";
import { parsePresets, type Preset } from "./filterPresets";
import { DEV_AUTH, useFb } from "./watchlist";

// Saved filters for a signed-in user: RTDB /presets/<uid> (rule in database.rules.json), synced
// across devices like the watchlist. Localhost (DEV_AUTH) keeps them in localStorage per fake uid.
// Signed out there are none: saving one asks the person to sign in.
export function useFilterPresets(user: User | null): [Preset[], (next: Preset[]) => void] {
  const [list, setList] = useState<Preset[]>([]);
  const fb = useFb();
  const f = DEV_AUTH ? null : fb;
  const lsKey = user ? `mp_presets:${user.uid}` : "";

  useEffect(() => {
    setList([]);
    if (!user) return;
    if (DEV_AUTH) {
      try {
        setList(parsePresets(JSON.parse(localStorage.getItem(lsKey) || "null")));
      } catch {
        /* ignore */
      }
      return;
    }
    if (!f) return;
    return f.onValue(f.ref(f.db, `presets/${user.uid}`), (snap) => setList(parsePresets(snap.val())));
  }, [f, user, lsKey]);

  const save = useCallback(
    (next: Preset[]) => {
      if (!user) return;
      setList(next);
      if (DEV_AUTH) {
        try {
          localStorage.setItem(lsKey, JSON.stringify(next));
        } catch {
          /* ignore */
        }
        return;
      }
      if (f) void f.set(f.ref(f.db, `presets/${user.uid}`), next).catch(() => {});
    },
    [f, user, lsKey],
  );
  return [list, save];
}
