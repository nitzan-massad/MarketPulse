// The hourly push sender: worker/push.js (what to send), worker/webpush.js (encrypting it) and
// worker/pushSender.js (the Durable Object that does it in batches). Run: node ci/test-worker-push.mjs
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { applyNotifs, ENDPOINT, planPush, planReviews, planTracked, pushText, toBatches } from "../worker/push.js";
import { encrypt, unb64u, b64u, vapidHeader } from "../worker/webpush.js";
import { PushSender } from "../worker/pushSender.js";
import worker, { PushSender as exported } from "../worker/index.js";
import { VAPID_PUBLIC_KEY } from "../src/push.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const FCM = "https://fcm.googleapis.com/fcm/send/abc";

// ---- reviews ------------------------------------------------------------------------------
const rev = { t: "AAPL", n: "Ann", f: "Firm", r: "Buy", pt: 300, d: "2026-12-20" };
const KEY = "Ann|Firm|2026-12-20|Buy|300";
const reviews = (o) => planReviews("u", { watchlist: { AAPL: 1 }, seen: { AAPL: ["old"] }, notifs: {}, recent: [rev], now: NOW, newId: () => "id1", ...o });

assert.deepEqual(reviews({}), {
  "notifications/u/id1": { type: "review", ticker: "AAPL", keys: [KEY], at: NOW, read: false },
  "reviewseen/u/AAPL": ["old", KEY],
});
assert.equal(reviews({ recent: [{ ...rev, c: "Apple Inc." }] })["notifications/u/id1"].company, "Apple Inc.", "the name rides along for the phone alert");
assert.deepEqual(reviews({ seen: {} }), {}, "never seen: the app sets the baseline, no flood");
assert.deepEqual(reviews({ seen: null }), {});
assert.deepEqual(reviews({ seen: { AAPL: [KEY] } }), {}, "already seen");
assert.deepEqual(reviews({ seen: { AAPL: ["\u200eAnn|Firm|2026-12-20|Buy|300"] } }), {}, "seen, stored with an invisible mark");
assert.deepEqual(reviews({ seen: { AAPL: { 0: "x", 5: KEY } } }), {}, "RTDB returns a sparse array as an object");
{
  // the newest one is known; a second firm's from the same day sorts below it
  const p = reviews({ recent: [{ ...rev, keys: [KEY, "Bob|Bank|2026-12-20|Hold|250"] }], seen: { AAPL: [KEY] } });
  assert.deepEqual(p["notifications/u/id1"].keys, ["Bob|Bank|2026-12-20|Hold|250"], "every recent review counts, not just the top one");
  assert.deepEqual(p["reviewseen/u/AAPL"], [KEY, "Bob|Bank|2026-12-20|Hold|250"]);
}
assert.deepEqual(reviews({ watchlist: { MSFT: 1 } }), {}, "not watched");
assert.deepEqual(reviews({ watchlist: null }), {});
assert.equal(Object.keys(reviews({ watchlist: ["AAPL"] })).length, 2, "legacy array watchlist");
assert.deepEqual(
  reviews({ notifs: { n9: { type: "review", ticker: "AAPL", keys: ["k0"], at: 5, read: false } } }),
  { "notifications/u/n9": { type: "review", ticker: "AAPL", keys: ["k0", KEY], at: NOW, read: false }, "reviewseen/u/AAPL": ["old", KEY] },
  "an unread review for the ticker is bumped, not doubled; written whole, so it survives being cleared or read meanwhile",
);
assert.ok(reviews({ notifs: { n9: { type: "review", ticker: "AAPL", at: 5, read: true } } })["notifications/u/id1"], "a read one is left alone");

{
  // a user can write this themselves; the landed-request write below uses the same path
  const notifs = { "tracked-AAPL": { type: "review", ticker: "AAPL", at: 5, read: false } };
  assert.ok(!Object.keys(reviews({ notifs })).some((k) => k.includes("tracked-AAPL")), "a tracked-* entry is never bumped as a review");
}

// ---- tracked ------------------------------------------------------------------------------
assert.deepEqual(
  planTracked("u", { trackreq: { BRK_B: 1, NEW: 1, GONE: 1 }, trackRequests: { BRK_B: { tracked: true }, NEW: { tracked: false } }, now: NOW }),
  { "notifications/u/tracked-BRK_B": { type: "tracked", ticker: "BRK.B", at: NOW, read: false }, "trackreq/u/BRK_B": null },
);
assert.deepEqual(planTracked("u", { trackreq: null, trackRequests: null, now: NOW }), {});

// ---- applying a detection patch to the notifications already read ---------------------------
assert.deepEqual(
  applyNotifs("u", { a: { at: 1, read: false } }, { "notifications/u/b": { at: 2 }, "notifications/u/a": { at: 9, read: false }, "reviewseen/u/X": ["k"], "notifications/v/c": { at: 3 } }),
  { a: { at: 9, read: false }, b: { at: 2 } },
);

// ---- what gets pushed -----------------------------------------------------------------------
const sub = (o = {}) => ({ endpoint: FCM, keys: { p256dh: "p", auth: "a" }, at: NOW - 48 * HOUR, ...o });
const n = (o = {}) => ({ type: "review", ticker: "AAPL", keys: ["k"], at: NOW - HOUR, read: false, ...o });
const plan = (notifs, subs = { d1: sub() }) => planPush("u", { subs, notifs, now: NOW });

{
  const p = plan({ a: n() });
  assert.deepEqual(p.patch, { "notifications/u/a/pushed": NOW - HOUR });
  assert.deepEqual(p.sends, [{ uid: "u", id: "d1", at: NOW - 48 * HOUR, sub: { endpoint: FCM, keys: { p256dh: "p", auth: "a" } },
    payload: { title: "AAPL", body: "New analyst rating for AAPL", url: "/s/AAPL", icon: "/push/review.png", tag: `a:${NOW - HOUR}` } }]);
}
assert.equal(plan({ a: n({ read: true }) }), null, "read");
assert.equal(plan({ a: n({ pushed: NOW - HOUR }) }), null, "already pushed");
assert.ok(plan({ a: n({ pushed: NOW - 2 * HOUR }) }), "bumped since it was pushed: again");
assert.notEqual(plan({ a: n() }).sends[0].payload.tag, plan({ a: n({ at: NOW - 1 }) }).sends[0].payload.tag,
  "a bumped entry gets a new tag: a push reusing one still on screen arrives silently");
assert.equal(plan({ a: n({ at: NOW - 25 * HOUR }) }), null, "a day old");
assert.equal(plan({ a: n() }, { d1: sub({ at: NOW }) }), null, "older than the opt-in");
assert.equal(plan({ a: n() }, null), null);
assert.equal(plan(null), null);
assert.equal(plan({ a: n({ ticker: "x".repeat(5000) }), b: n({ ticker: undefined }), c: null }), null, "malformed entries");
assert.equal(plan({ a: n() }, { d1: null, d2: sub({ keys: undefined }) }), null, "malformed devices");
assert.equal(plan({ a: n() }, { d1: sub(), d2: sub({ at: NOW }) }).sends.length, 1, "each device by its own opt-in time");
for (const bad of ["https://evil.example/x", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x", "https://evil.example/fcm.googleapis.com/", "https://u@fcm.googleapis.com/x"])
  assert.equal(plan({ a: n() }, { d1: sub({ endpoint: bad }) }), null, bad);
for (const good of ["https://web.push.apple.com/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-par02p.notify.windows.com/w/?t=x"])
  assert.ok(plan({ a: n() }, { d1: sub({ endpoint: good }) }), good);
assert.equal(plan({ a: n() }, Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`d${i}`, sub()]))).sends.length, 10, "devices per user are capped");
{
  const rule = JSON.parse(readFileSync(new URL("../database.rules.json", import.meta.url))).rules.pushsubs.$uid.$id.endpoint[".validate"];
  assert.ok(rule.includes(`.matches(${ENDPOINT})`), "the database rule and the Worker allow the same hosts");
}

// ---- text -----------------------------------------------------------------------------------
const text = (...l) => pushText(l);
assert.equal(text(n({ keys: ["a", "b", "c"] })).body, "3 new analyst ratings for AAPL");
assert.deepEqual(text(n({ company: "Apple Inc." })), { title: "AAPL · Apple Inc.", body: "New analyst rating for AAPL", url: "/s/AAPL", icon: "/push/review.png" }, "the stock's name leads");
assert.deepEqual(text(n({ type: "tracked", keys: undefined })), { title: "AAPL", body: "Now tracking: ratings, targets and scores are available", url: "/s/AAPL", icon: "/push/tracked.png" });
assert.deepEqual(text(n({ type: "brand-new" })), { title: "AAPL", body: "New alert", url: "/s/AAPL", icon: "/icon-192.png" });
assert.deepEqual(text(...["AAPL", "MSFT", "NVDA", "TSM", "AMD"].map((ticker) => n({ ticker }))), { title: "MarketPulse", body: "New alerts: AAPL, MSFT, NVDA +2", url: "/watch", icon: "/icon-192.png" });
assert.equal(text(n(), n({ type: "tracked" })).body, "New alerts: AAPL", "one ticker twice is named once");
{
  const p = plan({ old: n({ at: NOW - 2 * HOUR }), newest: n({ ticker: "MSFT" }) });
  assert.equal(p.sends.length, 1, "one push per device per run");
  assert.equal(p.sends[0].payload.tag, `newest:${NOW - HOUR}`);
  assert.equal(p.sends[0].payload.body, "New alerts: MSFT, AAPL");
  assert.equal(Object.keys(p.patch).length, 2);
}

assert.deepEqual(toBatches(Array.from({ length: 45 }), 20).map((b) => b.length), [20, 20, 5]);
assert.deepEqual(toBatches([], 20), []);

// ---- encryption: the worked example in RFC 8291, Appendix A -----------------------------------
{
  const pub = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
  const raw = unb64u(pub);
  const jwk = { kty: "EC", crv: "P-256", x: b64u(raw.slice(1, 33)), y: b64u(raw.slice(33)), d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw" };
  const alg = { name: "ECDH", namedCurve: "P-256" };
  const pair = {
    privateKey: await webcrypto.subtle.importKey("jwk", jwk, alg, false, ["deriveBits"]),
    publicKey: await webcrypto.subtle.importKey("raw", raw, alg, true, []),
  };
  const body = await encrypt("When I grow up, I want to be a watermelon",
    { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
    unb64u("DGv6ra1nlYgDCS1FRnbzlw"), pair);
  assert.equal(b64u(body), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
}

// ---- VAPID: a signature the push service can check with the public key -------------------------
const vapid = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
const vapidPub = b64u(Buffer.concat([Buffer.from([4]), Buffer.from(vapid.x, "base64url"), Buffer.from(vapid.y, "base64url")]));
{
  const h = await vapidHeader("https://web.push.apple.com/x/y", vapid.d, vapidPub, NOW);
  const [, jwt, k] = h.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, vapidPub);
  const [head, claims, sig] = jwt.split(".");
  const { d: _d, ...pubJwk } = vapid;
  assert.ok(verify("sha256", Buffer.from(`${head}.${claims}`), { key: createPublicKey({ key: pubJwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url")));
  const c = JSON.parse(Buffer.from(claims, "base64url"));
  assert.equal(c.aud, "https://web.push.apple.com");
  assert.equal(c.sub, "https://marketpulse-app.web.app");
  assert.ok(c.exp > NOW / 1000 && c.exp <= NOW / 1000 + 24 * 3600, "push services refuse more than 24h");
}

// ---- the Durable Object, end to end against a fake database and push service --------------------
const sa = JSON.stringify({ client_email: "x@y", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });
const env = { ORIGIN: "https://app.test", FIREBASE_SERVICE_ACCOUNT: sa, VAPID_PRIVATE_KEY: vapid.d };
const device = async () => {
  const p = await webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  return { p256dh: b64u(new Uint8Array(await webcrypto.subtle.exportKey("raw", p.publicKey))), auth: b64u(webcrypto.getRandomValues(new Uint8Array(16))) };
};
const keys = await device();

function world({ db, status = () => 201, recentOk = true, fail = () => false }) {
  const w = { recentOk, reads: [], patches: [], pushed: [], log: [], alarm: null, order: [] };
  const kv = new Map();
  w.kv = kv;
  const storage = {
    get: async (k) => structuredClone(kv.get(k)),
    put: async (k, v) => void kv.set(k, structuredClone(v)),
    delete: async (k) => kv.delete(k),
    list: async ({ prefix, limit = Infinity }) => new Map([...kv].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, limit)),
    setAlarm: async (t) => void (w.alarm = t),
  };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    w.order.push(`${init.method ?? "GET"} ${u.host}${u.pathname}`);
    if (u.host === "oauth2.googleapis.com") return Response.json({ access_token: "tok", expires_in: 3600 });
    if (u.host === "app.test") return w.recentOk ? Response.json({ generatedAt: "g1", items: [rev] }) : new Response("", { status: 503 });
    if (u.host.endsWith("firebasedatabase.app")) {
      assert.equal(init.headers.authorization, "Bearer tok");
      if (init.method === "PATCH") {
        const p = JSON.parse(init.body);
        const paths = Object.keys(p);
        // like the real one: a path and something inside it can't be in one update
        if (paths.some((a) => paths.some((b) => b.startsWith(a + "/")))) return new Response("", { status: 400 });
        if (fail("PATCH", paths)) return new Response("", { status: 503 });
        w.patches.push(p);
        return Response.json({});
      }
      const path = u.pathname.slice(1).replace(".json", "");
      w.reads.push(path);
      if (fail("GET", path)) return new Response("", { status: 503 });
      const v = path.split("/").reduce((o, k) => o?.[k], db) ?? null;
      return Response.json(u.searchParams.has("shallow") && v ? Object.fromEntries(Object.keys(v).map((k) => [k, true])) : v);
    }
    w.pushed.push({ url, ...init });
    const s = status(url);
    if (s === "throw") throw new TypeError("network");
    return new Response(null, { status: s });
  };
  const o = new PushSender({ storage }, env, vapidPub);
  w.poke = () => o.fetch();
  w.step = () => o.alarm();
  w.run = async () => {
    await o.fetch();
    let alarms = 0;
    while (w.alarm !== null) {
      w.alarm = null;
      const before = w.order.length;
      await o.alarm();
      assert.ok(w.order.length - before <= 50, "the free plan allows 50 requests per call");
      assert.ok(++alarms < 100);
    }
    return alarms;
  };
  return w;
}
const real = { fetch: globalThis.fetch, now: Date.now, log: console.log };
Date.now = () => NOW;
const logged = [];
console.log = (...a) => logged.push(a.join(" "));
const dsub = (endpoint = FCM) => ({ endpoint, keys, at: NOW - 48 * HOUR });
let err;
try {
  {
    const w = world({ db: { pushsubs: null } });
    await w.run();
    assert.deepEqual(w.reads, ["pushsubs"], "nobody subscribed: stop at once");
    assert.deepEqual(w.patches, []);
  }
  {
    // a review detected here + an entry an open laptop tab already wrote -> one push, on the phone
    const w = world({ db: {
      pushsubs: { u: { d1: dsub() } }, watchlist: { u: { AAPL: 1 }, other: { AAPL: 1 } }, reviewseen: { u: { AAPL: ["old"] }, other: { AAPL: ["old"] } },
      notifications: { u: { c: n({ ticker: "MSFT" }) } },
    } });
    assert.equal(await w.run(), 2, "detecting and sending are separate calls");
    assert.equal(w.patches.length, 2, "detections, then the pushed stamps");
    assert.deepEqual(w.patches[0]["reviewseen/u/AAPL"], ["old", KEY]);
    assert.ok(!Object.keys(w.patches[0]).some((k) => k.includes("/other")), "nobody without a device is written");
    assert.equal(Object.keys(w.patches[1]).filter((k) => k.endsWith("/pushed")).length, 2);
    assert.ok(w.order.lastIndexOf("PATCH marketpulse-df5d9-default-rtdb.europe-west1.firebasedatabase.app/.json") < w.order.findIndex((x) => x.includes("fcm")), "stamped before sent");
    assert.equal(w.pushed.length, 1);
    const h = w.pushed[0].headers;
    assert.equal(h.ttl, "86400");
    assert.equal(h["content-encoding"], "aes128gcm");
    assert.match(h.authorization, /^vapid t=/);
    assert.equal(w.pushed[0].redirect, "manual");
    assert.ok(!w.reads.some((p) => p.includes("other")) && !w.reads.includes("notifications"), "only users with a device are read, one by one");
    // same snapshot an hour later: reviewseen isn't read again
    w.reads.length = 0;
    await w.run();
    assert.ok(!w.reads.includes("reviewseen/u"), "same generatedAt: reviews are skipped");
    assert.ok(w.reads.includes("notifications/u"));
  }
  {
    // one account stores more than the Worker can hold: that account is skipped, nobody else
    const w = world({ db: { pushsubs: { big: { d1: dsub() }, u: { d2: dsub() } }, notifications: { big: { a: n(), junk: "x".repeat(2e6) }, u: { a: n() } } } });
    await w.run();
    assert.equal(w.pushed.length, 1);
    assert.ok(!w.patches.some((p) => Object.keys(p).some((k) => k.includes("/big/"))));
  }
  {
    // a user or the feed that failed gets the same snapshot again next hour
    let down = true;
    const w = world({ db: { pushsubs: { u: { d1: dsub() } }, watchlist: { u: { AAPL: 1 } }, reviewseen: { u: { AAPL: ["old"] } } }, fail: (_m, p) => down && String(p).includes("watchlist") });
    await w.run();
    assert.equal(w.pushed.length, 0);
    down = false;
    w.recentOk = false;
    await w.run();
    w.recentOk = true;
    await w.run();
    assert.equal(w.pushed.length, 1, "not lost");
  }
  {
    // the call is killed (memory, CPU) while on the first page of users: the next one moves on
    const pushsubs = {}, notifications = {};
    for (let i = 0; i < 12; i++) { pushsubs[`u${i}`] = { d: dsub() }; notifications[`u${i}`] = { a: n() }; }
    let killed;
    const dying = new Promise((r) => (killed = r));
    const w = world({ db: { pushsubs, notifications } });
    const f = globalThis.fetch;
    globalThis.fetch = (url, i) => (String(url).includes("/pushsubs/u0.json") ? (killed(), new Promise(() => {})) : f(url, i));
    await w.poke();
    void w.step();
    await dying;
    await new Promise((r) => setTimeout(r, 50));
    w.pushed.length = 0;
    await w.run();
    assert.equal(w.pushed.length, 6, "the users behind it still get theirs");
    globalThis.fetch = f;
    await w.run();
    assert.equal(w.pushed.length, 18, "and the skipped page is tried again next hour (this fake keeps no stamps, so all 12)");
  }
  {
    // the next hourly poke lands while a long run is still going: carry on, don't start over
    const pushsubs = {};
    for (let i = 0; i < 20; i++) pushsubs[`u${i}`] = { d: dsub() };
    const w = world({ db: { pushsubs } });
    const kv0 = w.kv;
    await w.poke();
    await w.step();
    const left = kv0.get("detect").uids.length;
    assert.ok(left > 0 && left < 20);
    await w.poke();
    assert.equal(kv0.get("detect").uids.length, left);
  }
  {
    const bad = { "tracked-AAPL": { type: "review", ticker: "AAPL", at: NOW - HOUR, read: false } };
    const w = world({ db: {
      pushsubs: { bad: { d1: dsub() }, u: { d2: dsub() } }, watchlist: { bad: { AAPL: 1 } }, reviewseen: { bad: { AAPL: ["old"] } },
      trackreq: { bad: { AAPL: 1 } }, trackRequests: { AAPL: { tracked: true } }, notifications: { bad, u: { a: n() } },
    } });
    await w.run();
    assert.equal(w.pushed.length, 2, "one user's odd data doesn't stop the others");
  }
  {
    const w = world({ recentOk: false, db: { pushsubs: { u: { d1: dsub() } }, notifications: { u: { a: n() } } } });
    await w.run();
    assert.equal(w.pushed.length, 1, "the site being down doesn't stop what is already in the bell");
  }
  {
    // 45 users, a different fate per device; every other device is still reached
    const pushsubs = {}, notifications = {};
    for (let i = 0; i < 45; i++) { pushsubs[`u${i}`] = { [`d${i}`]: dsub(`${FCM}${i}`) }; notifications[`u${i}`] = { a: n() }; }
    const fate = { [`${FCM}0`]: 410, [`${FCM}1`]: 404, [`${FCM}2`]: 500, [`${FCM}3`]: 429, [`${FCM}4`]: "throw" };
    pushsubs.u5.d5.keys = { p256dh: "junk", auth: "junk" };
    const w = world({ db: { pushsubs, notifications }, status: (u) => fate[u] ?? 201 });
    await w.run();
    assert.equal(w.pushed.length, 44, "all but the device whose keys can't encrypt");
    assert.deepEqual(w.patches.filter((p) => Object.keys(p).some((k) => k.startsWith("pushsubs"))).reduce((a, p) => ({ ...a, ...p }), {}),
      { "pushsubs/u0/d0": null, "pushsubs/u1/d1": null }, "only dead devices are removed");
    assert.equal([...w.kv.keys()].filter((k) => k.startsWith("q:")).length, 0);
    assert.ok(!logged.join("\n").match(/googleapis|u\d|d\d\b/), "no users or endpoints in the log");
  }
  {
    // Google has answered 410 for a seconds-old subscription that worked a moment later
    const w = world({ db: { pushsubs: { u: { d: { ...dsub(), at: NOW - 60_000 } } }, notifications: { u: { a: n({ at: NOW - 1000 }) } } }, status: () => 410 });
    await w.run();
    assert.equal(w.pushed.length, 1);
    assert.ok(!w.patches.some((p) => "pushsubs/u/d" in p), "a device just turned on is not removed");
  }
  {
    // a batch is taken off the queue before it is sent, so a crash can't repeat or block it
    const w = world({ db: {} });
    w.kv.set("q:1", [{ uid: "u", id: "d", sub: dsub(), payload: {} }]);
    let left;
    const f = globalThis.fetch;
    globalThis.fetch = async (...a) => ((left = w.kv.has("q:1")), f(...a));
    await new PushSender({ storage: { get: async (k) => w.kv.get(k), delete: async (k) => w.kv.delete(k), setAlarm: async () => {}, list: async () => new Map([...w.kv].slice(0, 1)) } }, env, vapidPub).alarm();
    assert.equal(left, false);
    assert.equal(w.pushed.length, 1);
  }
  {
    let started = 0;
    const e = { ...env, PUSH: { idFromName: (x) => x, get: () => ({ fetch: async () => void started++ }) } };
    await worker.scheduled({}, e);
    assert.equal(started, 1);
    await worker.scheduled({}, { ...e, VAPID_PRIVATE_KEY: undefined });
    await worker.scheduled({}, { ...e, FIREBASE_SERVICE_ACCOUNT: undefined });
    assert.equal(started, 1, "a missing secret: quietly nothing");
    assert.equal(exported, PushSender, "wrangler needs the class exported from the entry file");
    const toml = readFileSync(new URL("../worker/wrangler.toml", import.meta.url), "utf8");
    assert.match(toml, /crons = \["0 \* \* \* \*"\]/);
    assert.match(toml, /tag = "v2"\nnew_sqlite_classes = \["PushSender"\]/);
  }
} catch (e) {
  err = e;
} finally {
  globalThis.fetch = real.fetch;
  Date.now = real.now;
  console.log = real.log;
}
if (err) throw err;
assert.equal(unb64u(VAPID_PUBLIC_KEY).length, 65);
console.log("worker push: ok");
