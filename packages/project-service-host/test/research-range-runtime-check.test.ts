import { expect, it } from "vitest";
import { runResearchRangeRuntimeCheck } from "./research-range-runtime-check.js";

it("proves Research range choices through Prep Media on the disposable mounted host", async () => {
  expect(await runResearchRangeRuntimeCheck()).toEqual({
    compareUntouched: { status: "supported" },
    keepPreserved: { status: "supported" },
    updateApplied: { status: "supported", revisions: 1 },
    staleOrRevokedRefusal: { status: "refused_as_expected",
      refusals: ["version_conflict", "action_not_allowed"] },
    unauthorizedActor: { status: "refused_as_expected",
      refusals: ["action_not_allowed"], researchReads: 0 },
    prepBoundInterval: { status: "supported", clipVersion: 4, startFrame: 0, endFrame: 8,
      decodedFrames: 8, frameRate: { numerator: 24000, denominator: 1001 } },
    prepFailureSafe: { status: "refused_as_expected",
      refusals: ["research_media_missing", "research_media_stale", "research_media_unavailable", "research_pin_changed"],
      revisions: 0 },
    retryReusesSavedUpdate: { status: "supported", additionalUpdateRevisions: 0,
      failedPrepRevisions: 0, bindingRevisions: 1, alreadyBoundRetryRevisions: 0 },
  });
}, 90_000);
