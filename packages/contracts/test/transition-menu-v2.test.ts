import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ScriptDocumentV2 } from "../src/generated/contracts-v2.js";
import {
  CROSS_DISSOLVE_MENU_ID as cross,
  EDGE_WIPE_MENU_ID as wipe,
  SWISH_MENU_ID as swish,
  TRANSITION_MENU_BUILDS_V2,
  isTransitionMenuReorderV2,
  projectTransitionMenuV2,
  sameTransitionMenuOrderV2,
  transitionMenuAvailabilityV2,
  transitionMenuDescriptorV2,
  transitionMenuIdForEffectV2,
  transitionMenuIdsV2,
  transitionMenuRequestAvailabilityV2,
  transitionMenuUsesV2,
  type TransitionBuildTargetV2,
  type TransitionMenuRequestV2,
} from "../src/transition-menu-v2.js";

const target: TransitionBuildTargetV2 = {
  edition: "studio", build: "21.2.0.6", selectedIdentityVerified: true,
  scripting: "Local", route: "qualified_external_cli", freshProject: true,
  frameRate: { numerator: 24, denominator: 1 },
  directCompositionQualified: true, edgeWipeCompositionQualified: true,
};
const oldTarget = { ...target, build: "21.1.1.10" };
const adjacent: TransitionMenuRequestV2 = { placement: "adjacent", durationFrames: 24, alignment: "center" };
const edge = { ...adjacent, angle: 180 };
const unknown = "resolve/native/simple/future-effect";

describe("saved transition menu and qualified capability projection", () => {
  it("uses the same qualified Studio builds as Python delivery", () => {
    const versions = fileURLToPath(new URL("../../../python/vera_timeline_agent/resolve_studio_versions.py", import.meta.url));
    const result = execFileSync("python3", ["-c", `
import json, runpy, sys
versions = runpy.run_path(sys.argv[1])
print(json.dumps({
    "crossDissolve": [".".join(identity) for identity in versions["CROSS_DISSOLVE_IDENTITIES"]],
    "openingFade": [".".join(identity) for identity in versions["OPENING_FADE_IDENTITIES"]],
    "edgeWipe": [".".join(identity) for identity in versions["EDGE_WIPE_IDENTITIES"]],
    "swish": [".".join(identity) for identity in versions["SWISH_IDENTITIES"]],
    "restrictedCrossDissolve": [".".join(identity) for identity in versions["RESTRICTED_TRANSITION_IDENTITIES"]],
}))
`, versions], { encoding: "utf8" });
    expect(JSON.parse(result)).toEqual(TRANSITION_MENU_BUILDS_V2);
  });

  it("distinguishes absent from empty and preserves saved order without mutating settings", () => {
    expect(transitionMenuIdsV2(undefined)).toEqual([cross]);
    expect(transitionMenuIdsV2({})).toEqual([cross]);
    expect(transitionMenuIdsV2({ transitionMenu: [] })).toEqual([]);
    const settings = { transitionMenu: [wipe, unknown, cross] };
    const projection = projectTransitionMenuV2(settings, target);
    expect(projection.inMenu.map((entry) => entry.id)).toEqual([wipe, unknown, cross]);
    expect(projection.inMenu.map((entry) => entry.availability.available)).toEqual([true, false, true]);
    expect(projection.outsideMenu.map((entry) => entry.id)).toEqual([swish]);
    transitionMenuIdsV2(settings).reverse();
    expect(settings.transitionMenu).toEqual([wipe, unknown, cross]);
    expect(projectTransitionMenuV2({ transitionMenu: [] }, target).outsideMenu.map((entry) => entry.id)).toEqual([cross, wipe, swish]);
    expect(projectTransitionMenuV2(undefined).inMenu[0]?.availability.available).toBe(false);
  });

  it("#617 retains menu order across runtime changes without advertising an unsupported occurrence", () => {
    const settings = { transitionMenu: [wipe, cross] };
    for (const runtime of [target, oldTarget, undefined]) {
      const projected = projectTransitionMenuV2(settings, runtime);
      expect(projected.inMenu.map(entry => entry.id)).toEqual([wipe, cross]);
      expect(projected.inMenu.map(entry => entry.availability.available)).toEqual(
        runtime === target ? [true, true] : runtime === oldTarget ? [false, true] : [false, false]);
      expect(projected.outsideMenu.map(entry => entry.id)).toEqual([swish]);
    }
    expect(transitionMenuRequestAvailabilityV2(cross, target, { ...adjacent, durationFrames: 12 }, []).available).toBe(false);
    expect(transitionMenuRequestAvailabilityV2(cross, target, adjacent, []).available).toBe(true);
    expect(settings.transitionMenu).toEqual([wipe, cross]);
  });

  it("#2611 offers only catalog effects without a target, without qualifying native delivery", () => {
    expect(projectTransitionMenuV2({ transitionMenu: [cross, wipe, swish, unknown] }, undefined, true)
      .inMenu.map(entry => entry.availability.available)).toEqual([true, true, true, false]);
    expect(transitionMenuAvailabilityV2(cross).available).toBe(false);
    expect(transitionMenuRequestAvailabilityV2(cross, undefined, adjacent, [], false, true).available).toBe(true);
    expect(transitionMenuRequestAvailabilityV2(wipe, undefined, edge, [], false, true).available).toBe(true);
    expect(transitionMenuRequestAvailabilityV2(swish, undefined, { ...adjacent, durationFrames: 16 }, [], false, true).available).toBe(true);
    expect(transitionMenuRequestAvailabilityV2(cross, undefined, { ...adjacent, durationFrames: 7 }, [], false, true).available).toBe(false);
    expect(transitionMenuRequestAvailabilityV2(wipe, undefined, adjacent, [], false, true).available).toBe(false);
    expect(transitionMenuRequestAvailabilityV2(cross, target, { ...adjacent, durationFrames: 12 }, [], false, true).available).toBe(false);
    expect(transitionMenuRequestAvailabilityV2(wipe, oldTarget, edge, [], false, true).available).toBe(false);
  });

  it("compares exact order and accepts only unique permutations for reorder", () => {
    expect(sameTransitionMenuOrderV2([cross, wipe], [wipe, cross])).toBe(false);
    expect(sameTransitionMenuOrderV2([cross], [cross, wipe])).toBe(false);
    expect(sameTransitionMenuOrderV2([], [])).toBe(true);
    expect(isTransitionMenuReorderV2([cross, unknown], [unknown, cross])).toBe(true);
    expect(isTransitionMenuReorderV2([cross, wipe], [cross, cross])).toBe(false);
    expect(isTransitionMenuReorderV2([cross, cross], [cross, cross])).toBe(false);
    expect(isTransitionMenuReorderV2([cross, wipe], [cross, unknown])).toBe(false);
    expect(isTransitionMenuReorderV2([cross, wipe], [cross])).toBe(false);
  });

  it("maps only exact native identities, never display labels, Fusion namesakes or Cut", () => {
    expect(transitionMenuDescriptorV2(cross)).toMatchObject({
      effect: "Cross Dissolve", category: "simple",
      sourceIdentity: "resolve/native/simple/Cross Dissolve",
      fingerprint: "issue-292/studio-21.1.1.10/native-simple-cross-dissolve",
      route: "direct_add_transition",
    });
    expect(transitionMenuDescriptorV2(wipe)).toMatchObject({
      effect: "Edge Wipe", sourceIdentity: "resolve/native/simple/13",
      fingerprint: "issue-1034/studio-21.2.0.6/native-simple-edge-wipe",
      route: "seeded_native_otio",
    });
    expect(transitionMenuIdForEffectV2("Cross Dissolve")).toBe(cross);
    expect(transitionMenuIdForEffectV2("Edge Wipe")).toBe(wipe);
    for (const id of ["Cross Dissolve", "resolve/fusion/Cross Dissolve", "cut", unknown]) {
      expect(transitionMenuDescriptorV2(id)).toBeUndefined();
      expect(transitionMenuAvailabilityV2(id, target).available).toBe(false);
    }
    expect(transitionMenuIdForEffectV2("cross dissolve")).toBeUndefined();
  });

  it("includes active and reviewed uses independently of current menu membership", () => {
    const rows = [
      { id: "opening", toRowId: "first", effect: "Cross Dissolve", settings: { durationFrames: 24, alignment: "right" }, state: "active" },
      { id: "parked", fromRowId: "a", toRowId: "b", effect: "Cross Dissolve", settings: { opaque: "retain" }, state: "needs_review" },
      { id: "unrelated", fromRowId: "c", toRowId: "d", effect: "Edge Wipe", settings: { angle: 180 }, state: "active" },
    ] as const;
    const document = { scriptSettings: { transitionMenu: [] }, rowTransitions: [...rows] } as unknown as ScriptDocumentV2;
    expect(transitionMenuUsesV2(document, cross)).toEqual(rows.slice(0, 2));
    expect(transitionMenuUsesV2(document, unknown)).toEqual([]);
    expect(document.rowTransitions).toEqual(rows);
  });

  it("fails closed unless the exact trusted runtime and candidate composition are known", () => {
    for (const bad of [
      { ...target, edition: "free" },
      { ...target, build: "21.2.0.7" },
      { ...target, build: "21.2.1.6" },
      { ...target, selectedIdentityVerified: false },
      { ...target, scripting: "Network" },
      { ...target, route: "other" },
      { ...target, freshProject: false },
      { ...target, frameRate: { numerator: 24000, denominator: 1001 } },
    ] satisfies TransitionBuildTargetV2[]) {
      expect(transitionMenuAvailabilityV2(cross, bad).available).toBe(false);
      expect(transitionMenuAvailabilityV2(wipe, bad).available).toBe(false);
    }
    expect(transitionMenuAvailabilityV2(wipe, oldTarget).available).toBe(false);
    expect(transitionMenuAvailabilityV2(cross, oldTarget).available).toBe(true);
    expect(transitionMenuAvailabilityV2(cross, { ...target, directCompositionQualified: false }).available).toBe(false);
    expect(transitionMenuAvailabilityV2(wipe, { ...target, edgeWipeCompositionQualified: false }).available).toBe(false);
  });

  it("keeps logical defaults distinct from exact 21.2 delivery and opening limits", () => {
    const logical = { ...adjacent, durationFrames: 12 };
    expect(transitionMenuRequestAvailabilityV2(cross, target, logical, []).available).toBe(false);
    expect(transitionMenuRequestAvailabilityV2(cross, oldTarget, logical, []).available).toBe(true);
    expect(transitionMenuRequestAvailabilityV2(cross, target, adjacent, []).available).toBe(true);
    expect(transitionMenuRequestAvailabilityV2(cross, target, { ...adjacent, alignment: "left" }, []).available).toBe(false);
    const opening = { ...adjacent, placement: "opening", alignment: "right" } as const;
    expect(transitionMenuRequestAvailabilityV2(cross, target, opening, []).available).toBe(true);
    expect(transitionMenuRequestAvailabilityV2(cross, target, { ...opening, durationFrames: 12 }, []).available).toBe(false);
    expect(transitionMenuRequestAvailabilityV2(cross, oldTarget, { ...adjacent, durationFrames: 11 }, []).available).toBe(false);
    expect(transitionMenuRequestAvailabilityV2(cross, target, edge, []).available).toBe(false);
  });

  it("offers only measured transition settings on a qualified 21.2.1 Build", () => {
    const tested = { ...target, build: "21.2.1.7" };
    const opening = { ...adjacent, placement: "opening", alignment: "right" } as const;
    expect(transitionMenuRequestAvailabilityV2(cross, tested, adjacent, []).available).toBe(true);
    expect(transitionMenuRequestAvailabilityV2(cross, tested, opening, []).available).toBe(true);
    expect(transitionMenuRequestAvailabilityV2(wipe, tested, edge, []).available).toBe(true);
    expect(transitionMenuRequestAvailabilityV2(cross, tested, { ...adjacent, durationFrames: 12 }, []).available).toBe(false);
    expect(transitionMenuRequestAvailabilityV2(cross, tested, { ...opening, alignment: "left" }, []).available).toBe(false);
    expect(transitionMenuAvailabilityV2(cross, { ...tested, edgeWipeCompositionQualified: false }).available).toBe(false);
  });

  it("only selects Edge Wipe with fixed settings and refuses mixed candidate effects", () => {
    expect(transitionMenuRequestAvailabilityV2(wipe, target, edge, ["Edge Wipe"]).available).toBe(true);
    for (const request of [
      { ...edge, angle: 90 }, adjacent, { ...edge, durationFrames: 12 },
      { ...edge, alignment: "right" }, { ...edge, placement: "opening" },
    ] satisfies TransitionMenuRequestV2[]) {
      expect(transitionMenuRequestAvailabilityV2(wipe, target, request, []).available).toBe(false);
    }
    expect(transitionMenuRequestAvailabilityV2(wipe, target, edge, ["Cross Dissolve"]).available).toBe(false);
    expect(transitionMenuRequestAvailabilityV2(cross, target, adjacent, ["Edge Wipe"]).available).toBe(false);
    expect(transitionMenuRequestAvailabilityV2(wipe, target, edge, ["unknown"]).available).toBe(false);
  });

  it("offers Swish only in its tested build, at even centered lengths from 6 to 16 frames (#2557)", () => {
    const tested = { ...target, build: "21.2.1.7" };
    const ask = { ...adjacent, durationFrames: 16 };
    expect(transitionMenuDescriptorV2(swish)).toMatchObject({ effect: "Swish", category: "fusion", sourceIdentity: "resolve/fusion/Pan Left" });
    expect(transitionMenuIdForEffectV2("Swish")).toBe(swish);
    expect(transitionMenuIdForEffectV2("Pan Left")).toBeUndefined();
    for (const durationFrames of [6, 8, 16]) {
      expect(transitionMenuRequestAvailabilityV2(swish, tested, { ...ask, durationFrames }, ["Swish"]).available).toBe(true);
    }
    for (const request of [{ ...ask, durationFrames: 4 }, { ...ask, durationFrames: 18 }, { ...ask, durationFrames: 7 },
      { ...ask, alignment: "left" }, { ...ask, placement: "opening" }, { ...ask, angle: 180 }] satisfies TransitionMenuRequestV2[]) {
      expect(transitionMenuRequestAvailabilityV2(swish, tested, request, []).available).toBe(false);
    }
    expect(transitionMenuRequestAvailabilityV2(swish, target, ask, []).available).toBe(false);
    expect(transitionMenuRequestAvailabilityV2(swish, tested, ask, ["Cross Dissolve"]).available).toBe(false);
  });
});
