import { describe, expect, it } from "vitest";
import { indexResearchClipUsageV2 } from "../../contracts/src/research-clip-usage-v2.js";
import { validateScriptDocumentV2 } from "../../contracts/src/authoring-v2-validation.js";
import { researchClipAudioFixture, researchMirroredNote, researchOccurrence, researchStashFixture } from "../../contracts/test/issue-367-fixture.js";
import { createResearchClient } from "../../contracts/src/research-clip-client.js";
import { createHash } from "node:crypto";
import { sameAuthoringJsonV2 } from "../../contracts/browser/authoring-v2-json.js";

import { footageUsage, researchAudioUsage, researchQuoteUsage, researchStillUsage } from "../browser/research-panel.js";
import { filterLoggedResearchClips, filterResearchLibraryItems, libraryFilterOptions } from "../browser/research-search.js";

const projectId = "11111111-1111-4111-8111-111111111111";
const otherProject = "22222222-2222-4222-8222-222222222222";
const clips = [
  { id: "a", projectId, createdAt: "2026-11-10T12:00:00Z", video: { title: "Harbor" },
    englishText: "One long description ends in umbrellas", selection: { text: "first few words" },
    originalText: "puerto" },
  { id: "b", projectId, createdAt: "2026-11-11T12:00:00Z", video: { title: "Sensor" },
    englishText: "green light", selection: { text: "signal" }, createdBy: "Dana", channel: "Channel name" },
  { id: "c", projectId: otherProject, createdAt: "2026-11-12T12:00:00Z", video: { title: "Secret" },
    englishText: "umbrella", selection: { text: "hidden" } },
];
const quotes = [
  { itemId: "q1", researchProjectId: projectId, createdAt: "2026-11-13T12:00:00Z",
    text: "The harbor light was green", displayText: "The harbor light was green",
    speakerName: "Dana Lee", speakerTitle: "Engineer", sourceTitle: "Harbor Journal",
    citationText: "Lee, Dana. Harbor Journal.", credit: "Harbor Archive", logger: "logger-a", topics: ["Transport"] },
  { itemId: "q2", researchProjectId: projectId, createdAt: "2026-11-12T12:00:00Z",
    text: "A silent signal", displayText: "A silent signal", speakerName: "A. Chen",
    sourceTitle: "Signal Weekly", citationText: "Chen, A. Signal Weekly.", logger: "logger-b", topics: ["Science"] },
  { itemId: "q3", researchProjectId: otherProject, createdAt: "2026-11-14T12:00:00Z",
    text: "Secret text", sourceTitle: "Private source", citationText: "" },
];

describe("Research footage usage mirrors", () => {
  it.each([false, true])("counts saved clip audio as used in the Library (mixed=%s)", (mixed) => {
    const { doc, row, span, snapshot } = researchClipAudioFixture(970100);
    const picture = researchOccurrence(970200, false);
    if (mixed) doc.activeDraft.blocks.push(picture);
    const saved = JSON.parse(JSON.stringify(doc)) as typeof doc;
    expect(validateScriptDocumentV2(saved).valid).toBe(true);
    const before = structuredClone(saved);
    const usage = footageUsage(saved);
    expect(usage).toEqual([{
      researchProjectId: snapshot.researchProjectId, clipId: snapshot.clipId,
      scriptCount: mixed ? 2 : 1, stashCount: 0, stashUses: [],
      scriptUses: [
        ...(mixed ? [{ rowId: picture.id, placementId: picture.id }] : []),
        { rowId: row.id, placementId: span.id },
      ],
    }]);
    expect(indexResearchClipUsageV2(saved)).toMatchObject(usage);
    const catalog = [{ ...clips[0]!, id: snapshot.clipId, projectId: snapshot.researchProjectId },
      { ...clips[1]!, projectId: snapshot.researchProjectId }];
    const libraryUsage = usage.map((item) => ({ ...item, kind: "footage" as const, itemId: item.clipId }));
    const filters = { projectId: snapshot.researchProjectId, kind: "footage" as const };
    expect(filterResearchLibraryItems(catalog, [], libraryUsage, filters).map((result) => result.item.id))
      .toEqual(["b"]);
    expect(filterResearchLibraryItems(catalog, [], libraryUsage, { ...filters, showUsed: true })
      .map((result) => result.item.id)).toEqual(["b", snapshot.clipId]);
    expect(saved).toEqual(before);
  });

  it("ignores clip audio with no Draft start row and leaves other audio out of footage usage", () => {
    const { doc, span } = researchClipAudioFixture(970300);
    const nonClipSource = { ...span.source };
    delete nonClipSource.researchClipAudio;
    const saved = { ...doc, rowAudioSpans: [
      { ...span, startRowId: "missing" },
      { ...span, source: nonClipSource },
    ] };
    expect(footageUsage(saved)).toEqual([]);
    expect(indexResearchClipUsageV2(saved)).toEqual([]);
  });

  it("counts a reordered saved mirror once without collapsing distinct placements", () => {
    const { doc } = researchStashFixture(false);
    const note = researchMirroredNote(760200, false);
    const slot = note.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual" || !slot.payload.researchClip) {
      throw new Error("Expected a Research mirror");
    }
    const snapshot = slot.payload.researchClip;
    const reversed = <T extends object>(value: T): T =>
      Object.fromEntries(Object.entries(value).reverse()) as T;
    slot.payload.researchClip = reversed({
      ...snapshot, video: reversed(snapshot.video), loggedSelection: reversed(snapshot.loggedSelection),
    });
    expect(JSON.stringify(slot.payload.researchClip)).not.toBe(JSON.stringify(snapshot));
    doc.activeDraft.blocks = [note];
    expect(validateScriptDocumentV2(doc).valid).toBe(true);
    const expected = [{ rowId: note.id, placementId: slot.id }];
    expect(footageUsage(doc)[0]).toMatchObject({ scriptCount: 1, scriptUses: expected, stashCount: 1 });
    expect(indexResearchClipUsageV2(doc)[0]).toMatchObject({ scriptCount: 1, scriptUses: expected, stashCount: 1 });

    const other = researchMirroredNote(760300, false);
    const standalone = researchOccurrence(760400, false);
    doc.activeDraft.blocks.push(other, standalone);
    expect(validateScriptDocumentV2(doc).valid).toBe(true);
    const placements = [...expected, { rowId: other.id, placementId: other.primaryVisualSequence!.slots[0]!.id },
      { rowId: standalone.id, placementId: standalone.id }];
    expect(footageUsage(doc)[0]).toMatchObject({ scriptCount: 3, scriptUses: placements, stashCount: 1 });
    expect(indexResearchClipUsageV2(doc)[0]).toMatchObject({ scriptCount: 3, scriptUses: placements, stashCount: 1 });

    // A different source use is not an equivalent mirror.
    slot.payload.sourceUsage = { sourceInFrame: 12 };
    const distinct = [expected[0]!, { rowId: note.id, placementId: note.attachedFootage!.clip.id }, ...placements.slice(1)];
    expect(footageUsage(doc)[0]).toMatchObject({ scriptCount: 4, scriptUses: distinct });
    expect(indexResearchClipUsageV2(doc)[0]).toMatchObject({ scriptCount: 4, scriptUses: distinct });
  });

  it("retains array order and exact values in the shared JSON comparison", () => {
    expect(sameAuthoringJsonV2([{ a: 1, b: 2 }], [{ b: 2, a: 1 }])).toBe(true);
    expect(sameAuthoringJsonV2([1, 2], [2, 1])).toBe(false);
    expect(sameAuthoringJsonV2({ a: 1 }, { a: 2 })).toBe(false);
  });
});

describe("authorized Research title and full transcript filtering", () => {
  it("matches full text and title, but never incidental metadata or other projects", () => {
    for (const query of ["umbrellas", "puerto", "Harbor", "first few words"]) {
      expect(filterLoggedResearchClips(clips, [], { projectId, query }).map((c) => c.id)).toEqual(["a"]);
    }
    for (const query of ["Dana", "Channel name", "2026", "11111111", "Secret", "hidden"]) {
      expect(filterLoggedResearchClips(clips, [], { projectId, query })).toEqual([]);
    }
    expect(filterLoggedResearchClips(clips, [], { projectId: projectId.toUpperCase(), query: " HARBOR " }).map((c) => c.id))
      .toEqual(["a"]);
  });

  it("hides only script uses; Stash is not counted as used", () => {
    const usage = [{ researchProjectId: projectId.toUpperCase(), clipId: "b", scriptCount: 3, stashCount: 0 }];
    expect(filterLoggedResearchClips(clips, usage, { projectId }).map((c) => c.id)).toEqual(["a"]);
    expect(filterLoggedResearchClips(clips, usage, { projectId, showUsed: true }).map((c) => c.id))
      .toEqual(["b", "a"]);
    expect(filterLoggedResearchClips(clips, [{ ...usage[0]!, scriptCount: 0, stashCount: 2 }],
      { projectId }).map((c) => c.id)).toEqual(["b", "a"]);
  });

  it("sorts deterministically and favors seeded title/full-transcript matches without filtering", () => {
    expect(filterLoggedResearchClips(clips, [], { projectId }).map((c) => c.id)).toEqual(["b", "a"]);
    expect(filterLoggedResearchClips(clips, [], { projectId, sort: "oldest" }).map((c) => c.id)).toEqual(["a", "b"]);
    expect(filterLoggedResearchClips(clips, [], { projectId, sort: "title" }).map((c) => c.id)).toEqual(["a", "b"]);
    expect(filterLoggedResearchClips(clips, [], { projectId, seed: "harbor umbrellas" }).map((c) => c.id))
      .toEqual(["a", "b"]);
    expect(clips[0]?.englishText).toContain("umbrellas");
  });
});

describe("mixed authorized Library filtering", () => {
  it("searches all quote text and attribution while keeping quote metadata and projects private", () => {
    for (const query of ["green", "Dana Lee", "Engineer", "Harbor Journal", "Harbor Archive", "Lee, Dana"]) {
      expect(filterResearchLibraryItems([], quotes, [], { projectId, query }).map((row) => row.item.itemId))
        .toEqual(["q1"]);
    }
    for (const query of ["q1", "logger-a", "Transport", "2026", "Private source", "Secret text"]) {
      expect(filterResearchLibraryItems([], quotes, [], { projectId, query })).toEqual([]);
    }
    expect(filterResearchLibraryItems(clips, quotes, [], { projectId: projectId.toUpperCase(), kind: "quotes" })
      .map((row) => row.item.itemId)).toEqual(["q1", "q2"]);
    expect(filterResearchLibraryItems(clips, quotes, [], { projectId, kind: "footage" })
      .map((row) => row.kind)).toEqual(["footage", "footage"]);
  });

  it("applies use, logger, topic, sort and seed ranking consistently across kinds", () => {
    const usage = [{ kind: "quote" as const, researchProjectId: projectId, itemId: "q1", scriptCount: 2 }];
    expect(filterResearchLibraryItems([], quotes, usage, { projectId }).map((row) => row.item.itemId))
      .toEqual(["q2"]);
    expect(filterResearchLibraryItems([], quotes, usage, { projectId, showUsed: true }).map((row) => row.item.itemId))
      .toEqual(["q1", "q2"]);
    expect(filterResearchLibraryItems([], quotes, [], { projectId, logger: "LOGGER-A", topic: "transport" })
      .map((row) => row.item.itemId)).toEqual(["q1"]);
    expect(filterResearchLibraryItems(clips, quotes, [], { projectId, sort: "oldest" })
      .map((row) => row.item.itemId ?? row.item.id)).toEqual(["a", "b", "q2", "q1"]);
    expect(libraryFilterOptions(clips, quotes)).toEqual({
      loggers: [["dana", "Dana"], ["logger-a", "logger-a"], ["logger-b", "logger-b"]],
      topics: ["Science", "Transport"],
    });
  });

  it("counts inserted quote provenance once and retains use after card deletion", () => {
    const inserted = {
      id: "row", type: "narration", tokens: [
        { researchQuoteProvenance: { researchProjectId: projectId, researchQuoteId: "quote", useId: "use-1" } },
        { researchQuoteProvenance: { researchProjectId: projectId, researchQuoteId: "quote", useId: "use-1" } },
      ],
      overlayEvents: [{ quoteBox: { researchProjectId: projectId, researchQuoteId: "quote", researchQuoteUseId: "use-1" } }],
    };
    expect(researchQuoteUsage({ activeDraft: { blocks: [inserted] } })).toEqual([{
      kind: "quote", researchProjectId: projectId, itemId: "quote", scriptCount: 1, scriptUses: [
        { rowId: "row", useId: "use-1" },
      ],
    }]);
    const withoutCards = { activeDraft: { blocks: [{ ...inserted, overlayEvents: [] }] } };
    expect(researchQuoteUsage(withoutCards)[0]?.scriptCount).toBe(1);
    const attached = { activeDraft: { blocks: [{ ...inserted, tokens: [], overlayEvents: [
      { id: "overlay-2", quoteBox: { researchProjectId: projectId, researchQuoteId: "quote", researchQuoteUseId: "use-2" } },
    ] }] } };
    expect(researchQuoteUsage(attached)[0]?.scriptCount).toBe(1);
  });
});

describe("kept still Library groundwork", () => {
  const stills = [
    { itemId: "a", researchProjectId: projectId, title: "Harbor still", credit: "Archive collection",
      sourceTitle: "Coastal photographs", logger: "logger-a", topics: ["Transport"],
      createdAt: "2026-11-15T12:00:00Z", originalUrl: "https://not-searchable.example" },
    { itemId: "other", researchProjectId: otherProject, title: "Harbor still", credit: "Archive collection" },
  ];
  it("searches only intended still text, with mixed filters and kind-specific usage", () => {
    const filter = { projectId, kind: "stills" as const };
    for (const query of ["harbor", "archive", "coastal"]) {
      expect(filterResearchLibraryItems(clips, quotes, [], { ...filter, query }, stills)
        .map((row) => row.item.itemId)).toEqual(["a"]);
    }
    for (const query of ["not-searchable", "logger-a", "Transport"]) {
      expect(filterResearchLibraryItems(clips, quotes, [], { ...filter, query }, stills)).toEqual([]);
    }
    const uses = [{ kind: "still" as const, researchProjectId: projectId, itemId: "a", scriptCount: 2 }];
    expect(filterResearchLibraryItems(clips, quotes, uses, filter, stills)).toEqual([]);
    expect(filterResearchLibraryItems(clips, quotes, uses, { ...filter, showUsed: true }, stills)).toHaveLength(1);
    expect(filterResearchLibraryItems(clips, quotes, uses, { projectId, kind: "footage" }, stills)
      .map((row) => row.item.id)).toEqual(["b", "a"]);
    expect(filterResearchLibraryItems(clips, quotes, [], { projectId, logger: "LOGGER-A", topic: "transport" }, stills)
      .map((row) => row.kind)).toEqual(["still", "quote"]);
    expect(filterResearchLibraryItems(clips, quotes, [], { projectId, seed: "harbor still" }, stills)[0]?.kind).toBe("still");
    expect(libraryFilterOptions([], [], stills)).toEqual({ loggers: [["logger-a", "logger-a"]], topics: ["Transport"] });
  });

  it("counts individual Draft payloads, deduplicating mirrors but ignoring quote pictures and Stash", () => {
    const snapshot = { researchProjectId: projectId, itemId: "a" };
    const visual = (payloadId: string) => ({ kind: "visual", payloadId, researchStill: snapshot });
    const a = visual("payload-a");
    const b = visual("payload-b");
    const row = { id: "row", type: "narration", primaryVisualSequence: { slots: [
      { kind: "content", id: "slot-a", payload: a }, { kind: "content", id: "slot-b", payload: b },
    ] }, unattachedVisuals: [{ slotId: "waiting", payload: visual("payload-c") }],
      overlayEvents: [{ id: "mirror", payload: a }, { id: "quote-picture", quoteBox: { picture: snapshot } }] };
    const model = { activeDraft: { blocks: [row] }, stash: [{ rows: [{ ...row, id: "parked" }] }] };
    expect(researchStillUsage(model)).toEqual([{ kind: "still", researchProjectId: projectId, itemId: "a",
      scriptCount: 3, scriptUses: [{ rowId: "row", placementId: "slot-a" }, { rowId: "row", placementId: "slot-b" },
        { rowId: "row", placementId: "waiting" }] }]);
    expect(researchStillUsage({ ...model, activeDraft: { blocks: [] } })).toEqual([]);
  });
});

describe("verified Audio Library", () => {
  const pin = { researchProjectId: projectId, itemId: "music", itemVersion: 3,
    sourceId: "source", sourceVersion: 2, startMs: 100, endMs: 300, playbackHash: "sha256:verified" };
  const music = { ...pin, status: "candidate", role: "music", title: "Harbor music" };
  const speech = { ...pin, itemId: "speech", role: "speech", status: "candidate", title: "Interview",
    speechExcerpt: "A hidden clue in the spoken words" };
  const audio = [music, speech, { ...music, itemId: "other", researchProjectId: otherProject }];
  it("searches title, role, and saved Speech excerpt without changing neighboring kinds", () => {
    const find = (query: string, kind: "audio" | "footage" | "all" = "audio") => filterResearchLibraryItems(clips, quotes, [],
      { projectId, query, kind }, [], audio);
    expect(find("spoken words").map((row) => row.item.itemId)).toEqual(["speech"]);
    expect(find("music").map((row) => row.item.itemId)).toEqual(["music"]);
    expect(find("sha256")).toEqual([]);
    expect(find("harbor", "footage").map((row) => row.item.id)).toEqual(["a"]);
    expect(find("harbor", "all").map((row) => row.kind)).toContain("audio");
  });
  it("counts only the exact verified Music identity, not a revised or unverified selection", () => {
    const span = { id: "one", startRowId: "row", role: "music", source: { researchSelection: pin } };
    const model = { rowAudioSpans: [span, { ...span, id: "two" },
      { ...span, id: "old", source: { researchSelection: { ...pin, itemVersion: 2 } } }] };
    const uses = researchAudioUsage(model, audio);
    expect(uses).toEqual([{ kind: "audio", researchProjectId: projectId, itemId: "music", scriptCount: 2,
      scriptUses: [{ rowId: "row", useId: "one" }, { rowId: "row", useId: "two" }] }]);
    expect(researchAudioUsage(model, [{ ...music, status: "relink_required" }])).toEqual([]);
    expect(filterResearchLibraryItems([], [], uses, { projectId, kind: "audio" }, [], audio)
      .map((row) => row.item.itemId)).toEqual(["speech"]);
  });

  it.each([
    { label: "Speech", itemId: "speech", itemRole: "speech", spanRole: "dialogue", status: "candidate" },
    { label: "Effects", itemId: "effects", itemRole: "sound_effect", spanRole: "effects", status: "candidate" },
    { label: "Ambience", itemId: "ambience", itemRole: "ambience", spanRole: "ambience", status: "candidate" },
    { label: "unassigned audio", itemId: "unassigned", itemRole: undefined, spanRole: "effects", status: "unassigned" },
  ])("counts placed $label by its exact saved pin and hides it as used", ({ itemId, itemRole, spanRole, status }) => {
    const selection = { ...pin, itemId };
    const item = { ...selection, status, ...(itemRole ? { role: itemRole } : {}), title: itemId };
    const span = { id: `use-${itemId}`, startRowId: "placed-row", role: spanRole,
      source: { researchSelection: selection } };
    const model = { rowAudioSpans: [span] };
    const saved = JSON.parse(JSON.stringify(model)) as typeof model;
    const uses = researchAudioUsage(saved, [item]);

    expect(uses).toEqual([{ kind: "audio", researchProjectId: projectId, itemId, scriptCount: 1,
      scriptUses: [{ rowId: "placed-row", useId: `use-${itemId}` }] }]);
    expect(filterResearchLibraryItems([], [], uses, { projectId, kind: "audio" }, [], [item])).toEqual([]);
    expect(filterResearchLibraryItems([], [], uses, { projectId, kind: "audio", showUsed: true }, [], [item])
      .map((row) => row.item.itemId)).toEqual([itemId]);

    const mismatchedRole = { ...span, role: spanRole === "dialogue" ? "effects" : "dialogue" };
    if (status !== "unassigned") {
      expect(researchAudioUsage({ rowAudioSpans: [mismatchedRole] }, [item])).toEqual([]);
    }
    for (const changed of [
      { researchProjectId: otherProject },
      { sourceId: "different-source" },
      { itemId: "different-item" },
      { itemVersion: pin.itemVersion + 1 },
      { sourceVersion: pin.sourceVersion + 1 },
      { startMs: pin.startMs + 1 },
      { endMs: pin.endMs + 1 },
      { playbackHash: "sha256:different" },
    ]) {
      expect(researchAudioUsage({ rowAudioSpans: [{ ...span, source: { researchSelection: { ...selection, ...changed } } }] },
        [item])).toEqual([]);
    }
    expect(researchAudioUsage({ rowAudioSpans: [span] }, [{ ...item, status: "relink_required" }])).toEqual([]);
    expect(researchAudioUsage({ rowAudioSpans: [span] }, [{ ...item, status: "unavailable" }])).toEqual([]);
  });
  it("counts an unassigned item shaped exactly like the real Library list and detail responses", async () => {
    const [sourceId, itemId] = ["33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"];
    const wav = Buffer.alloc(44 + 8000 * 2);
    wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
    const hash = createHash("sha256").update(wav).digest("hex");
    const content = { title: "Named excerpt", startMs: 100, endMs: 400 };
    const entry = { id: itemId, projectId, sourceId, version: 3, kind: "audio", content };
    const source = { id: sourceId, projectId, version: 2, kind: "audio", bibliography: {}, details: {} };
    const manifest = { durationMs: 1000, playbackDurationMs: 1000, mimeType: "audio/wav",
      playbackSha256: hash, origin: { kind: "url" }, peaks: Array(256).fill(0.2) };
    const request: typeof fetch = (input) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      if (path.endsWith("/items")) return Promise.resolve(Response.json([entry]));
      if (path.includes("/items/")) return Promise.resolve(Response.json(entry));
      if (path.includes("/sources/")) return Promise.resolve(Response.json(source));
      if (path.endsWith("/playback")) {
        return Promise.resolve(new Response(wav, { headers: { "Content-Type": "audio/wav" } }));
      }
      return Promise.resolve(Response.json(manifest));
    };
    type Wire = { status: string; selection: { researchProjectId: string; itemId: string; playbackHash?: string } };
    const wire = (value: unknown) => JSON.parse(JSON.stringify(value)) as Wire;
    const catalog = createResearchClient({ bearer: "test", request });
    // Real responses, as the browser receives them over JSON.
    const detail = wire(await catalog.audioSelection(projectId, itemId));
    const listed = wire((await catalog.audioSelections(projectId, 0)).audio[0]);
    // Placement saves the validated, playback-verified pin.
    const placed = wire(await catalog.audioSelection(projectId, itemId, 3, { verifyUnassignedPlayback: true }));
    expect(placed.selection.playbackHash).toBe("sha256:" + hash);
    for (const response of [detail, listed]) {
      expect(response.status).toBe("unassigned");
      expect(response.selection.playbackHash).toBe(placed.selection.playbackHash);
      const library = { ...response.selection, status: response.status };
      const model = { rowAudioSpans: [{ id: "use", startRowId: "row", role: "effects",
        source: { researchSelection: placed.selection } }] };
      expect(researchAudioUsage(model, [library])).toEqual([{ kind: "audio", researchProjectId: projectId, itemId,
        scriptCount: 1, scriptUses: [{ rowId: "row", useId: "use" }] }]);
    }
  });
});
