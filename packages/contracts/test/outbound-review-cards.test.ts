import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildOutboundReviewCards, flagNewerScriptRows,
  type OutboundReviewInput,
} from "../src/outbound-review-cards.js";

function fixture(id: string): OutboundReviewInput {
  return JSON.parse(readFileSync(new URL(
    `../../../tests/data/review_scenarios/${id}/outbound.json`, import.meta.url,
  ), "utf8")) as OutboundReviewInput;
}

function card(rows: string[], ...kinds: string[]) {
  return { rows, kinds, disposition: "selected" };
}

function doc(...ids: string[]) {
  return { activeDraft: { blocks: ids.map((id) => ({ id, type: "narration", text: id })) } };
}

function event(eventId: string, blockId: string, startFrame: number) {
  return {
    eventId, kind: "visual", trackId: "V1",
    recordRange: { startFrame, endFrame: startFrame + 10 },
    sourceRange: { startFrame: 0, endFrame: 10 },
    provenance: { blockId, deliveredSourceHash: "media-a" },
    pictureTreatment: { scale: 1 },
  };
}

type Events = OutboundReviewInput["baselineManifest"]["events"];

function synthetic(before: string[], after: string[], baselineEvents: Events = [event("a", "r1", 0)], currentEvents: Events = baselineEvents): OutboundReviewInput {
  return {
    baselineDocument: doc(...before), currentDocument: doc(...after),
    baselineManifest: { events: baselineEvents }, currentManifest: { events: currentEvents },
  };
}

describe("outbound review — complete saved #137 examples", () => {
  const combined = [
    card(["r5"], "row-edited"),
    card(["r11", "r12", "r13"], "rows-removed"),
    card(["r18"], "row-edited"),
    card(["r19"], "music"),
  ];
  const examples = [
    ["C01", [card(["r18"], "row-edited")]],
    ["C02", [card(["r8"], "row-edited")]],
    ["C03a", [card(["r6"], "row-edited")]],
    ["C03b", [card(["r13"], "row-edited")]],
    ["C04", [card(["r4b"], "rows-added")]],
    ["C05", [card(["r11", "r12", "r13"], "rows-removed")]],
    ["C06", [card(["r11", "r12", "r13"], "rows-moved")]],
    ["C07", [card(["r5"], "rows-moved")]],
    ["C08", [card(["r3"], "row-edited")]],
    ["C09", [card(["r5"], "row-edited")]],
    ["C10", [card(["r2"], "row-edited")]],
    ["C11", [card(["r7"], "row-edited")]],
    ["C12", [card(["r8"], "row-edited")]],
    ["C13", [card(["r6", "r7"], "clips-traded", "row-edited")]],
    ["C14", [card(["r21"], "row-edited")]],
    ["C15a", [card(["r8"], "music")]],
    ["C15b", [card(["r8"], "music")]],
    ["C15c", [card(["r8"], "music")]],
    ["C16", [card(["r19"], "music")]],
    ["C18", [card(["r6"], "row-edited")]],
    ["C17a", [card(["r15"], "row-edited")]],
    // Inbound-only designs: script-side Python prototype parity.
    ["C17b", [card(["r15"], "row-edited")]],
    ["O01b", []],
    ["O02", [card(["r13"], "row-edited"), card(["r18"], "row-edited")]],
    ["O03", [card(["r15"], "row-edited")]],
    ["O05", [card(["r18b"], "rows-added")]],
    ["O07a", [card(["sec2"], "marker")]],
    ["O07b", [card(["sec2"], "marker")]],
    ["O07c", [card(["sec2"], "marker")]],
    ["O09", combined],
    ["CR-I", [card(["r15"], "row-edited")]],
    ["CR-O", combined],
  ] as const;
  const root = new URL("../../../tests/data/review_scenarios/", import.meta.url);
  it("O03 offers Update row only for a new edit since opening", () => {
    const input = fixture("O03");
    const opened = structuredClone(input);
    const latest = JSON.parse(readFileSync(new URL("O03/latest-script.json", root), "utf8")) as OutboundReviewInput["currentDocument"];
    expect(buildOutboundReviewCards(input, latest)).toEqual({
      cards: [{
        ...card(["r15"], "row-edited"), newerRows: ["r15"],
        badge: "Newer script version available", action: "Update row",
      }],
      counts: { selected: 1, skipped: 0, blocked: 0 },
    });
    expect(buildOutboundReviewCards(input, opened.currentDocument)).toEqual(buildOutboundReviewCards(input));
    expect(input).toEqual(opened);
    expect(() => buildOutboundReviewCards(input, { ...latest, id: "different" })).toThrow(/another project/);
  });

  it("refreshes an already selected review without resetting skips or block reasons", () => {
    const cards = [
      { id: "a", rows: ["r1"], disposition: "skipped" },
      { id: "b", rows: ["r2"], disposition: "blocked", blockedReason: "offline" },
    ];
    const opened = doc("r1", "r2");
    const latest = structuredClone(opened);
    latest.activeDraft.blocks[0]!.text = "New wording";
    const marked = flagNewerScriptRows(cards, opened, latest);
    expect(marked[0]).toMatchObject({ ...cards[0], action: "Update row", newerRows: ["r1"] });
    expect(marked[1]).toEqual(cards[1]);
    expect(flagNewerScriptRows(marked, latest, latest)).toEqual(cards);
    expect(marked[0]?.badge).toBe("Newer script version available");
    expect(cards[0]).not.toHaveProperty("action");
  });

  it("keeps the badge on the affected music owner across a multi-card review", () => {
    const input = fixture("O09");
    const latest = { ...input.currentDocument, rowAudioSpans: [{ startRowId: "r19", endRowId: "r22" }] };
    const { cards } = buildOutboundReviewCards(input, latest);
    expect(cards.filter(c => c.badge).map(c => c.newerRows)).toEqual([["r19"]]);
  });

  it("keeps a trade with a moved row as one card, with no row on two cards", () => {
    const input = structuredClone(fixture("C13"));
    const blocks = [...input.currentDocument.activeDraft.blocks];
    const [row] = blocks.splice(blocks.findIndex(({ id }) => id === "r7"), 1);
    blocks.splice(blocks.findIndex(({ id }) => id === "r12"), 0, row!);
    const moved = { ...input, currentDocument: { ...input.currentDocument, activeDraft: { blocks } } };
    expect(buildOutboundReviewCards(moved).cards.map(({ rows }) => [...rows].sort())).toEqual([["r6", "r7"]]);
  });

  it("covers every live outbound fixture exactly once", () => {
    const index = JSON.parse(readFileSync(new URL("index.json", root), "utf8")) as { live: string[] };
    expect(examples.map(([id]) => id)).toEqual(
      index.live.filter((id) => existsSync(new URL(`${id}/outbound.json`, root))),
    );
  });
  it.each(examples)("%s: exact partition, kinds, selected counts and purity", (id, cards) => {
    const input = fixture(id);
    const original = structuredClone(input);
    const result = buildOutboundReviewCards(input);
    expect(result).toEqual({
      cards, counts: { selected: cards.length, skipped: 0, blocked: 0 },
    });
    const design = JSON.parse(readFileSync(new URL(`${id}/design.json`, root), "utf8")) as {
      outbound?: { rows: string[] };
    };
    const rows = result.cards.flatMap((entry) => entry.rows);
    expect(new Set(rows).size).toBe(rows.length);
    if (design.outbound) {
      expect([...rows].sort()).toEqual([...design.outbound.rows].sort());
    } else {
      expect(["C17b", "CR-I"]).toContain(id);
    }
    expect(input).toEqual(original);
    expect(buildOutboundReviewCards(input)).toEqual(result);
  });
});

describe("outbound review structural and row-local cards", () => {
  it("does not make a card for an unchanged snapshot", () => {
    expect(buildOutboundReviewCards(synthetic(["r1"], ["r1"]))).toEqual({
      cards: [], counts: { selected: 0, skipped: 0, blocked: 0 },
    });
  });

  it("reads reconciled clips without source ranges and keeps music separate", () => {
    const voice = { ...event("voice", "r1", 0), kind: "narration", sourceRange: null };
    const clip = {
      ...event("cut", "r1", 0), kind: "resolve_clip", sourceRange: null,
      resolveClip: { mediaId: "still", offset: 0, framing: { ZoomX: 1 } },
    };
    const bed = { ...clip, eventId: "bed", trackRole: "music", resolveClip: { mediaId: "song", offset: 1 } };
    const compare = (picture = clip, music = bed) => buildOutboundReviewCards(
      synthetic(["r1"], ["r1"], [voice, clip, bed], [voice, picture, music]),
    ).cards;
    expect(compare()).toEqual([]);
    expect(compare({ ...clip, resolveClip: { ...clip.resolveClip, framing: { ZoomX: 2 } } }))
      .toEqual([card(["r1"], "row-edited")]);
    expect(compare(clip, { ...bed, resolveClip: { ...bed.resolveClip, offset: 3 } }))
      .toEqual([card(["r1"], "music")]);
  });

  it("ignores absolute ripple and event ordering but detects a relative clip move", () => {
    const baseline = [event("a", "r1", 10), event("b", "r1", 15), event("c", "r2", 30)];
    const rippled = [event("c", "r2", 80), event("b", "r1", 45), event("a", "r1", 40)];
    expect(buildOutboundReviewCards(synthetic(["r1", "r2"], ["r1", "r2"], baseline, rippled)).cards).toEqual([]);
    const changed = [event("c", "r2", 80), event("b", "r1", 46), event("a", "r1", 40)];
    expect(buildOutboundReviewCards(synthetic(["r1", "r2"], ["r1", "r2"], baseline, changed)).cards)
      .toEqual([card(["r1"], "row-edited")]);
  });

  it("groups adjacent additions but not additions across an unchanged row", () => {
    expect(buildOutboundReviewCards(synthetic(["r1", "r2"], ["a", "b", "r1", "c", "r2"])).cards)
      .toEqual([card(["a", "b"], "rows-added"), card(["c"], "rows-added")]);
  });

  it("detects framing, source range, media and duration independently", () => {
    const baseline = event("a", "r1", 0);
    for (const changed of [
      { ...baseline, pictureTreatment: { scale: 2 } },
      { ...baseline, youtubePageComposite: { version: 1 } },
      { ...baseline, sourceRange: { startFrame: 1, endFrame: 11 } },
      { ...baseline, provenance: { blockId: "r1", deliveredSourceHash: "media-b" } },
      { ...baseline, recordRange: { startFrame: 0, endFrame: 11 } },
    ]) {
      expect(buildOutboundReviewCards(synthetic(["r1"], ["r1"], [baseline], [changed])).cards)
        .toEqual([card(["r1"], "row-edited")]);
    }
  });

  it("marks a changed page highlight as a row edit", () => {
    const before = { ...event("a", "r1", 0), pageSpotlight: { cues: [{ frame: 1 }] } };
    const after = { ...before, pageSpotlight: { cues: [{ frame: 2 }] } };
    const compare = (current: typeof before) => buildOutboundReviewCards(
      synthetic(["r1"], ["r1"], [before], [current]),
    ).cards;
    expect(compare(structuredClone(before))).toEqual([]);
    expect(compare(after)).toEqual([card(["r1"], "row-edited")]);
  });

  it("chooses the passage moved later on an equal-length swap", () => {
    expect(buildOutboundReviewCards(synthetic(["a", "b", "c", "d"], ["c", "d", "a", "b"], [], [])).cards)
      .toEqual([card(["a", "b"], "rows-moved")]);
  });
});

function bed(startFrame: number, endFrame: number, requestedEndFrame = endFrame) {
  return {
    ...event("bed", "r1", startFrame),
    kind: "music", trackId: "A2",
    recordRange: { startFrame, endFrame },
    music: { startRowId: "r1", endRowId: "r2", gainDb: -12, requestedEndFrame },
  };
}

function newBed(id: string, owner: string, endRowId: string, start: number, end: number) {
  const original = bed(start, end);
  return {
    ...original,
    eventId: id,
    provenance: { ...original.provenance, blockId: owner, sourceId: "music-source" },
    music: { ...original.music, startRowId: owner, endRowId },
  };
}

describe("outbound music, markers and presentation", () => {
  it("groups a new row and its newly added music bed into one selected card", () => {
    const baseline = [event("a", "r1", 0), event("b", "r2", 10)];
    const current = [
      baseline[0]!, event("n", "rNew", 10), event("b", "r2", 20),
      newBed("new-bed", "rNew", "r2", 10, 30),
    ];
    const input = synthetic(["r1", "r2"], ["r1", "rNew", "r2"], baseline, current);
    const original = structuredClone(input);
    const expected = {
      cards: [card(["rNew"], "music", "rows-added")],
      counts: { selected: 1, skipped: 0, blocked: 0 },
    };
    expect(buildOutboundReviewCards(input)).toEqual(expected);
    expect(input).toEqual(original);
    expect(buildOutboundReviewCards(input)).toEqual(expected);
  });

  it("keeps adjacent new rows and multiple beds in one card", () => {
    const baseline = [event("a", "r1", 0)];
    const current = [
      ...baseline, event("b", "new1", 10), event("c", "new2", 20),
      newBed("bed-a", "new1", "new2", 10, 30),
      newBed("bed-b", "new2", "new2", 20, 30),
      newBed("bed-c", "new1", "new1", 10, 20),
    ];
    expect(buildOutboundReviewCards(synthetic(["r1"], ["r1", "new1", "new2"], baseline, current)))
      .toEqual({
        cards: [card(["new1", "new2"], "music", "rows-added")],
        counts: { selected: 1, skipped: 0, blocked: 0 },
      });
  });

  it("keeps an existing bed moved to a new row on its baseline owner", () => {
    const baseline = [event("a", "r1", 0), event("b", "r2", 10), bed(0, 20)];
    const current = [
      baseline[0]!, event("n", "rNew", 10), event("b", "r2", 20),
      newBed("bed", "rNew", "r2", 10, 30),
    ];
    expect(buildOutboundReviewCards(synthetic(["r1", "r2"], ["r1", "rNew", "r2"], baseline, current)))
      .toEqual({
        cards: [card(["r1"], "music"), card(["rNew"], "rows-added")],
        counts: { selected: 2, skipped: 0, blocked: 0 },
      });
  });

  it("rejects a music owner absent from both snapshots", () => {
    const baseline = [event("a", "r1", 0)];
    expect(() => buildOutboundReviewCards(synthetic(["r1"], ["r1"], baseline, [
      ...baseline, newBed("orphan-bed", "missing", "r1", 0, 10),
    ]))).toThrow("Music review owner is absent from both snapshots: missing");
  });

  it("keeps separated additions separate and does not require a nonmusic event on the owner", () => {
    const baseline = [event("a", "r1", 0)];
    const current = [
      event("a", "r1", 10),
      newBed("bed-a", "new1", "new2", 0, 30),
      newBed("bed-b", "new2", "new2", 20, 30),
    ];
    expect(buildOutboundReviewCards(synthetic(["r1"], ["new1", "r1", "new2"], baseline, current)))
      .toEqual({
        cards: [card(["new1"], "music", "rows-added"), card(["new2"], "music", "rows-added")],
        counts: { selected: 2, skipped: 0, blocked: 0 },
      });
  });

  it("ignores a filled bed's ripple but detects explicit duration and local offset changes", () => {
    const rows = ["r1", "r2"];
    const baseline = [event("a", "r1", 10), event("b", "r2", 30), bed(12, 40)];
    const ripple = [event("a", "r1", 20), event("b", "r2", 55), bed(22, 65)];
    expect(buildOutboundReviewCards(synthetic(rows, rows, baseline, ripple)).cards).toEqual([]);
    const explicit = [ripple[0]!, ripple[1]!, bed(22, 60, 65)];
    expect(buildOutboundReviewCards(synthetic(rows, rows, baseline, explicit)).cards)
      .toEqual([card(["r1"], "music")]);
    const lengthened = [ripple[0]!, ripple[1]!, bed(22, 61, 65)];
    expect(buildOutboundReviewCards(synthetic(rows, rows, explicit, lengthened)).cards)
      .toEqual([card(["r1"], "music")]);
    const shifted = [ripple[0]!, ripple[1]!, bed(23, 65)];
    expect(buildOutboundReviewCards(synthetic(rows, rows, baseline, shifted)).cards)
      .toEqual([card(["r1"], "music")]);
  });

  it("#646 treats ambience, effects and speech like a bed", () => {
    const rows = ["r1", "r2"];
    const sound = (...range: Parameters<typeof bed>) => ({ ...bed(...range), kind: "row_audio", trackId: "A6", trackRole: "ambience" });
    const baseline = [event("a", "r1", 10), event("b", "r2", 30), sound(12, 40)];
    const ripple = [event("a", "r1", 20), event("b", "r2", 55), sound(22, 65)];
    expect(buildOutboundReviewCards(synthetic(rows, rows, baseline, ripple)).cards).toEqual([]);
    const quieter = { ...sound(12, 40), music: { ...sound(12, 40).music, gainDb: -20 } };
    expect(buildOutboundReviewCards(synthetic(rows, rows, baseline, [baseline[0]!, baseline[1]!, quieter])).cards)
      .toEqual([card(["r1"], "music")]);
  });

  it("merges bed and row edits, keeps baseline ownership, and counts one card", () => {
    const baseline = [event("a", "r1", 10), event("b", "r2", 30), bed(12, 40)];
    const moved = { ...bed(30, 40), music: { ...bed(30, 40).music, startRowId: "r2" } };
    const current = [{ ...baseline[0]!, pictureTreatment: { scale: 2 } }, baseline[1]!, moved];
    const input = synthetic(["r1", "r2"], ["r1", "r2"], baseline, current);
    expect(buildOutboundReviewCards(input)).toEqual({
      cards: [card(["r1"], "music", "row-edited")],
      counts: { selected: 1, skipped: 0, blocked: 0 },
    });
  });

  it("places music on its removed owner and groups it with a contiguous removal", () => {
    const baseline = [event("a", "r1", 10), event("b", "r2", 30), bed(12, 40)];
    expect(buildOutboundReviewCards(synthetic(["r1", "r2", "r3"], ["r3"], baseline, [])).cards)
      .toEqual([card(["r1", "r2"], "music", "rows-removed")]);
  });

  it("keeps added headings separate and presents mixed kinds in document order", () => {
    const base = synthetic(["r1", "r2", "r3"], ["r1", "r3", "r4"], [], []);
    const currentDocument = { activeDraft: { blocks: [
      { id: "sec", type: "section", title: "New heading" },
      { id: "r1", type: "narration", text: "edited" },
      ...doc("r3", "r4").activeDraft.blocks,
    ] } };
    expect(buildOutboundReviewCards({ ...base, currentDocument }).cards).toEqual([
      card(["sec"], "marker"), card(["r1"], "row-edited"),
      card(["r2"], "rows-removed"), card(["r4"], "rows-added"),
    ]);
  });

  it("ignores a marker's frame ripple and detects a changed following row", () => {
    const heading = { id: "sec", type: "section", title: "Heading" };
    const marker = { ...event("marker", "sec", 10), kind: "marker", sourceRange: null };
    const base = synthetic(["r1", "r2"], ["r1", "r2"], [marker],
      [{ ...marker, recordRange: { startFrame: 30, endFrame: 40 } }]);
    const baselineDocument = { activeDraft: { blocks: [heading, ...doc("r1", "r2").activeDraft.blocks] } };
    expect(buildOutboundReviewCards({ ...base, baselineDocument, currentDocument: baselineDocument }).cards)
      .toEqual([]);
    const currentDocument = { activeDraft: { blocks: [
      ...doc("r1").activeDraft.blocks, heading, ...doc("r2").activeDraft.blocks,
    ] } };
    expect(buildOutboundReviewCards({ ...base, baselineDocument, currentDocument }).cards)
      .toEqual([card(["sec"], "marker")]);
  });
});
