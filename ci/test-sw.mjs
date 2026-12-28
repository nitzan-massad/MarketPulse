// public/sw.js — the service worker that shows a push while the app is closed.
// Run: node ci/test-sw.mjs
//
// Runs the real file in node:vm with a fake `self`, firing its own listeners.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

function load(windows = []) {
  const on = {};
  const shown = [];
  const opened = [];
  let claimed = 0;
  const self = {
    addEventListener: (type, fn) => (on[type] = fn),
    location: { origin: "https://app.test" },
    registration: { showNotification: async (title, opts) => void shown.push([title, JSON.parse(JSON.stringify(opts))]) },
    clients: { matchAll: async (o) => windows.filter((w) => !w.uncontrolled || o?.includeUncontrolled), openWindow: async (u) => void opened.push(u), claim: async () => void claimed++ },
  };
  vm.runInNewContext(src, { self, URL });
  const fire = async (type, ev = {}) => {
    let p;
    on[type]({ ...ev, waitUntil: (x) => (p = x) });
    await p;
  };
  return { on, shown, opened, fire, claimed: () => claimed };
}
const push = (o) => ({ data: { json: () => o } });

{
  const sw = load();
  await sw.fire("push", push({ title: "T", body: "B", url: "/s/AAPL", icon: "/push/review.png", tag: "n1" }));
  assert.deepEqual(sw.shown, [["T", { body: "B", icon: "/push/review.png", badge: "/badge-96.png", tag: "n1", data: { url: "/s/AAPL" } }]]);
}
{
  const sw = load();
  await sw.fire("push", push({ title: "T", body: "B", url: "/watch" }));
  assert.equal(sw.shown[0][1].icon, "/icon-192.png", "no icon in the push -> the app's own");
}
{
  // iOS revokes a subscription whose pushes show nothing
  const sw = load();
  await sw.fire("push", { data: null });
  await sw.fire("push", { data: { json: () => { throw new SyntaxError("not JSON"); } } });
  assert.deepEqual(sw.shown.map((s) => s[0]), ["MarketPulse", "MarketPulse"]);
}
const click = (url) => {
  const n = { data: { url }, closed: false, close() { this.closed = true; } };
  return { notification: n };
};
{
  const calls = [];
  const win = { focus: async () => (calls.push("focus"), win), navigate: async (u) => void calls.push(u) };
  const sw = load([win]);
  const ev = click("/s/AAPL");
  await sw.fire("notificationclick", ev);
  assert.ok(ev.notification.closed);
  assert.deepEqual(calls, ["focus", "https://app.test/s/AAPL"]);
  assert.deepEqual(sw.opened, []);
}
{
  const sw = load([]);
  await sw.fire("notificationclick", click("/s/AAPL"));
  assert.deepEqual(sw.opened, ["https://app.test/s/AAPL"]);
}
{
  // a page this worker doesn't control can't be navigated, and focusing it uses up the tap that
  // openWindow needs: leave it alone
  let focused = false;
  const win = { uncontrolled: true, focus: async () => ((focused = true), win), navigate: async () => { throw new TypeError("uncontrolled"); } };
  const sw = load([win]);
  await sw.fire("notificationclick", click("/s/AAPL"));
  assert.equal(focused, false);
  assert.deepEqual(sw.opened, ["https://app.test/s/AAPL"]);
}
{
  const sw = load();
  await sw.fire("activate");
  assert.equal(sw.claimed(), 1, "takes over open tabs, so a tap can navigate them");
  assert.equal(sw.on.fetch, undefined, "a fetch handler would serve stale data");
}
console.log("service worker: ok");
