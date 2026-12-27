// #85: files added from this Mac. Words, filtering and the placed row; no DOM and no requests.
import { rowGaps, rowLabel } from "../row-model.js";
import { z20Blocks } from "./z20-model.js";
import { gapKey } from "./z57-placement-model.js";

const KIND = { video: "Video", picture: "Picture", sound: "Sound" };
const count = value => Number.isSafeInteger(value) && value > 0;

export function localVideoId({ payload, researchClip, frameBinding }) {
  return !researchClip && !frameBinding && payload?.pictureKind === "clip" &&
    payload.source?.kind === "media_reference" ? payload.source.mediaReferenceId : null;
}

/** Add file places a whole video. A file's duration cannot time an arbitrary subrange. */
export function localVideoSeconds(file, range) {
  return file?.kind === "video" && count(file.durationMs) && count(file.frameCount) &&
    range?.startFrame === 0 && range.durationFrames === file.frameCount ? file.durationMs / 1000 : null;
}

export function clock(milliseconds) {
  const total = Math.max(0, Math.round(milliseconds / 1000));
  const parts = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  if (!parts[0]) parts.shift();
  return parts.map((part, index) => index ? String(part).padStart(2, "0") : String(part)).join(":");
}
export function fileSize(bytes) {
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let value = bytes, unit = 0;
  while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit += 1; }
  return (unit && value < 10 ? value.toFixed(1) : Math.round(value)) + " " + units[unit];
}
export function fileFacts(file) {
  return [KIND[file.kind], count(file.durationMs) ? clock(file.durationMs) : null,
    count(file.width) && count(file.height) ? file.width + " × " + file.height : null, fileSize(file.byteSize)]
    .filter(Boolean).join(" · ");
}

/** How many placements in the open script, not Stash, use this file. */
export function fileUses(document, fileId) {
  let uses = 0;
  const visit = value => {
    if (!value || typeof value !== "object") return;
    if (value.kind === "media_reference" && value.mediaReferenceId === fileId) uses += 1;
    for (const child of Object.values(value)) visit(child);
  };
  visit(document?.activeDraft?.blocks);
  return uses;
}

/** The Library's own Show, Usage and search controls. Files have no Show choice of their own, so only All lists them. */
export function shownFiles(files, document, { kind = "all", use = "all", query = "" } = {}) {
  if (kind !== "all") return [];
  const words = query.trim().toLowerCase();
  return files.filter(file => file.name.toLowerCase().includes(words) &&
    (use === "all" || (fileUses(document, file.fileId) > 0) === (use === "used")));
}

/** A row of its own for one whole file. The script names the file by ID, never by location. */
export function localFileRow(file, newId) {
  const picture = file.kind === "picture";
  if (!picture && (file.kind !== "video" || !count(file.frameCount))) return null;
  return {
    type: "visual_only", id: newId(), orderKey: "local-" + newId(), version: 1,
    payload: {
      kind: "visual", payloadId: newId(), pictureKind: picture ? "image" : "clip", displayName: file.name.slice(0, 200),
      source: { kind: "media_reference", mediaReferenceId: file.fileId }, audioPolicy: "mute", framingPolicy: "contain",
    },
    visualOnlyTiming: picture ? { kind: "visual_only" }
      : { kind: "visual_only", selectedSourceRange: { startFrame: 0, durationFrames: file.frameCount } },
  };
}

/** The choices DF-57's approved "Place in script" dialog draws, for a file instead of a Stash item. */
export function localFileChooser(document, file) {
  const blocks = document.activeDraft.blocks;
  const byId = new Map(blocks.map(block => [block.id, block]));
  const names = new Map(z20Blocks(document).filter(block => block.kind === "row").map(block => [block.id, block.name]));
  const name = id => "“" + (names.get(id) ?? rowLabel(byId.get(id))) + "”";
  const choices = rowGaps(blocks).map(gap => {
    const section = gap.sectionId === null ? "Script" : byId.get(gap.sectionId)?.title || "Untitled section";
    const label = gap.afterRowId !== null ? "After " + name(gap.afterRowId) :
      gap.beforeRowId !== null ? "At the start, before " + name(gap.beforeRowId) : "Empty section";
    return { key: gapKey(gap), section, sectionId: gap.sectionId, label,
      searchable: [section, label, byId.get(gap.beforeRowId)?.text, byId.get(gap.afterRowId)?.text].filter(Boolean).join(" "),
      intent: gap };
  });
  const words = { allowed: true, label: "Places the whole " + file.kind + " in a row of its own." };
  return { source: file.name, includeEnabled: false, withChildren: words, withoutChildren: words, choices };
}
