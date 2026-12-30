import { mkdtemp, readFile, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { flagNewerScriptRows } from "../src/outbound-review-cards.js";
import { buildOutboundReview, type OutboundComparison } from "../src/outbound-review.js";
import { lastOutboundSkips, outboundMemoryPath, rememberOutboundSkips } from "../src/outbound-review-memory.js";
import { executeOutbound, startOutbound, type OutboundAttempt } from "../src/selective-outbound.js";

const context = { source: "script", target: "timeline", baseline: "v3" };
const timeline = { projectId: "p", documentId: "d", resolveProjectId: "rp", timelineId: "t" };
let folder: string;
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), "vera-skips-")); });
afterEach(async () => { await rm(folder, { recursive: true }); });

function input(id: string): OutboundComparison {
  const saved = JSON.parse(readFileSync(new URL(
    `../../../tests/data/review_scenarios/${id}/outbound.json`, import.meta.url), "utf8")) as OutboundComparison;
  return { ...saved, resolveChangedRows: [], offlineSourceIds: [] };
}

async function update(attempt: OutboundAttempt, works = true): Promise<OutboundAttempt> {
  let fingerprint = attempt.current;
  let saved = attempt;
  return executeOutbound({
    exclusive: work => work(), load: () => Promise.resolve(saved),
    save: next => { saved = next; return Promise.resolve(); },
  }, {
    observe: () => Promise.resolve({ ...context, fingerprint }),
    apply: change => {
      if (!works) return Promise.reject(new Error("no"));
      const before = fingerprint;
      fingerprint = change.id;
      return Promise.resolve({ plan: attempt.plan.hash, change: change.id, target: context.target, before, after: fingerprint });
    },
    verify: () => Promise.resolve(true), reconcile: () => Promise.resolve("not-applied" as const),
  });
}

it("O02 marks the row skipped last time, and only that row, after a restart", async () => {
  const path = outboundMemoryPath(folder, timeline);
  expect(await lastOutboundSkips(path)).toEqual([]);
  const first = buildOutboundReview(input("O02"), context);
  const attempt = startOutbound(buildOutboundReview(input("O02"), context, [first.cards[1]!.id]).plan!);
  await rememberOutboundSkips(path, await update(attempt));
  const next = buildOutboundReview(input("O02"), context, "safe", await lastOutboundSkips(path));
  expect(next.cards.map(({ rows, skippedLastUpdate }) => [rows[0], skippedLastUpdate])).toEqual([["r13", true], ["r18", undefined]]);
  // It starts Selected like every other change, and can be skipped again.
  expect(next.counts).toEqual({ selected: 2, skipped: 0, blocked: 0 });
  // A later script edit adds its own notice without losing this one.
  const opened = input("O02").currentDocument;
  expect(flagNewerScriptRows(next.cards, opened, opened)[0]!.skippedLastUpdate).toBe(true);
});

it("each finished update replaces the last one's skips", async () => {
  const path = outboundMemoryPath(folder, timeline);
  const { cards } = buildOutboundReview(input("O02"), context);
  await rememberOutboundSkips(path, await update(startOutbound(buildOutboundReview(input("O02"), context, [cards[1]!.id]).plan!)));
  await rememberOutboundSkips(path, await update(startOutbound(buildOutboundReview(input("O02"), context).plan!)));
  expect(await lastOutboundSkips(path)).toEqual([]);
});

it("an unfinished update leaves the earlier skips alone, and Blocked rows are not skips", async () => {
  const path = outboundMemoryPath(folder, timeline);
  const offline = { ...input("CR-O"), offlineSourceIds: ["src-harbor-lights-theme"] };
  const { cards } = buildOutboundReview(offline, context);
  const attempt = startOutbound(buildOutboundReview(offline, context, [cards[0]!.id]).plan!);
  await expect(rememberOutboundSkips(path, await update(attempt, false))).rejects.toThrow(/unfinished/);
  expect(await lastOutboundSkips(path)).toEqual([]);
  await rememberOutboundSkips(path, await update(attempt));
  expect(await lastOutboundSkips(path)).toEqual(["r11", "r12", "r13", "r18"]);
  expect(await readFile(path, "utf8")).not.toContain("r19");
});

it("skips stay with their own timeline", () => {
  expect(outboundMemoryPath(folder, { ...timeline, timelineId: "other" })).not.toBe(outboundMemoryPath(folder, timeline));
});
