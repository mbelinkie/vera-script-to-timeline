import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers";

import { createGraphqlLimiter, isRateLimited, retryAfterMs } from "./github-graphql-limit.mjs";

const refused = (text) => Object.assign(new Error("Command failed: gh api graphql"), { stderr: text });

test("at most four GraphQL calls run at once", async () => {
  const limited = createGraphqlLimiter({ sleep: async () => {} });
  let active = 0;
  let peak = 0;
  const releases = [];
  const calls = Array.from({ length: 10 }, (_, index) => limited(async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => releases.push(resolve));
    active -= 1;
    return index;
  }));
  let settled = false;
  const all = Promise.all(calls).finally(() => { settled = true; });
  while (!settled) {
    await new Promise((resolve) => setImmediate(resolve));
    releases.shift()?.();
  }
  assert.deepEqual(await all, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(peak, 4);
});

test("a rate-limited call retries after 2, 5, 15 and 30 seconds, then fails", async () => {
  const slept = [];
  const limited = createGraphqlLimiter({ sleep: async (ms) => { slept.push(ms); } });
  let attempts = 0;
  await assert.rejects(limited(async () => {
    attempts += 1;
    throw refused("gh: API rate limit already exceeded for user ID 1.");
  }), /Command failed/);
  assert.equal(attempts, 5);
  assert.deepEqual(slept, [2_000, 5_000, 15_000, 30_000]);
});

test("a call that succeeds after a refusal returns its value and honours Retry-After", async () => {
  const slept = [];
  const limited = createGraphqlLimiter({ sleep: async (ms) => { slept.push(ms); } });
  let attempts = 0;
  const value = await limited(async () => {
    attempts += 1;
    if (attempts === 1) throw refused("You have exceeded a secondary rate limit. Retry-After: 60");
    if (attempts === 2) throw refused("HTTP 429: Too Many Requests");
    return "ok";
  });
  assert.equal(value, "ok");
  assert.deepEqual(slept, [60_000, 5_000]);
});

test("other failures, including a plain 403, fail at once", async () => {
  const slept = [];
  const limited = createGraphqlLimiter({ sleep: async (ms) => { slept.push(ms); } });
  await assert.rejects(limited(async () => { throw refused("HTTP 403: Resource not accessible by integration"); }));
  await assert.rejects(limited(async () => { throw new Error("Permissions denied"); }));
  assert.deepEqual(slept, []);
});

test("rate-limit detection covers GitHub's refusal shapes", () => {
  assert.ok(isRateLimited(refused("API rate limit already exceeded for user ID 123.")));
  assert.ok(isRateLimited({ stdout: '{"errors":[{"type":"RATE_LIMITED"}]}' }));
  assert.ok(isRateLimited(new Error("You have exceeded a secondary rate limit")));
  assert.equal(isRateLimited(new Error("Could not resolve to an Issue")), false);
  assert.equal(retryAfterMs(refused("retry-after: 9999")), 120_000);
  assert.equal(retryAfterMs({ retryAfter: 3 }), 3_000);
  assert.equal(retryAfterMs(refused("no header")), 0);
});

test("a refusal pauses other callers until its backoff ends", async () => {
  let wake;
  const order = [];
  const limited = createGraphqlLimiter({ sleep: (ms) => new Promise((resolve) => { wake = () => { order.push(`woke ${ms}`); resolve(); }; }) });
  let first = true;
  const refusedCall = limited(async () => {
    if (first) { first = false; throw refused("secondary rate limit"); }
    order.push("retried");
  });
  await new Promise((resolve) => setImmediate(resolve));
  const other = limited(async () => { order.push("other"); });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, []);
  wake();
  await Promise.all([refusedCall, other]);
  assert.deepEqual(order.slice(0, 1), ["woke 2000"]);
  assert.deepEqual(order.slice(1).sort(), ["other", "retried"]);
});
