// The Worker starts site.yml every 3 hours (GitHub's own schedule delivered ~3 of 8 runs a day) and
// asks for the AI post on every second one only: a post run costs ~2,060 of the 10,000 free daily
// neurons, so 8 would not fit. Run: node ci/test-worker-refresh.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../worker/index.js";

const realFetch = globalThis.fetch, realError = console.error, realLog = console.log;
let calls = [], reply = () => new Response(null, { status: 204 });
globalThis.fetch = async (url, init) => (calls.push({ url: String(url), init }), reply());
console.error = console.log = () => {};
let pokes = 0;
const env = {
  GH_TOKEN: "t", FIREBASE_SERVICE_ACCOUNT: "x", VAPID_PRIVATE_KEY: "x",
  PUSH: { idFromName: () => 1, get: () => ({ fetch: async () => (pokes++, new Response()) }) },
};
const at = (h, e = env) => worker.scheduled({ scheduledTime: Date.UTC(2026, 11, 29, h) }, e);
try {
  const started = [];
  for (let h = 0; h < 24; h++) {
    calls = [];
    await at(h);
    if (calls.length) started.push([h, JSON.parse(calls[0].init.body)]);
    assert.ok(calls.length <= 1);
    for (const c of calls) {
      assert.match(c.url, /\/actions\/workflows\/site\.yml\/dispatches$/);
      assert.equal(c.init.headers.authorization, "Bearer t");
    }
  }
  assert.deepEqual(started.map(([h]) => h), [0, 3, 6, 9, 12, 15, 18, 21]);
  assert.deepEqual(started.filter(([, b]) => !b.inputs.skip_post).map(([h]) => h), [0, 6, 12, 18], "4 post runs a day");
  for (const [, b] of started) assert.deepEqual(Object.keys(b.inputs), ["skip_post"], "never accept_data_loss or dry_run");
  assert.equal(pokes, 24, "the push check still runs every hour");

  pokes = 0;
  reply = () => new Response("no", { status: 401 });
  await at(3);
  reply = () => { throw new Error("network"); };
  await at(3);
  assert.equal(pokes, 2, "a failed start never stops the push check");

  calls = [];
  reply = () => new Response(null, { status: 204 });
  await at(3, { GH_TOKEN: "t" });
  assert.equal(calls.length, 1, "starts without the push secrets too");
} finally {
  globalThis.fetch = realFetch; console.error = realError; console.log = realLog;
}

// GitHub answers 422 to an input the workflow does not declare, so both sides must agree.
const yml = readFileSync(new URL("../.github/workflows/site.yml", import.meta.url), "utf8");
assert.match(yml, /\n      skip_post:\n(?: {8}.*\n)*? {8}type: boolean\n {8}default: false\n/);
const post = yml.slice(yml.indexOf("- name: Generate social post"), yml.indexOf("run: node ci/generate-posts.mjs"));
assert.match(post, /if: .*github\.event_name == 'workflow_dispatch'.*!inputs\.skip_post/, "the daily backup run and skip_post runs write no post");
assert.equal((yml.match(/- cron:/g) || []).length, 1);
assert.match(yml, /- cron: "\d+ \d+ \* \* \*"/, "GitHub's own schedule is only a once-a-day backup");
console.log("worker refresh: 8 starts a day, 4 with a post, push check unaffected — ok");
