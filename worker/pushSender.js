// The hourly push run. The cron (index.js `scheduled`) only pokes this object; the work happens in
// a chain of alarms, because each call on the free plan gets 50 outside requests and 10 ms of CPU:
//   alarm 1      detect: write new reviews / landed tracking requests to the bell, stamp what is
//                about to be pushed, queue the pushes in rows of BATCH devices
//   alarm 2..n   send one row each
// Its own class, never LiveRelay: a CPU overrun here must not drop the live-quote socket.
import { VAPID_PUBLIC_KEY } from "../src/push.ts";
import { applyNotifs, planPush, planReviews, planTracked, toBatches } from "./push.js";
import { accessToken, patch, read } from "./rtdb.js";
import { encrypt, vapidHeader } from "./webpush.js";

const BATCH = 20;
const TTL_S = 86_400; // a phone that is off gets it within a day, or not at all
const TIMEOUT_MS = 10_000;

export class PushSender {
  constructor(state, env, publicKey = VAPID_PUBLIC_KEY) {
    this.publicKey = publicKey; // a parameter only so the test can use its own pair
    this.kv = state.storage;
    this.env = env;
  }

  async fetch() {
    await this.kv.put("detect", true);
    await this.kv.setAlarm(Date.now());
    return new Response(null, { status: 202 });
  }

  async alarm() {
    if (await this.kv.get("detect")) {
      await this.detect(); // throws on a database error: Cloudflare retries the alarm
      await this.kv.delete("detect");
      if ((await this.kv.list({ prefix: "q:", limit: 1 })).size) await this.kv.setAlarm(Date.now());
      return;
    }
    const [row] = await this.kv.list({ prefix: "q:", limit: 1 });
    if (!row) return;
    // off the queue, and the next alarm set, BEFORE sending: a crash loses these pushes (the bell
    // still has them) instead of repeating them or blocking the rows behind
    await this.kv.delete(row[0]);
    if ((await this.kv.list({ prefix: "q:", limit: 1 })).size) await this.kv.setAlarm(Date.now());
    await this.send(row[1]);
  }

  // ponytail: reads whole RTDB paths (one request each) and plans every user in one call. Fine for
  // thousands of users; past that, page the users over several alarms.
  async detect() {
    const token = await accessToken(this.env.FIREBASE_SERVICE_ACCOUNT);
    const subs = await read(token, "pushsubs");
    if (!subs) return;
    const recent = await this.recentReviews();
    const [notifs, trackreq, trackRequests, watchlist, seen] = await Promise.all(
      ["notifications", "trackreq", "trackRequests", ...(recent ? ["watchlist", "reviewseen"] : [])].map((p) => read(token, p)),
    );
    const now = Date.now();
    const found = {};
    const stamps = {};
    const sends = [];
    for (const uid of Object.keys(subs)) {
      try {
        const mine = {
          ...(recent && planReviews(uid, { watchlist: watchlist?.[uid], seen: seen?.[uid], notifs: notifs?.[uid], recent: recent.items, now, newId: () => crypto.randomUUID() })),
          ...planTracked(uid, { trackreq: trackreq?.[uid], trackRequests, now }),
        };
        const p = planPush(uid, { subs: subs[uid], notifs: applyNotifs(uid, notifs?.[uid], mine), now });
        Object.assign(found, mine);
        if (p) Object.assign(stamps, p.patch), sends.push(...p.sends);
      } catch {
        console.error("push: skipped a user with unreadable data");
      }
    }
    // two writes: RTDB refuses an entry and a field inside it in the same patch
    await patch(token, found);
    if (recent) await this.kv.put("generatedAt", recent.generatedAt);
    await patch(token, stamps);
    const batches = toBatches(sends, BATCH);
    // after any rows still waiting: keys sort by time, then by position
    for (const [i, b] of batches.entries()) await this.kv.put(`q:${now}:${String(i).padStart(6, "0")}`, b);
    console.log("push: detected", Object.keys(found).length, "queued", sends.length);
  }

  /** reviews-recent.json when it is a snapshot we haven't been through yet, else null. */
  async recentReviews() {
    try {
      const r = await fetch(`${this.env.ORIGIN}/reviews-recent.json`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      const j = r.ok ? await r.json() : null;
      return Array.isArray(j?.items) && j.generatedAt !== (await this.kv.get("generatedAt")) ? j : null;
    } catch {
      return null; // the site is down: still push what is already in the bell
    }
  }

  async send(batch) {
    const auth = new Map(); // one VAPID signature per push service
    const post = async ({ sub, payload }) => {
      const { origin } = new URL(sub.endpoint);
      if (!auth.has(origin)) auth.set(origin, vapidHeader(sub.endpoint, this.env.VAPID_PRIVATE_KEY, this.publicKey));
      const r = await fetch(sub.endpoint, {
        method: "POST",
        headers: {
          authorization: await auth.get(origin),
          "content-encoding": "aes128gcm",
          "content-type": "application/octet-stream",
          ttl: String(TTL_S),
        },
        body: await encrypt(JSON.stringify(payload), sub.keys),
        redirect: "manual", // the host allowlist must hold for where it really goes
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return r.status;
    };
    const statuses = await Promise.all(batch.map((s) => post(s).catch(() => "error")));
    const tally = {};
    const dead = {};
    statuses.forEach((s, i) => {
      tally[s] = (tally[s] ?? 0) + 1;
      // gone for good. Anything else (429, 5xx, network) keeps the device: only this push is lost
      if (s === 404 || s === 410) dead[`pushsubs/${batch[i].uid}/${batch[i].id}`] = null;
    });
    console.log("push: sent", JSON.stringify(tally));
    if (Object.keys(dead).length) await patch(await accessToken(this.env.FIREBASE_SERVICE_ACCOUNT), dead);
  }
}
