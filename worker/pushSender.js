// The hourly push run. The cron (index.js `scheduled`) only pokes this object; the work happens in
// a chain of alarms, because each call on the free plan gets 50 outside requests and 10 ms of CPU:
//   first        detect, USERS users each: write new reviews / landed tracking requests to the bell,
//                stamp what is about to be pushed, queue the pushes in rows of BATCH devices
//   then         send one row each
// Its own class, never LiveRelay: a CPU overrun here must not drop the live-quote socket.
import { VAPID_PUBLIC_KEY } from "../src/push.ts";
import { applyNotifs, planPush, planReviews, planTracked, toBatches } from "./push.js";
import { accessToken, patch, read } from "./rtdb.js";
import { encrypt, vapidHeader } from "./webpush.js";

const BATCH = 20;
const USERS = 6;
const TTL_S = 86_400; // a phone that is off gets it within a day, or not at all
const TIMEOUT_MS = 10_000;
const NEW_DEVICE_MS = 3_600_000;

export class PushSender {
  constructor(state, env, publicKey = VAPID_PUBLIC_KEY) {
    this.publicKey = publicKey; // a parameter only so the test can use its own pair
    this.kv = state.storage;
    this.env = env;
  }

  async fetch() {
    // true = start; an object = the last run is still going through users: let it finish
    if (!(await this.kv.get("detect"))) await this.kv.put("detect", true);
    await this.kv.setAlarm(Date.now());
    return new Response(null, { status: 202 });
  }

  async alarm() {
    if (await this.kv.get("detect")) {
      await this.detect(); // throws on a database error: Cloudflare retries the alarm
      if ((await this.kv.get("detect")) || (await this.kv.list({ prefix: "q:", limit: 1 })).size) await this.kv.setAlarm(Date.now());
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

  // One page of users per alarm: each takes up to 7 requests (5 reads, 2 writes) of the 50.
  // ponytail: pages run one after the other; past a few thousand subscribers, give each page its own
  // object so a run still fits in the hour.
  async detect() {
    const token = await accessToken(this.env.FIREBASE_SERVICE_ACCOUNT);
    let job = await this.kv.get("detect");
    if (job === true) job = { uids: Object.keys((await read(token, "pushsubs", { query: "?shallow=true", max: 10_000_000 })) ?? {}), generatedAt: null, failed: false };
    const uids = job.uids.splice(0, USERS);
    if (!uids.length) return void (await this.kv.delete("detect"));
    const [feed, tracked, done] = await Promise.all([
      this.recentReviews(),
      read(token, "trackRequests", { query: `?orderBy=${encodeURIComponent('"tracked"')}&equalTo=true` }),
      this.kv.get("generatedAt"),
    ]);
    if (!feed) job.failed = true;
    job.generatedAt ??= feed?.generatedAt ?? null;
    const recent = feed && feed.generatedAt !== done ? feed.items : null;
    // saved without this page first: if one of its users gets this call killed (memory, CPU), the retry
    // goes on with the next page, and this one is tried again next hour
    await this.kv.put("detect", { ...job, failed: true });
    const now = Date.now();
    const sends = (
      await Promise.all(
        uids.map((uid) =>
          this.detectUser(token, uid, recent, tracked, now).catch(() => {
            job.failed = true;
            console.error("push: skipped a user (unreadable, too big, or a database error)");
            return [];
          }),
        ),
      )
    ).flat();
    // after any rows still waiting: keys sort by time
    for (const [i, b] of toBatches(sends, BATCH).entries()) await this.kv.put(`q:${now}:${uids[0]}:${i}`, b);
    console.log("push: checked", uids.length, "queued", sends.length, "left", job.uids.length);
    if (job.uids.length) return void (await this.kv.put("detect", job));
    // a snapshot someone missed is gone through again next hour; whoever had it already skips it
    if (!job.failed && job.generatedAt) await this.kv.put("generatedAt", job.generatedAt);
    await this.kv.delete("detect");
  }

  /** Writes what is new for one user to their bell, stamps what is about to be pushed -> the pushes. */
  async detectUser(token, uid, recent, trackRequests, now) {
    const [subs, notifs, trackreq, watchlist, seen] = await Promise.all(
      ["pushsubs", "notifications", "trackreq", ...(recent ? ["watchlist", "reviewseen"] : [])].map((p) => read(token, `${p}/${uid}`)),
    );
    const found = {
      ...(recent && planReviews(uid, { watchlist, seen, notifs, recent, now, newId: () => crypto.randomUUID() })),
      ...planTracked(uid, { trackreq, trackRequests, now }),
    };
    const p = planPush(uid, { subs, notifs: applyNotifs(uid, notifs, found), now });
    // two writes: RTDB refuses an entry and a field inside it in the same patch
    await patch(token, found);
    if (p) await patch(token, p.patch);
    return p?.sends ?? [];
  }

  /** reviews-recent.json, or null when the site is down: what is already in the bell is still pushed. */
  async recentReviews() {
    try {
      const r = await fetch(`${this.env.ORIGIN}/reviews-recent.json`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      const j = r.ok ? await r.json() : null;
      return Array.isArray(j?.items) ? j : null;
    } catch {
      return null;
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
      // gone for good. Anything else (429, 5xx, network) keeps the device: only this push is lost.
      // Not a device just turned on: Google can answer 410 for a subscription it doesn't know yet
      if ((s === 404 || s === 410) && batch[i].at < Date.now() - NEW_DEVICE_MS) dead[`pushsubs/${batch[i].uid}/${batch[i].id}`] = null;
    });
    console.log("push: sent", JSON.stringify(tally));
    if (Object.keys(dead).length) await patch(await accessToken(this.env.FIREBASE_SERVICE_ACCOUNT), dead);
  }
}
