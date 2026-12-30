// Shared saved-document identity traversal, independent of region rendering.
export const validId = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
const norm = value => typeof value === "string" ? value.toLowerCase() : "";
const same = (a, b) => a === b || Boolean(a && b && typeof a === "object" && typeof b === "object" &&
  Array.isArray(a) === Array.isArray(b) && Object.keys(a).length === Object.keys(b).length &&
  Object.keys(a).every(k => Object.hasOwn(b, k) && same(a[k], b[k])));

// Same structural owners as the saved Research usage index, including audio
// and Stash. An attached owner is counted once if exactly mirrored in primary.
function exactMirror(row) {
  const clip = row.attachedFootage?.clip;
  const slots = row.primaryVisualSequence?.slots;
  const slot = slots?.length === 1 ? slots[0] : undefined;
  if (!clip || slot?.kind !== "content" || slot.payload?.kind !== "visual") return false;
  const p = slot.payload, c = clip.payload, range = clip.visualOnlyTiming?.selectedSourceRange;
  return c && p.pictureKind === c.pictureKind && p.framingPolicy === c.framingPolicy &&
    p.audioPolicy === (c.audioPolicy === "quiet" ? "quiet" : "mute") &&
    same(p.source, c.source) && same(p.researchClip, clip.researchClip) &&
    same(p.frameBinding, clip.frameBinding) && same(p.selectedSourceRange, range) &&
    same(p.sourceUsage, range ? { sourceInFrame: range.startFrame } : null);
}

export function savedLibraryUses(document) {
  const uses = [];
  function add(pin, row, placement, surface) {
    if (!pin) return;
    uses.push({ projectId: pin.researchProjectId, clipId: pin.clipId, version: pin.clipVersion,
      rowId: row.id, placementId: placement, surface });
  }
  function visit(row, surface) {
    const visual = (owner, placement) => {
      const p = owner.payload;
      if (p && p.pictureKind !== "wall_of_text" && p.source?.kind !== "wall_of_text") {
        add(owner.researchClip ?? p.researchClip, row, placement, surface);
      }
    };
    if (row.type === "visual_only") {
      visual(row, row.id);
      for (const extra of row.additionalVisuals ?? []) visual(extra, extra.payload?.payloadId);
    } else if (row.type === "narration") {
      for (const slot of row.primaryVisualSequence?.slots ?? []) {
        if (slot.kind === "content" && slot.payload?.kind === "visual") visual(slot, slot.id);
      }
      for (const overlay of row.overlayEvents ?? []) visual(overlay, overlay.id);
      for (const loose of row.unattachedVisuals ?? []) visual(loose, loose.slotId);
      if (row.attachedFootage?.clip && !exactMirror(row)) visual(row.attachedFootage.clip, row.attachedFootage.clip.id);
    }
  }
  const rows = document.activeDraft.blocks;
  for (const row of rows) visit(row, "script");
  for (const bundle of document.stash ?? []) for (const row of bundle.rows ?? []) visit(row, "stash");
  for (const span of document.rowAudioSpans ?? []) {
    const row = rows.find(r => r.id === span.startRowId && r.type !== "section");
    if (row) add(span.source?.researchClipAudio?.snapshot, row, span.id, "script");
  }
  return uses;
}

const rows = document => document?.activeDraft?.blocks ?? [];

export function quoteReferences(document) {
  const references = [];
  for (const row of rows(document)) {
    if (row.type !== "narration") continue;
    const tokens = (row.tokens ?? []).filter(token => token.researchQuoteProvenance);
    for (const token of tokens) {
      const p = token.researchQuoteProvenance;
      references.push({ project: p.researchProjectId, item: p.researchQuoteId, use: p.useId, row: row.id, tokenId: token.id });
    }
    for (const event of row.overlayEvents ?? []) {
      const box = event.quoteBox;
      if (!box) continue;
      const matches = tokens.map(token => token.researchQuoteProvenance).filter(p => norm(p.researchQuoteId) === norm(box.researchQuoteId) &&
        norm(p.useId) === norm(box.researchQuoteUseId));
      const projects = new Set(matches.map(p => norm(p.researchProjectId)).filter(Boolean));
      // Never infer a legacy box from conflicting token identities.
      const project = box.researchProjectId ?? (projects.size === 1 ? [...projects][0] : projects.size > 1 ? "ambiguous" : undefined);
      references.push({ project, item: box.researchQuoteId, use: box.researchQuoteUseId, row: row.id, eventId: event.id });
    }
  }
  return references;
}

// Only the active saved Script may disambiguate the authorized project list.
// Stashed material cannot select a Library belonging to another project.
export function activeResearchProjects(document) {
  const ids = new Set(quoteReferences(document).map(p => p.project).filter(Boolean));
  const add = pin => { if (pin?.researchProjectId) ids.add(pin.researchProjectId); };
  function visual(owner) {
    const p = owner?.payload;
    add(owner?.researchClip ?? p?.researchClip);
    add(p?.researchStill);
    add(p?.researchQuotePicture);
  }
  for (const row of rows(document)) {
    if (row.type === "visual_only") {
      visual(row);
      for (const extra of row.additionalVisuals ?? []) visual(extra);
    } else if (row.type === "narration") {
      for (const slot of row.primaryVisualSequence?.slots ?? []) if (slot.kind === "content") visual(slot);
      for (const overlay of row.overlayEvents ?? []) visual(overlay);
      for (const loose of row.unattachedVisuals ?? []) visual(loose);
      visual(row.attachedFootage?.clip);
    }
  }
  for (const span of document?.rowAudioSpans ?? []) {
    if (rows(document).some(row => row.id === span.startRowId && row.type !== "section")) add(span.source?.researchClipAudio?.snapshot);
  }
  return [...ids];
}

/** One count/list inventory for the authorized clip, independent of pin version. */
export function matchesLibraryUse(use, identity) {
  return validId(use?.projectId) && validId(use?.clipId) && validId(identity?.projectId) && validId(identity?.clipId) &&
    norm(use.projectId) === norm(identity.projectId) && norm(use.clipId) === norm(identity.clipId);
}

export function scriptUsesFor(document, identity) {
  if (!Array.isArray(document?.activeDraft?.blocks) || !validId(identity?.projectId) || !validId(identity?.clipId)) return [];
  return savedLibraryUses(document).filter(use => use.surface === "script" &&
    matchesLibraryUse(use, identity));
}

export function resolveScriptUse(document, snapshot) {
  if (!snapshot || snapshot.surface !== "script") return null;
  const matches = scriptUsesFor(document, snapshot).filter(use => use.rowId === snapshot.rowId &&
    use.placementId === snapshot.placementId && use.version === snapshot.version);
  return matches.length === 1 ? matches[0] : null;
}
