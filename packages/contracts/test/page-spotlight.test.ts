import { describe, expect, it } from "vitest";
import { cuedPageGroups } from "../src/authoring-v2-page.js";
import type { NarrationBlockV2, PageSpotlightInputV1, StandaloneVisualPayloadV2 } from "../src/generated/contracts-v2.js";
import { applyPageEdit, pageHead, pinNewPlacement } from "../src/page-revision.js";
import { pageSpotlight, type PageSpotlightPlacement } from "../src/page-spotlight.js";
import { pageSource } from "../src/research-clip-client.js";
import { buildBaseHistory, ids } from "./page-revision-scenario.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const history = buildBaseHistory();
const revision = history.revisions.at(-1)!;
const PROJECT = id(900), WORDS = ["our", "sales", "grew", "fast"];
const row = {
  type: "narration", id: id(901), orderKey: "a0", version: 1, state: "active", text: WORDS.join(" "), overlayEvents: [],
  timingPolicy: "narration_spine", notes: [],
  tokens: WORDS.map((value, i) => { const startOffset = WORDS.slice(0, i).join(" ").length + (i ? 1 : 0);
    return { id: id(910 + i), value, startOffset, endOffset: startOffset + value.length }; }),
} as unknown as NarrationBlockV2;

type Change = [group: string, direction: "on" | "off"];
function placement(cues: [word: number, ...Change[]][], change: Partial<PageSpotlightPlacement> = {}): PageSpotlightPlacement {
  const pageCues = cues.map(([word, ...changes], i) => ({ id: id(950 + i),
    anchor: { blockId: row.id, tokenId: id(910 + word), affinity: "before", quotedWord: WORDS[word]!, anchorVersion: 1 },
    changes: changes.map(([groupId, direction]) => ({ groupId, direction })) }));
  const payload = { kind: "visual", payloadId: id(902), pictureKind: "capture", source: pageSource(PROJECT, revision),
    audioPolicy: "mute", pageFraming: { startPercent: 0, endPercent: 100, target: { kind: "auto" } }, pageCues,
    pagePin: pinNewPlacement(history, { placementId: id(902), cuedGroupIds: cuedPageGroups(pageCues as never) }),
  } as unknown as StandaloneVisualPayloadV2;
  return { payload, projectId: PROJECT, row, wordFrames: new Map([100, 112, 116, 180].map((frame, i) => [id(910 + i), frame])),
    pictures: [{ recordRange: { startFrame: 100, endFrame: 200 } }], frameRate: { numerator: 24000, denominator: 1001 }, ...change };
}
const input: PageSpotlightInputV1 = { payloadId: id(902), revision: { ...revision }, appearance: { dimPercent: 55, featherPageUnits: 5 } };
const { revenue, qualification } = ids;

describe("page highlights", () => {
  it("starts each fade on its word and names everything bright after it", () => {
    expect(pageSpotlight(placement([[0, [revenue, "on"]], [2, [revenue, "off"], [qualification, "on"]], [3, [qualification, "off"]]]), input))
      .toEqual({ version: 1, revisionHash: revision.revisionHash, appearance: input.appearance,
        fadeFrames: 8, // The length proved in Resolve.
        cues: [
          { cueId: id(950), frame: 0, groupIds: [revenue] },
          { cueId: id(951), frame: 16, groupIds: [qualification] },
          { cueId: id(952), frame: 80, groupIds: [] },
        ] });
  });

  it("keeps earlier groups bright until they are turned off, and skips a cue that changes nothing", () => {
    const result = pageSpotlight(placement([[0, [revenue, "on"]], [1, [revenue, "on"]], [2, [qualification, "on"]]]), input);
    expect(typeof result === "string" ? result : result.cues.map(({ frame, groupIds }) => [frame, groupIds]))
      .toEqual([[0, [revenue]], [16, [revenue, qualification]]]);
  });

  it("refuses missing, older or changed highlight geometry", () => {
    const saved = placement([[0, [revenue, "on"]]]);
    expect(pageSpotlight(saved, undefined)).toMatch(/not prepared/);
    expect(pageSpotlight(saved, { ...input, revision: { ...history.revisions.at(-2)! } })).toMatch(/not from the page version/);
    const later = applyPageEdit(history, pageHead(history), { kind: "rename_group", groupId: revenue, name: "New" }, "2026-12-02T10:00:00.000Z");
    if (!later.ok) throw new Error("fixture");
    expect(pageSpotlight(saved, { ...input, revision: { ...later.revision } })).toMatch(/not from the page version/);
    const moved = structuredClone(revision) as unknown as { groups: { regions: { box: { x: number } }[] }[] };
    moved.groups[0]!.regions[1]!.box.x += 1;
    expect(() => pageSpotlight(saved, { ...input, revision: moved })).toThrow("hash does not match");
  });

  it("refuses a colored background, multiple shots, or a page without its own narration", () => {
    const saved = placement([[0, [revenue, "on"]]]);
    expect(typeof pageSpotlight(saved, input)).toBe("object");
    expect(pageSpotlight({ ...saved, pictures: [{
      recordRange: { startFrame: 100, endFrame: 200 },
      pictureTreatment: { kind: "still_frame", pictureKind: "capture", framingPolicy: "contain",
        background: { mode: "solid", color: "#224466" } },
    }] }, input)).toMatch(/colored background/u);
    expect(pageSpotlight({ ...saved, pictures: [
      { recordRange: { startFrame: 100, endFrame: 140 } },
      { recordRange: { startFrame: 160, endFrame: 200 } },
    ] }, input)).toMatch(/one uninterrupted shot/u);
    expect(pageSpotlight({ ...saved, row: undefined }, input)).toMatch(/over its own narration/u);
  });

  it("refuses a cue whose word changed or is spoken while the page is away", () => {
    const cues: Parameters<typeof placement>[0] = [[3, [revenue, "on"]]];
    expect(pageSpotlight(placement(cues, { pictures: [{ recordRange: { startFrame: 100, endFrame: 180 } }] }), input)).toMatch(/not on screen/);
    expect(pageSpotlight(placement(cues, { pictures: [{ recordRange: { startFrame: 181, endFrame: 200 } }] }), input)).toMatch(/not on screen/);
    const reworded = { ...row, tokens: row.tokens.slice(0, 3) };
    expect(pageSpotlight(placement(cues, { row: reworded }), input)).toMatch(/no longer matches/);
  });
});
