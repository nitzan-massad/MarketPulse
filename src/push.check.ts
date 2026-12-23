// Dependency-free self-check for push.ts (which "alerts on this device" row the bell shows).
// Run:
//   npx tsc src/push.ts src/push.check.ts --outDir /tmp/push --module commonjs --target es2020 \
//     --lib es2020,dom --skipLibCheck && node /tmp/push/push.check.js
import { dropPush, keyBytes, pushState, signOutDevice, VAPID_PUBLIC_KEY } from "./push";

let failed = 0;
function eq(label: string, got: unknown, want: unknown): void {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { failed++; console.error(`FAIL ${label}: got ${g}, want ${w}`); }
  else console.log(`ok   ${label}`);
}
const base = { ios: false, standalone: false, hasPush: true, permission: "default" as const, subscribed: false };

eq("iPhone in Safari: add to the Home Screen first", pushState({ ...base, ios: true, hasPush: false }), "install");
eq("installed on an iPhone too old for push", pushState({ ...base, ios: true, standalone: true, hasPush: false }), "unsupported");
eq("installed iPhone app can turn on", pushState({ ...base, ios: true, standalone: true }), "off");
eq("browser without push", pushState({ ...base, hasPush: false }), "unsupported");
eq("blocked", pushState({ ...base, permission: "denied" }), "denied");
eq("blocked wins over an old subscription", pushState({ ...base, permission: "denied", subscribed: true }), "denied");
eq("never asked", pushState(base), "off");
eq("allowed but not subscribed", pushState({ ...base, permission: "granted" }), "off");
eq("allowed and subscribed", pushState({ ...base, permission: "granted", subscribed: true }), "on");
eq("the public key is an uncompressed P-256 point", [keyBytes(VAPID_PUBLIC_KEY).length, keyBytes(VAPID_PUBLIC_KEY)[0]], [65, 4]);

async function drops(): Promise<void> {
  let unsubscribed = 0;
  const sub = { endpoint: "https://fcm.googleapis.com/x", unsubscribe: async () => (unsubscribed++, true) };
  const removed: string[] = [];
  await dropPush(async (id) => void removed.push(id), async () => sub, 50);
  eq("sign-out deletes the row, by the endpoint's hash", removed.map((id) => /^[0-9a-f]{32}$/.test(id)), [true]);
  eq("sign-out unsubscribes this browser", unsubscribed, 1);

  // offline: an RTDB remove never settles. Unsubscribing must still happen, and sign-out must not hang.
  await dropPush(() => new Promise(() => {}), async () => sub, 50);
  eq("a hung delete still unsubscribes", unsubscribed, 2);
  await dropPush(async () => { throw new Error("denied"); }, async () => sub, 50);
  eq("a failed delete is swallowed", unsubscribed, 3);
  let calls = 0;
  await dropPush(async () => void calls++, async () => null, 50);
  eq("not subscribed: nothing to delete", calls, 0);

  // Signing out right after a reload: the page already shows the account, but Firebase is still
  // restoring its session, so there is no currentUser yet.
  const log: string[] = [];
  const auth = {
    currentUser: null as { uid: string } | null,
    authStateReady: async () => { await new Promise((r) => setTimeout(r, 10)); auth.currentUser = { uid: "u1" }; },
  };
  const noisy = { endpoint: sub.endpoint, unsubscribe: async () => (log.push("unsubscribe"), true) };
  await signOutDevice(auth, async (path) => void log.push(path.replace(/[0-9a-f]{32}$/, "ID")), async () => void log.push("signOut"), async () => noisy, 200);
  eq("sign-out waits for the session, deletes the row, then signs out", log, ["unsubscribe", "pushsubs/u1/ID", "signOut"]);

  log.length = 0;
  const stuck = { currentUser: null, authStateReady: () => new Promise<void>(() => {}) };
  await signOutDevice(stuck, async () => void log.push("remove"), async () => void log.push("signOut"), async () => noisy, 50);
  eq("session never restores: still unsubscribed and signed out", log, ["unsubscribe", "signOut"]);
}
void drops().then(() => {
  if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
});
