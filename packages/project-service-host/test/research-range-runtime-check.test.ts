import { expect, it } from "vitest";
import { runResearchRangeRuntimeCheck } from "./research-range-runtime-check.js";

it("proves Research range choices on the disposable mounted host", async () => {
  expect(await runResearchRangeRuntimeCheck()).toEqual({
    compareUntouched: { status: "supported" },
    keepPreserved: { status: "supported" },
    updateApplied: { status: "supported", revisions: 1 },
    staleOrRevokedRefusal: { status: "refused_as_expected",
      refusals: ["version_conflict", "action_not_allowed"] },
    unauthorizedActor: { status: "refused_as_expected",
      refusals: ["action_not_allowed"], researchReads: 0 },
  });
}, 90_000);
