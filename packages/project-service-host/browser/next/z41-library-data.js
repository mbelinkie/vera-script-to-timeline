import { catalogJson, catalogResponse, retryLibraryRead } from "./library-read-retry.js";

// The catalog, not a saved placement or design fixture, authorizes each card.
const validId = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
const key = value => value.toLowerCase();
const text = value => typeof value === "string" ? value.trim() : "";
const unavailable = () => ({ status: "unavailable", projectId: null, cards: null });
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

/** Refresh counts from the committed document without expanding catalog authorization. */
export function refreshLibraryUses(catalog, document) {
  if (catalog?.status !== "available") return catalog;
  const uses = savedLibraryUses(document);
  return { ...catalog, cards: catalog.cards.map(card => {
    const matching = uses.filter(use => validId(use.projectId) && validId(use.clipId) && key(use.projectId) === card.projectId && key(use.clipId) === card.clipId);
    return { ...card, scriptCount: matching.filter(use => use.surface === "script").length,
      stashCount: matching.filter(use => use.surface === "stash").length };
  }) };
}

export function selectLibraryProject(projects, activeProjectIds) {
  if (!Array.isArray(projects) || !projects.every(p => validId(p?.id)) ||
      !Array.isArray(activeProjectIds) || !activeProjectIds.every(validId)) return null;
  const ids = new Set(projects.map(p => key(p.id)));
  if (ids.size !== projects.length) return null;
  const active = new Set(activeProjectIds.map(key));
  if (active.size) return active.size === 1 && ids.has([...active][0]) ? [...active][0] : null;
  return ids.size === 1 ? [...ids][0] : null;
}

export function footageCatalogCards(projectId, clips, uses = []) {
  if (!validId(projectId) || !Array.isArray(clips)) return null;
  const seen = new Set(), cards = [];
  for (const clip of clips) {
    if (!validId(clip?.id) || !validId(clip.projectId) || key(clip.projectId) !== key(projectId) ||
        !Number.isSafeInteger(clip.version) || clip.version < 1 || seen.has(key(clip.id))) return null;
    const clipId = key(clip.id);
    seen.add(clipId);
    const matching = uses.filter(u => validId(u.projectId) && validId(u.clipId) &&
      key(u.projectId) === key(projectId) && key(u.clipId) === clipId);
    const { exportStartMs: start, exportEndMs: end } = clip.selection ?? {};
    const created = typeof clip.createdAt === "string" ? Date.parse(clip.createdAt) : NaN;
    const validRange = Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(end) && end > start;
    cards.push({
      projectId: key(projectId), clipId, clipVersion: clip.version,
      title: text(clip.notes) || text(clip.video?.title) || "Saved footage",
      transcript: text(clip.englishText) || text(clip.selection?.text) || "No saved transcript",
      startMs: validRange ? start : null, endMs: validRange ? end : null,
      loggedAt: Number.isFinite(created) ? new Date(created).toISOString() : null,
      labels: Array.isArray(clip.tags) && clip.tags.every(tag => text(tag)) ? clip.tags.map(text) : [],
      scriptCount: matching.filter(u => u.surface === "script").length,
      stashCount: matching.filter(u => u.surface === "stash").length,
      mediaUnavailable: true,
    });
  }
  // Z40 displays newest logged first. Unknown dates sort last; ties use real identity.
  return cards.sort((a, b) => (b.loggedAt ?? "").localeCompare(a.loggedAt ?? "") ||
    a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) || a.clipId.localeCompare(b.clipId));
}

// r36 R13_HUES: a label's colour comes from its place in the project's label set
// (r13LabNew). Research keeps no colour, so the set is in the order labels were
// first logged: oldest clip first, each clip's labels in its own order.
const HUES = [235, 75, 20, 150, 300, 195, 110, 350];
export function labelColors(cards) {
  const order = [...cards].sort((x, y) => (x.loggedAt ?? "\uffff").localeCompare(y.loggedAt ?? "\uffff") ||
    x.clipId.localeCompare(y.clipId));
  const colors = new Map();
  for (const card of order) for (const label of card.labels) {
    if (!colors.has(label)) colors.set(label, "oklch(0.56 0.12 " + HUES[colors.size % HUES.length] + ")");
  }
  return colors;
}

// r36 R12_DATE ("12 Aug 2026"), on the UTC day the clip was logged.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function loggedDate(iso) {
  const at = typeof iso === "string" ? new Date(iso) : null;
  return at && Number.isFinite(at.getTime()) ? at.getUTCDate() + " " + MONTHS[at.getUTCMonth()] + " " + at.getUTCFullYear() : null;
}

export async function readFootageCatalog(get, timelineId, document, current = () => true) {
  if (!validId(timelineId) || document?.projectId !== timelineId || !current()) return unavailable();
  const base = "/authoring/research/" + timelineId + "/projects";
  return retryLibraryRead(async () => {
    const uses = savedLibraryUses(document);
    const response = await catalogResponse(get, base, current);
    if (!response.ok) return unavailable();
    const { projects } = await catalogJson(response, current);
    if (!current()) return unavailable();
    const projectId = selectLibraryProject(projects, uses.filter(u => u.surface === "script").map(u => u.projectId));
    if (!projectId) return unavailable();
    const clipsResponse = await catalogResponse(get, base + "/" + projectId + "/clips", current);
    if (!clipsResponse.ok) return unavailable();
    const { clips } = await catalogJson(clipsResponse, current);
    const cards = footageCatalogCards(projectId, clips, uses);
    return cards === null || !current() ? unavailable() : { status: "available", projectId, cards };
  }, unavailable, current);
}
