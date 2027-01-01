import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";
import { z32Rows, z32Kind, z32CardData, sameOriginImageURL } from "../../packages/project-service-host/browser/next/z32-card-model.js";

const visual = (id, pictureKind, source, extra = {}) =>
  ({ kind: "visual", payloadId: id, pictureKind, source, sourceUsage: null, audioPolicy: "mute", ...extra });
const still = id => visual(id, "image", { kind: "media_reference", mediaReferenceId: "same-source" },
  { researchStill: { title: "Saved title", credit: "Saved credit" } });
const pending = (id, wantedPictureKind) =>
  visual(id, "unresolved_visual", { kind: "unresolved_visual", wantedPictureKind, description: "Saved search" });
const slot = (id, payload) => ({ kind: "content", id, payload, version: 1 });
const doc = (...blocks) => ({ activeDraft: { blocks, supportingItems: [] } });
const row = (id, slots, waiting = [], overlayEvents = []) => ({
  type: "narration", id, text: "", state: "active", primaryVisualSequence: { slots },
  unattachedVisuals: waiting, overlayEvents,
});

test("classifies all five saved kinds without guessing source or treating a wanted type as picked", () => {
  assert.deepEqual(z32CardData(still("a")), {
    kind: "still", pending: false, selected: true, detail: "Saved title",
    payloadId: "a", credit: "Saved credit", stillCredit: { show: false }, url: null,
  });
  assert.deepEqual(z32CardData({ ...still("a"), showResearchStillCredit: true }).stillCredit, { show: true });
  assert.equal(z32CardData(visual("plain", "image", { kind: "media_reference", mediaReferenceId: "m" })).stillCredit, undefined);
  assert.equal(z32CardData({ ...still("a"), displayName: "  My title  " }).detail, "  My title  ");
  const capture = visual("b", "capture", { kind: "capture_revision", captureId: "cap", revisionId: "rev" });
  assert.equal(z32CardData(capture).kind, "web-capture");
  assert.equal(z32CardData(capture).selected, true);
  assert.equal(z32CardData(capture).detail, null);
  const literal = " <b>literal & exact</b> ";
  const placeholder = visual("c", "intentional_placeholder", { kind: "intentional_placeholder", text: literal });
  assert.equal(z32CardData(placeholder).detail, literal);
  assert.equal(z32Kind(placeholder), "placeholder");
  assert.equal(z32CardData(visual("d", "unresolved_visual", { kind: "unresolved_visual", description: literal })).detail, literal);
  assert.equal(z32Kind(visual("d", "unresolved_visual", { kind: "unresolved_visual", description: "Still Image" })), "need-to-find");
  assert.equal(z32CardData({ kind: "undefined", payloadId: "e", description: literal }).detail, literal);
  assert.equal(z32Kind({ kind: "undefined", payloadId: "e", description: "" }), "undefined");
  for (const [type, expected] of [["image", "still"], ["capture", "web-capture"]]) {
    const model = z32CardData(pending("f", type));
    assert.equal(model.kind, expected);
    assert.equal(model.pending, true);
    assert.equal(model.selected, false);
    assert.equal(model.detail, "Saved search");
  }
  assert.equal(z32CardData(visual("g", "image", { kind: "media_reference" })).selected, false);
  assert.equal(z32CardData(visual("h", "image", null)).selected, false);
  assert.equal(z32CardData(visual("i", "capture", { kind: "capture_revision", captureId: "x" })).selected, false);
  assert.equal(z32CardData(visual("j", "image", { kind: "url", url: "" })).url, null);
});

test("excludes sibling content, returns, overlays and supporting/stashed pictures; preserves repeated source and waiting in blank rows", () => {
  const one = still("p1"), two = still("p2");
  const saved = doc(row("r", [
    slot("s1", one), slot("oc", { kind: "on_camera" }),
    { kind: "return", id: "ret", parentSlotId: "s1" },
    slot("footage", pending("f", "clip")), slot("graphic", pending("g", "graphic")),
    slot("quote", { ...still("q"), researchQuotePicture: {} }),
    slot("s2", two), slot("future", visual("unknown", "future", {})),
  ], [{ slotId: "waiting", payload: pending("p3", "image") }], [{ id: "overlay", payload: still("o") }]),
  row("blank", [slot("only", still("b"))]), { type: "section", id: "section" });
  saved.activeDraft.supportingItems = [{ payload: still("support") }];
  saved.stash = [{ payload: still("stash") }];
  const before = JSON.stringify(saved);
  const result = z32Rows(saved);
  assert.deepEqual(result.map(r => r.id), ["r", "blank"]);
  assert.deepEqual(result[0].cards.map(c => [c.occurrenceId, c.payloadId, c.ordinal, c.placement]),
    [["s1", "p1", 0, "content"], ["s2", "p2", 6, "content"], ["waiting", "p3", 8, "waiting"]]);
  assert.equal(result[0].cards[0].detail, result[0].cards[1].detail);
  assert.equal(result[0].cards[2].displayOrdinal, null);
  assert.equal(result[1].cards[0].occurrenceId, "only");
  assert.equal(JSON.stringify(saved), before);
  for (const type of ["clip", "graphic", "wall_of_text", "future"]) {
    assert.equal(z32Kind(visual("x", type, {})), null);
  }
});

test("standalone base and additions use payload identity and actual saved hold, not invented default", () => {
  const result = z32Rows(doc({ type: "visual_only", id: "r", payload: still("p1"),
    visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 1250 },
    additionalVisuals: [
      { payload: visual("p2", "clip", { kind: "media_reference" }) },
      { payload: still("p3"), visualOnlyTiming: { kind: "visual_only", placementDuration: { numerator: 5, denominator: 2 } } },
      { payload: still("p4"), visualOnlyTiming: { kind: "visual_only", matchAudioDuration: { cueId: "c" }, durationOverrideMs: 3000 } },
      { payload: still("p5"), visualOnlyTiming: { kind: "visual_only" } },
      { payload: still("p6"), visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 0, durationFrames: 5 } } },
    ] }));
  assert.deepEqual(result[0].cards.map(c => [c.occurrenceId, c.ordinal, c.holdSeconds, c.placement]),
    [["p1", 0, "1.25", "standalone"], ["p3", 2, "2.5", "standalone"], ["p4", 3, null, "standalone"], ["p5", 4, null, "standalone"], ["p6", 5, null, "standalone"]]);
  assert.deepEqual(result[0].cards.map(c => c.canEditHold), [true, true, false, true, false]);
});

test("a saved Wall of Text card retains its exact copy and hold", () => {
  for (const text of ["", "First paragraph.\n\nSecond paragraph. "]) {
    const [row] = z32Rows(doc({ type: "visual_only", id: "wall",
      payload: visual("copy", "wall_of_text", { kind: "wall_of_text", text }),
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 } }));
    assert.deepEqual(row.cards.map(({ kind, copy, holdSeconds }) => [kind, copy, holdSeconds]),
      [["wall-of-text", text, "4"]]);
  }
});

test("rejects duplicate identities including sibling return collisions and missing owned payload IDs", () => {
  assert.throws(() => z32Rows(doc(row("r", [slot("s", still("a")), slot("s", still("b"))]))), /duplicate/);
  assert.throws(() => z32Rows(doc(row("r", [{ kind: "return", id: "s" }], [{ slotId: "s", payload: still("a") }]))), /duplicate/);
  assert.throws(() => z32Rows(doc(row("r", []), row("r", []))), /duplicate/);
  assert.throws(() => z32Rows(doc(row("r", [slot("s", still(""))]))), /payload identity/);
  assert.throws(() => z32Rows(doc(row("r", [slot("", still("a"))]))), /occurrence identity/);
});

test("saved fixture retains narrated still slots, not overlay stills", () => {
  const { document } = JSON.parse(readFileSync(new URL(
    "../../tests/data/authoring_v2/issue_173/compiler/narrated-image-still-holds.input.golden.json", import.meta.url), "utf8"));
  const row = document.activeDraft.blocks.find(b => b.type === "narration");
  const actual = z32Rows(document).find(r => r.id === row.id);
  assert.ok(actual.cards.length > 0);
  assert.deepEqual(actual.cards.map(c => c.occurrenceId),
    row.primaryVisualSequence.slots.filter(s => s.kind === "content" && s.payload.pictureKind === "image").map(s => s.id));
  assert.ok(!actual.cards.some(c => row.overlayEvents.some(o => o.id === c.occurrenceId)));
});

test("same-origin HTTP(S) only; no credentials, external, file, data or executable scheme", () => {
  const base = "http://localhost:4312/next/";
  assert.equal(sameOriginImageURL("/asset/1", base), "http://localhost:4312/asset/1");
  for (const bad of ["https://elsewhere.invalid/x", "//evil.invalid/x", "javascript:alert(1)",
    "data:image/png;base64,AAAA", "file:///tmp/x", "http://x:y@localhost:4312/x",
    "http://localhost:4313/x", "blob:http://localhost:4312/x", "", null]) {
    assert.equal(sameOriginImageURL(bad, base), null, String(bad));
  }
});

test("r36's label inputs: row name from its words, spoken words, swappable slots and timed ordinals", () => {
  const words = text => ({ text });
  const placeholder = visual("ph", "intentional_placeholder", { kind: "intentional_placeholder", text: "Map" });
  const saved = doc(
    { ...row("a", [slot("s1", still("p1")), slot("u", { kind: "undefined", payloadId: "pu", description: "Idea" }),
      slot("oc", { kind: "on_camera" }), slot("s2", still("p2")), slot("ph", placeholder)]),
      ...words("When the harbor lights came on, the painted doors had swollen shut.") },
    { ...row("b", [slot("only", still("p3"))]), ...words("[pause] ") },
    { ...row("c", [slot("cut-parent", still("p4")),
      { ...slot("cut", still("p5")), relation: { kind: "cutaway" } }, slot("free", still("p6"))]), ...words("Three words here") },
    { type: "visual_only", id: "v", payload: still("p7"), additionalVisuals: [{ payload: still("p8") }] },
  );
  const [a, b, c, v] = z32Rows(saved);
  // Undefined visuals are not timed, so r36 does not number them.
  assert.deepEqual(a.cards.map(x => [x.occurrenceId, x.displayOrdinal]), [["s1", 1], ["u", null], ["s2", 2], ["ph", 3]]);
  assert.ok(a.cards.every(x => x.rowWords && x.rowName === "When the harbor lights came…"));
  // canSwap: any two level-0 visuals that are neither On Camera nor a placeholder (r36 also lets Undefined swap).
  assert.deepEqual(a.cards.map(x => x.swappable), [true, true, true, false]);
  // A row whose only words are a bracketed direction has no spoken words; r36 names it by its first titled visual.
  assert.equal(b.cards[0].rowWords, false);
  assert.equal(b.cards[0].rowName, "Saved title");
  assert.equal(b.cards[0].swappable, false);
  // A cutaway and the visual it cuts away from never swap.
  assert.deepEqual(c.cards.map(x => [x.occurrenceId, x.swappable]), [["cut-parent", false], ["cut", false], ["free", false]]);
  assert.deepEqual(v.cards.map(x => [x.rowWords, x.swappable]), [[false, true], [false, true]]);
});

// Approved on #138, 2026-12-22. A captured page picture is saved only as ids, so it still has no name.
test("a web capture saved by its address is named by it", () => {
  const named = url => z32CardData(visual("w", "capture", { kind: "url", url })).detail;
  assert.equal(named("https://www.example.org/status/today/"), "example.org/status/today");
  assert.equal(named("https://example.org/watch?v=abc#top"), "example.org/watch?v=abc");
  assert.equal(named("https://example.org/"), "example.org");
  assert.equal(named("not an address"), null);
  assert.equal(z32CardData(visual("w", "capture", { kind: "url", url: "https://example.org" }, { displayName: "My page" })).detail, "My page");
  assert.equal(z32CardData(visual("w", "image", { kind: "url", url: "https://example.org/a.png" })).detail, null);
});

test("S15 only addresses placed pending captures and exact saved Page identities", async () => {
  const { pagePayload, capturePlacement } = await import("../../packages/project-service-host/browser/next/z32-page-capture.js");
  const candidate = pending("p", "capture");
  const legacy = visual("legacy", "capture", { kind: "url", url: "https://example.org/story" });
  const model = doc(row("r", [slot("s", candidate), slot("legacy-slot", legacy)], [{ slotId: "wait", payload: candidate }]));
  assert.equal(pagePayload(model, { rowId: "r", occurrenceId: "s", payloadId: "p", placement: "content" }), candidate);
  assert.equal(pagePayload(model, { rowId: "r", occurrenceId: "wait", payloadId: "p", placement: "waiting" }), null);
  assert.equal(pagePayload(model, { rowId: "r", occurrenceId: "legacy-slot", payloadId: "legacy", placement: "content" }), null);
  const preview = { jobId: "job", captureId: "capture", revisionId: "r2", state: "committed_review_required",
    identity: { captureId: "capture", revisionId: "r2", rasterDigest: "sha256:exact", status: "review_required" },
    expectedPreviousSelectionId: "r1-selection" };
  assert.equal(capturePlacement(preview, false), null);
  assert.equal(capturePlacement({ ...preview, state: "queued" }, true), null);
  assert.equal(capturePlacement({ ...preview, revisionId: "other" }, true), null);
  assert.deepEqual(capturePlacement(preview, true), {
    kind: "insert_local", jobId: "job", revisionId: "r2", rasterDigest: "sha256:exact",
    acknowledgeWarnings: true, expectedPreviousSelectionId: "r1-selection",
    framing: { startPercent: 0, endPercent: 100, target: { kind: "auto" } },
  });
});
