import type { User } from "firebase/auth";
import { useCallback, useEffect, useReducer, useState } from "react";
import { isIos } from "./install";
import { currentSub, dropPush, keyBytes, pushState, subId, VAPID_PUBLIC_KEY, type PushState } from "./push";
import { DEV_AUTH, useFb, type Fb } from "./watchlist";

export interface PushApi {
  state: PushState;
  enable: () => Promise<void>; // rejects when the browser or the save fails
  disable: () => Promise<void>;
}

// Whose alerts this browser is subscribed to. A session that ended without our sign-out (expired,
// revoked) leaves the subscription behind; nobody else here may keep getting its alerts.
const PUSH_UID = "mp_push_uid";
const getOwner = () => { try { return localStorage.getItem(PUSH_UID); } catch { return null; } };
const setOwner = (uid: string) => { try { localStorage.setItem(PUSH_UID, uid); } catch { /* storage blocked */ } };

const hasPush = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const standalone = () =>
  matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

const rowRef = (f: Fb, uid: string, id: string) => f.ref(f.db, `pushsubs/${uid}/${id}`);
async function save(f: Fb, uid: string, sub: PushSubscription): Promise<void> {
  const { p256dh, auth } = sub.toJSON().keys ?? {};
  // `at`: only alerts newer than this are pushed, so turning on never brings a burst of old ones
  await f.set(rowRef(f, uid, await subId(sub.endpoint)), { endpoint: sub.endpoint, keys: { p256dh, auth }, at: f.serverTimestamp() });
}

export function usePush(user: User | null, authReady: boolean): PushApi {
  const f = useFb();
  const uid = user?.uid;
  const [subscribed, setSubscribed] = useState(false);
  const [, rerender] = useReducer((n: number) => n + 1, 0); // `state` reads the live permission

  useEffect(() => {
    if (DEV_AUTH) return;
    setSubscribed(false);
    if (!f || !authReady || !hasPush()) return;
    let live = true;
    void (async () => {
      const sub = await currentSub();
      if (!sub) return;
      // also when nobody is signed in any more
      if (!uid || getOwner() !== uid) return void (await sub.unsubscribe());
      if (live) setSubscribed(true);
      // the Worker drops a row the push service calls dead; still subscribed here means it isn't
      if (!(await f.get(rowRef(f, uid, await subId(sub.endpoint)))).exists()) await save(f, uid, sub);
    })().catch(() => { /* offline: next open */ });
    return () => { live = false; };
  }, [f, uid, authReady]);

  const enable = useCallback(async () => {
    if (DEV_AUTH) return setSubscribed(true); // localhost: the row works, nothing is subscribed
    if (!f || !uid) return;
    // first, with nothing awaited before it: iOS only asks from inside the tap
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return rerender();
    setOwner(uid); // before subscribing: a tab opening meanwhile drops a subscription that has no owner
    await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`);
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) });
    try {
      await save(f, uid, sub);
    } catch (e) {
      await sub.unsubscribe();
      throw e;
    }
    setSubscribed(true);
  }, [f, uid]);

  const disable = useCallback(async () => {
    if (!DEV_AUTH && f && uid) await dropPush((id) => f.remove(rowRef(f, uid, id)));
    setSubscribed(false);
  }, [f, uid]);

  const state: PushState = DEV_AUTH
    ? subscribed ? "on" : "off"
    : pushState({
        ios: isIos(navigator.userAgent, navigator.maxTouchPoints || 0, navigator.platform || ""),
        standalone: standalone(),
        hasPush: hasPush(),
        permission: "Notification" in window ? Notification.permission : "default",
        subscribed,
      });
  return { state, enable, disable };
}
