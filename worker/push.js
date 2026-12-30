// What the hourly push run writes and sends. Pure: no network, no clock (ci/test-worker-push.mjs).
// Patches are root-relative RTDB patches. worker/pushSender.js does the reading, writing and sending.
import { reviewKey, unmark } from "../src/reviewAlerts.ts";

// The only hosts the Worker will POST to: users write these rows. Same list as the `pushsubs` rule
// in database.rules.json (the test compares them).
export const ENDPOINT = /^https:\/\/(fcm\.googleapis\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)\//;
const TICKER = /^[A-Z0-9.-]{1,12}$/;
const DB_KEY = /^[A-Z0-9_-]{1,12}$/; // a ticker usable as an RTDB path segment
const MAX_AGE_MS = 24 * 3_600_000;
// ponytail: flat cap so one account can't fill the queue with fake devices; newest win.
const MAX_DEVICES = 10;

/** New reviews on watched stocks, as src/useReviewAlerts.ts finds them in an open tab.
 *  `recent`: the tickers with a review in the last days (public/reviews-recent.json). */
export function planReviews(uid, { watchlist, seen, notifs, recent, now, newId }) {
  const watched = new Set(Array.isArray(watchlist) ? watchlist : Object.keys(watchlist || {}));
  const patch = {};
  for (const r of recent) {
    if (!watched.has(r.t) || !DB_KEY.test(r.t) || !seen?.[r.t]) continue; // no baseline yet: the app sets it
    const old = Object.values(seen[r.t]);
    const known = new Set(old.map((k) => unmark(String(k))));
    const keys = (r.keys ?? [reviewKey(r)]).filter((k) => !known.has(k)); // no `keys`: a snapshot from before it had them
    if (!keys.length) continue;
    patch[`reviewseen/${uid}/${r.t}`] = [...old, ...keys];
    // tracked-* ids are planTracked's, which would overwrite this
    const open = Object.entries(notifs || {}).find(([id, n]) => n?.type === "review" && n.ticker === r.t && !n.read && !id.startsWith("tracked-"));
    if (open) {
      // whole, not just the changed fields: the user may clear or read it before this lands
      patch[`notifications/${uid}/${open[0]}`] = { ...open[1], keys: [...new Set([...Object.values(open[1].keys ?? []), ...keys])], at: now, read: false };
    } else {
      patch[`notifications/${uid}/${newId()}`] = { type: "review", ticker: r.t, ...(typeof r.c === "string" && r.c ? { company: r.c } : {}), keys, at: now, read: false };
    }
  }
  return patch;
}

/** "Track this stock" requests that landed: the same entry and id src/useNotifications.ts writes. */
export function planTracked(uid, { trackreq, trackRequests, now }) {
  const patch = {};
  for (const k of Object.keys(trackreq || {})) {
    if (trackRequests?.[k]?.tracked !== true) continue;
    patch[`notifications/${uid}/tracked-${k}`] = { type: "tracked", ticker: k.replace(/_/g, "."), at: now, read: false };
    patch[`trackreq/${uid}/${k}`] = null;
  }
  return patch;
}

/** `notifs` as it will read once `patch` is written. */
export function applyNotifs(uid, notifs, patch) {
  const out = { ...notifs };
  for (const [path, v] of Object.entries(patch)) {
    const [root, u, id] = path.split("/");
    if (root === "notifications" && u === uid) out[id] = v;
  }
  return out;
}

/** The only place that knows notification types. Newest first; a type not listed is still sent. */
export function pushText(list) {
  const tickers = [...new Set(list.map((n) => n.ticker))];
  if (list.length > 1) {
    const more = tickers.length > 3 ? ` +${tickers.length - 3}` : "";
    return { title: "MarketPulse", body: `New alerts: ${tickers.slice(0, 3).join(", ")}${more}`, url: "/watch", icon: "/icon-192.png" };
  }
  const [n] = list;
  const count = Object.keys(n.keys ?? {}).length;
  const [body, icon] =
    n.type === "review" ? [count > 1 ? `${count} new analyst ratings for ${n.ticker}` : `New analyst rating for ${n.ticker}`, "/push/review.png"]
    : n.type === "tracked" ? ["Now tracking: ratings, targets and scores are available", "/push/tracked.png"]
    : ["New alert", "/icon-192.png"];
  // the stock first, by ticker and name (a review alert carries the company's name)
  const company = n.type === "review" && typeof n.company === "string" ? n.company.trim().slice(0, 60) : "";
  return { title: company ? `${n.ticker} · ${company}` : n.ticker, body, url: `/s/${n.ticker}`, icon };
}

/** One push per device for everything unread it hasn't been sent. null = nothing to do.
 *  `tag` has the time in it: a send repeated by a retry replaces itself, but a bumped entry is a new
 *  notification (one that reuses a tag still on screen arrives without sound). */
export function planPush(uid, { subs, notifs, now }) {
  const due = Object.entries(notifs || {})
    .filter(([, n]) => n && !n.read && TICKER.test(n.ticker) && n.at > (n.pushed ?? 0) && n.at > now - MAX_AGE_MS)
    .sort(([, a], [, b]) => b.at - a.at);
  const devices = Object.entries(subs || {})
    .filter(([, s]) => s?.keys && ENDPOINT.test(s.endpoint))
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, MAX_DEVICES);
  const patch = {};
  const sends = [];
  for (const [id, { endpoint, keys, at }] of devices) {
    const mine = due.filter(([, n]) => n.at > at);
    if (!mine.length) continue;
    for (const [nid, n] of mine) patch[`notifications/${uid}/${nid}/pushed`] = n.at;
    sends.push({ uid, id, at, sub: { endpoint, keys }, payload: { ...pushText(mine.map(([, n]) => n)), tag: `${mine[0][0]}:${mine[0][1].at}` } });
  }
  return sends.length ? { patch, sends } : null;
}

export function toBatches(sends, size) {
  const out = [];
  for (let i = 0; i < sends.length; i += size) out.push(sends.slice(i, i + size));
  return out;
}
