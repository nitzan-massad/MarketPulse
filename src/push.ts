// Push alerts on this device: the parts with no React and no Firebase, so push.check.ts can test them.
// The Worker sends (worker/push.js); public/sw.js shows.

/** Public half of the VAPID pair; the private half is the Worker secret VAPID_PRIVATE_KEY.
 *  Changing it invalidates every device's subscription. */
export const VAPID_PUBLIC_KEY = "BMBoTf7kh4fzS-KT4diFhHT7HgNjQwGja2aAkfv9QwDGymu9Yd6VI_GieWNANOuPXi5sEvDMDEnqMDwmgmQspwg";

export type PushState = "unsupported" | "install" | "denied" | "off" | "on";

export function pushState(e: {
  ios: boolean;
  standalone: boolean;
  hasPush: boolean;
  permission: NotificationPermission;
  subscribed: boolean;
}): PushState {
  // iPhone and iPad offer push only to an app opened from the Home Screen
  if (!e.hasPush) return e.ios && !e.standalone ? "install" : "unsupported";
  if (e.permission === "denied") return "denied";
  return e.permission === "granted" && e.subscribed ? "on" : "off";
}

export const keyBytes = (b64url: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(b64url.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** A device's key under pushsubs/<uid>: a hash, because an endpoint URL can't be an RTDB key. */
export async function subId(endpoint: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint)));
  return Array.from(h.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function currentSub(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker?.getRegistration();
  return (await reg?.pushManager?.getSubscription()) ?? null;
}

/** Stop this browser's alerts: delete its row and unsubscribe. Both at once, because offline the
 *  RTDB delete never settles; an unsubscribed endpoint is dead anyway and the Worker cleans it up.
 *  Never throws and never takes longer than `capMs`, so sign-out can wait for it. */
export async function dropPush(
  remove: (id: string) => Promise<unknown>,
  getSub: () => Promise<Pick<PushSubscription, "endpoint" | "unsubscribe"> | null> = currentSub,
  capMs = 2000,
): Promise<void> {
  const drop = async () => {
    const sub = await getSub();
    if (sub) await Promise.allSettled([subId(sub.endpoint).then(remove), sub.unsubscribe()]);
  };
  await Promise.race([drop().catch(() => {}), new Promise((r) => setTimeout(r, capMs))]);
}

/** Sign out, first cutting this browser off from the account's alerts: the next person here must not
 *  get them. The row's delete needs the session, which may still be restoring (the page shows the
 *  account from a local hint before that); unsubscribing doesn't, so it happens either way. */
export async function signOutDevice(
  auth: { authStateReady: () => Promise<void>; currentUser: { uid: string } | null },
  remove: (path: string) => Promise<unknown>,
  signOut: () => Promise<unknown>,
  getSub?: Parameters<typeof dropPush>[1],
  capMs?: number,
): Promise<void> {
  await dropPush(async (id) => {
    await auth.authStateReady();
    if (auth.currentUser) await remove(`pushsubs/${auth.currentUser.uid}/${id}`);
  }, getSub, capMs);
  await signOut();
}
