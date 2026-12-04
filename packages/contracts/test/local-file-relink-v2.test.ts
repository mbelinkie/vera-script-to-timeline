import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  LOCAL_FILE_MISMATCH_MESSAGE, placeLocalImportV2, relinkLocalFileV2, type LocalFileRelinkV2,
} from "../src/authoring-v2-local-relink.js";
import { applyRowEditV2 } from "../src/authoring-v2-rows.js";
import { validateScriptDocumentV2 } from "../src/authoring-v2-validation.js";
import type { NarrationBlockV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "../src/generated/contracts-v2.js";
import { boundPrimaryFixture, researchMirroredNote, researchStashFixture } from "./issue-367-fixture.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const id = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const golden = (name: string) => (JSON.parse(readFileSync(
  `${root}tests/data/authoring_v2/issue_173/compiler/${name}.input.golden.json`, "utf8",
)) as { document: ScriptDocumentV2 }).document;

// Synthetic fingerprint of an imported clip: no real media, no path.
const contentHash = `sha256:${"4".repeat(64)}`;
const sizeBytes = 48_213;
const trim = { startFrame: 288, durationFrames: 192 }; // 0:12–0:20 at 24 fps

/** A script row whose primary picture is a local-import clip with a saved trim. */
function scriptClip() {
  const document = golden("flat");
  const row = document.activeDraft.blocks[0] as NarrationBlockV2;
  const slot = row.primaryVisualSequence!.slots[0]!;
  if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a visual slot");
  slot.payload.sourceUsage = { sourceInFrame: trim.startFrame };
  slot.payload.selectedSourceRange = trim;
  const mediaReferenceId = (slot.payload.source as { mediaReferenceId: string }).mediaReferenceId;
  return { document, row, payload: slot.payload, mediaReferenceId };
}

/** A wordless local clip saved in Stash. */
function stashedClip() {
  const document = golden("visual-only-image-still-25fps-default");
  const row = document.activeDraft.blocks[0] as VisualOnlyBlockV2;
  row.payload.pictureKind = "clip";
  row.visualOnlyTiming = { kind: "visual_only", selectedSourceRange: trim };
  const stashed = applyRowEditV2(document, document.rowEditRevision ?? 0,
    { kind: "stash_rows", rowIds: [row.id], bundleId: id(94501) });
  if (!stashed.ok) throw new Error(JSON.stringify(stashed.diagnostics));
  const saved = stashed.document.stash![0]!.rows[0] as VisualOnlyBlockV2;
  const mediaReferenceId = (saved.payload.source as { mediaReferenceId: string }).mediaReferenceId;
  return { document: stashed.document, row: saved, mediaReferenceId };
}

function request(rowId: string, rowVersion: number, payloadId: string, mediaReferenceId: string,
  candidate = { contentHash, sizeBytes }): LocalFileRelinkV2 {
  return { target: { rowId, rowVersion, payloadId }, fingerprint: { mediaReferenceId, contentHash, sizeBytes }, candidate };
}

describe("#945 relink a moved local file by content hash", () => {
  it("binds a #381 import when it is placed, and only then is the clip relinkable", () => {
    const importedId = id(94599); // the receipt's media-reference ID
    for (const where of ["script", "stash"] as const) {
      let document: ScriptDocumentV2;
      let rowId: string; let rowVersion: number; let payloadId: string;
      if (where === "script") {
        const s = scriptClip();
        s.payload.pictureKind = "unresolved_visual";
        s.payload.source = { kind: "unresolved_visual", description: "Waiting for the imported file" };
        ({ document, row: { id: rowId, version: rowVersion }, payload: { payloadId } } = s);
      } else {
        const s = stashedClip();
        s.row.payload.pictureKind = "intentional_placeholder";
        s.row.payload.source = { kind: "intentional_placeholder", text: "Waiting for the imported file" };
        ({ document, row: { id: rowId, version: rowVersion } } = s);
        payloadId = s.row.payload.payloadId;
      }
      // Before the import is placed there is no local media to relink.
      expect(relinkLocalFileV2(document, request(rowId, rowVersion, payloadId, importedId)))
        .toMatchObject({ ok: false, code: "not_a_local_file" });
      const before = structuredClone(document);
      const placed = placeLocalImportV2(document, {
        target: { rowId, rowVersion, payloadId }, receipt: { mediaReferenceId: importedId, kind: "clip" },
      });
      expect(placed.ok, JSON.stringify(placed)).toBe(true);
      if (!placed.ok) return;
      expect(document).toEqual(before);
      expect(placed.location).toBe(where);
      expect(validateScriptDocumentV2(placed.document).valid, where).toBe(true);
      // The saved clip now relinks by the receipt's own media-reference ID.
      const result = relinkLocalFileV2(placed.document, request(rowId, rowVersion + 1, payloadId, importedId));
      expect(result.ok, JSON.stringify(result)).toBe(true);
      // Stale rows and non-local visuals are refused.
      expect(placeLocalImportV2(document, { target: { rowId, rowVersion: rowVersion + 1, payloadId },
        receipt: { mediaReferenceId: importedId, kind: "clip" } })).toMatchObject({ ok: false, code: "stale_row" });
      expect(placeLocalImportV2(document, { target: { rowId, rowVersion, payloadId: id(1) },
        receipt: { mediaReferenceId: importedId, kind: "clip" } })).toMatchObject({ ok: false, code: "clip_not_found" });
    }
  });

  it("restores a script clip with the same identity and trim as one row revision", () => {
    const { document, row, payload, mediaReferenceId } = scriptClip();
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const before = structuredClone(document);
    const result = relinkLocalFileV2(document, request(row.id, row.version, payload.payloadId, mediaReferenceId));
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.location).toBe("script");
    expect(document).toEqual(before); // pure
    const after = result.document.activeDraft.blocks[0] as NarrationBlockV2;
    const slot = after.primaryVisualSequence!.slots[0]!;
    expect(slot.kind === "content" && slot.payload).toEqual(payload);
    expect(slot.kind === "content" && slot.payload).toMatchObject({
      payloadId: payload.payloadId, pictureKind: "clip",
      source: { kind: "media_reference", mediaReferenceId },
      sourceUsage: { sourceInFrame: 288 }, selectedSourceRange: trim,
    });
    // Exactly one change: the owning row's revision (the single Undo entry).
    expect(after.version).toBe(row.version + 1);
    expect({ ...after, version: row.version }).toEqual(before.activeDraft.blocks[0]);
    expect({ ...result.document, activeDraft: before.activeDraft }).toEqual(before);
    expect(validateScriptDocumentV2(result.document).valid).toBe(true);
  });

  it("restores a Stash clip with the same identity and trim", () => {
    const { document, row, mediaReferenceId } = stashedClip();
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const result = relinkLocalFileV2(document, request(row.id, row.version, row.payload.payloadId, mediaReferenceId));
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.location).toBe("stash");
    const saved = result.document.stash![0]!.rows[0] as VisualOnlyBlockV2;
    expect(saved.id).toBe(row.id);
    expect(saved.payload).toEqual(row.payload);
    expect(saved.visualOnlyTiming.selectedSourceRange).toEqual(trim);
    expect(saved.version).toBe(row.version + 1);
    expect(result.document.activeDraft).toEqual(document.activeDraft);
    expect(validateScriptDocumentV2(result.document).valid).toBe(true);
  });

  it("refuses a same-name file with different content and changes nothing", () => {
    for (const { document, rowId, rowVersion, payloadId, mediaReferenceId } of [
      (() => { const s = scriptClip(); return { ...s, rowId: s.row.id, rowVersion: s.row.version, payloadId: s.payload.payloadId }; })(),
      (() => { const s = stashedClip(); return { ...s, rowId: s.row.id, rowVersion: s.row.version, payloadId: s.row.payload.payloadId }; })(),
    ]) {
      const before = structuredClone(document);
      for (const candidate of [
        { contentHash: `sha256:${"5".repeat(64)}`, sizeBytes }, // same size, different bytes
        { contentHash, sizeBytes: sizeBytes + 1 }, // size disagrees with the receipt
        { contentHash: contentHash.toUpperCase(), sizeBytes }, // malformed digest is never a match
      ]) {
        const result = relinkLocalFileV2(document, request(rowId, rowVersion, payloadId, mediaReferenceId, candidate));
        expect(result).toEqual({ ok: false, code: "content_mismatch", message: LOCAL_FILE_MISMATCH_MESSAGE });
      }
      expect(document).toEqual(before);
    }
  });

  it("only relinks the clip that uses this imported file", () => {
    const { document, row, payload, mediaReferenceId } = scriptClip();
    expect(relinkLocalFileV2(document, request(row.id, row.version, payload.payloadId, id(9999))))
      .toMatchObject({ ok: false, code: "not_a_local_file" });
    expect(relinkLocalFileV2(document, request(row.id, row.version, id(9998), mediaReferenceId)))
      .toMatchObject({ ok: false, code: "clip_not_found" });
    expect(relinkLocalFileV2(document, request(id(9997), 1, payload.payloadId, mediaReferenceId)))
      .toMatchObject({ ok: false, code: "clip_not_found" });
    expect(relinkLocalFileV2(document, request(row.id, row.version + 1, payload.payloadId, mediaReferenceId)))
      .toMatchObject({ ok: false, code: "stale_row" });
  });

  it("leaves Research clips to Research (#84)", () => {
    const { doc, note, clip } = researchStashFixture();
    if (clip.payload.source.kind !== "media_reference") throw new Error("Expected a bound Research clip");
    const before = structuredClone(doc);
    expect(relinkLocalFileV2(doc, request(note.id, note.version, clip.payload.payloadId,
      clip.payload.source.mediaReferenceId))).toMatchObject({ ok: false, code: "not_a_local_file" });
    expect(doc).toEqual(before);
  });

  it("places and relinks an import on a clip attached to an active note, regenerating its mirror", () => {
    const importedId = id(94610);
    const { doc } = researchStashFixture();
    const note = researchMirroredNote(94620);
    const clip = note.attachedFootage!.clip;
    // A plain attached local clip bound to an earlier import: not Research.
    delete clip.researchClip; delete clip.frameBinding;
    const oldSource = { kind: "media_reference" as const, mediaReferenceId: id(94611) };
    clip.payload.pictureKind = "clip";
    clip.payload.source = oldSource;
    const slot = note.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a mirror");
    delete slot.payload.researchClip; delete slot.payload.frameBinding;
    slot.payload.pictureKind = "clip";
    slot.payload.source = structuredClone(oldSource);
    doc.stash = []; doc.stashOutline = [];
    doc.activeDraft.blocks = [note];
    const first = validateScriptDocumentV2(doc);
    expect(first.valid, JSON.stringify(first.diagnostics.slice(0, 3))).toBe(true);

    const target = { rowId: note.id, rowVersion: note.version, payloadId: clip.payload.payloadId };
    const placed = placeLocalImportV2(doc, { target, receipt: { mediaReferenceId: importedId, kind: "clip" } });
    expect(placed.ok, JSON.stringify(placed)).toBe(true);
    if (!placed.ok) return;
    const after = placed.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(after.attachedFootage!.clip.payload.source).toEqual({ kind: "media_reference", mediaReferenceId: importedId });
    const mirror = after.primaryVisualSequence!.slots[0]!;
    expect(mirror.kind === "content" && mirror.payload).toMatchObject({
      pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: importedId },
    });
    expect(validateScriptDocumentV2(placed.document)).toMatchObject({ valid: true });
    // Default framing: the mirror must carry no own `framingPolicy` key, even set to undefined.
    expect(Object.hasOwn(mirror.kind === "content" ? mirror.payload : {}, "framingPolicy")).toBe(
      Object.hasOwn(after.attachedFootage!.clip.payload, "framingPolicy"));
    expect(Object.values(mirror.kind === "content" ? mirror.payload : {}).includes(undefined)).toBe(false);
    // The mirror is no relink target of its own; the owning clip is.
    const relinked = relinkLocalFileV2(placed.document, request(note.id, note.version + 1, clip.payload.payloadId, importedId));
    expect(relinked.ok, JSON.stringify(relinked)).toBe(true);
    if (relinked.ok) expect(validateScriptDocumentV2(relinked.document).valid).toBe(true);
    // A still cannot occupy a note attachment.
    expect(placeLocalImportV2(doc, { target, receipt: { mediaReferenceId: importedId, kind: "image" } }))
      .toMatchObject({ ok: false, code: "not_a_local_file" });
  });

  it("finds a bound clip that waits for Attach to words", () => {
    const { doc, row } = boundPrimaryFixture();
    const waiting = row.unattachedVisuals![0]!;
    const importedId = id(94630);
    waiting.payload = { ...waiting.payload, pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId: importedId } };
    delete waiting.payload.researchClip; delete waiting.payload.frameBinding;
    const found = relinkLocalFileV2(doc, request(row.id, row.version, waiting.payload.payloadId, importedId));
    expect(found.ok, JSON.stringify(found)).toBe(true);
    const unbound = placeLocalImportV2(doc, { target: { rowId: row.id, rowVersion: row.version, payloadId: waiting.payload.payloadId },
      receipt: { mediaReferenceId: id(94631), kind: "clip" } });
    expect(unbound.ok, JSON.stringify(unbound)).toBe(true);
  });
});
