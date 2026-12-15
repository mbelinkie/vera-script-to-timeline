import { setTimeout as delay } from "node:timers/promises";

// GitHub's burst (secondary) limit refuses calls even with most of the hourly
// allowance left. Keep at most a few GraphQL calls in flight and back off on refusals.
export const GRAPHQL_CONCURRENCY = 4;
export const RETRY_DELAYS_MS = Object.freeze([2_000, 5_000, 15_000, 30_000]);
const MAX_RETRY_AFTER_MS = 120_000;

function failureText(error) {
  return [error?.message, error?.stderr, error?.stdout].filter((part) => typeof part === "string").join("\n");
}

// A plain 403 (permissions, missing scope) is not retried: it would only add a minute of waiting.
export function isRateLimited(error) {
  const text = failureText(error);
  return /rate[ _-]?limit|abuse detection|HTTP 429/i.test(text);
}

export function retryAfterMs(error) {
  const seconds = Number.isFinite(error?.retryAfter) ? error.retryAfter
    : Number(/retry-after:?\s*(\d+)/i.exec(failureText(error))?.[1]);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MAX_RETRY_AFTER_MS) : 0;
}

export function createGraphqlLimiter({
  concurrency = GRAPHQL_CONCURRENCY, delays = RETRY_DELAYS_MS, sleep = (ms) => delay(ms),
} = {}) {
  let active = 0;
  const waiting = [];
  const acquire = () => {
    if (active < concurrency) { active += 1; return Promise.resolve(); }
    return new Promise((resolve) => waiting.push(resolve));
  };
  const release = () => {
    const next = waiting.shift();
    if (next) next(); else active -= 1;
  };
  return async function limited(call) {
    for (let attempt = 0; ; attempt += 1) {
      let failure;
      await acquire();
      try {
        return await call();
      } catch (error) {
        if (attempt >= delays.length || !isRateLimited(error)) throw error;
        failure = error;
      } finally {
        release();
      }
      await sleep(Math.max(delays[attempt], retryAfterMs(failure)));
    }
  };
}

// One limiter per process, shared by every GraphQL caller in the board refresh.
export const limitGraphql = createGraphqlLimiter();
