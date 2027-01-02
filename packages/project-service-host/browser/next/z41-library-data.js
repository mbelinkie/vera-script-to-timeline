import { catalogJson, catalogResponse, retryLibraryRead } from "./library-read-retry.js";
import { savedLibraryUses, matchesLibraryUse } from "./saved-research-uses.js";
import { importMark } from "./library-import-provenance.js";
export { loggedDate } from "./library-import-provenance.js";
import { hasApproximateTimes } from "./approximate-times.js";
import { plainResearchCard } from "../plain-research-card.js";
export { savedLibraryUses } from "./saved-research-uses.js";

// The catalog, not a saved placement or design fixture, authorizes each card.
const validId = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
const key = value => value.toLowerCase();
const text = value => typeof value === "string" ? value.trim() : "";
// Optional catalog metadata is bounded independently of the core card identity.
export function libraryLogger(id, name) {
  const loggerId = validId(id) ? key(id) : null;
  const clean = text(name);
  return { loggerId, loggerName: loggerId && clean.length <= 80 && clean && !validId(clean) &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Surrogate}]/u.test(name) ? clean : null };
}
export function libraryLabels(values, maxCount = 50, maxLength = 80) {
  if (!Array.isArray(values) || values.length > maxCount || !values.every(value =>
    text(value) && text(value).length <= maxLength && !/[\p{Cc}\p{Surrogate}]/u.test(value))) return [];
  return [...new Set(values.map(text))];
}
const unavailable = () => ({ status: "unavailable", projectId: null, cards: null });
/** Refresh counts from the committed document without expanding catalog authorization. */
export function refreshLibraryUses(catalog, document) {
  if (catalog?.status !== "available") return catalog;
  const uses = savedLibraryUses(document);
  return { ...catalog, cards: catalog.cards.map(card => {
    const matching = uses.filter(use => matchesLibraryUse(use, card));
    return { ...card, scriptCount: matching.filter(use => use.surface === "script").length,
      stashCount: matching.filter(use => use.surface === "stash").length };
  }) };
}

/** The project the script already uses; before it uses any, its own (one VERA project), or the only one. */
export function selectLibraryProject(projects, activeProjectIds, ownId = null) {
  if (!Array.isArray(projects) || !projects.every(p => validId(p?.id)) ||
      !Array.isArray(activeProjectIds) || !activeProjectIds.every(validId)) return null;
  const ids = new Set(projects.map(p => key(p.id)));
  if (ids.size !== projects.length) return null;
  const active = new Set(activeProjectIds.map(key));
  if (active.size) return active.size === 1 && ids.has([...active][0]) ? [...active][0] : null;
  if (validId(ownId) && ids.has(key(ownId))) return key(ownId);
  return ids.size === 1 ? [...ids][0] : null;
}

const plainForms = new Set(["library_item", "player_range"]);
/** Research #1015: a clip kept only in the Library or marked by hand. The host sends
 * the exact record that placing it saves, and leaves out hidden ones. */
function plainFootageCard(projectId, clip, uses) {
  if (!plainForms.has(clip?.form) || !clip.source || !Number.isSafeInteger(clip.startMs) || clip.startMs < 0 ||
      !Number.isSafeInteger(clip.endMs) || clip.endMs <= clip.startMs) return null;
  const words = plainResearchCard(clip);
  if (!words) return null;
  const clipId = key(clip.clipId), matching = uses.filter(u => matchesLibraryUse(u, { projectId, clipId }));
  return { ...(clip.source.youtubeVideoId ? { youtubeVideoId: clip.source.youtubeVideoId } : {}),
    form: clip.form, projectId: key(projectId), clipId, clipVersion: clip.clipVersion,
    title: text(words.title) || "Untitled clip", transcript: text(words.words) || "No saved transcript",
    startMs: clip.startMs, endMs: clip.endMs, range: words.range, loggedAt: null, ...libraryLogger(null, null), labels: [],
    scriptCount: matching.filter(u => u.surface === "script").length,
    stashCount: matching.filter(u => u.surface === "stash").length,
    approximateTimes: false, mediaUnavailable: true };
}

export function footageCatalogCards(projectId, clips, uses = [], plainClips = []) {
  if (!validId(projectId) || !Array.isArray(clips) || !Array.isArray(plainClips)) return null;
  const seen = new Set(), cards = [];
  for (const clip of clips) {
    if (!validId(clip?.id) || !validId(clip.projectId) || key(clip.projectId) !== key(projectId) ||
        !Number.isSafeInteger(clip.version) || clip.version < 1 || seen.has(key(clip.id))) return null;
    const clipId = key(clip.id);
    seen.add(clipId);
    const matching = uses.filter(u => matchesLibraryUse(u, { projectId, clipId }));
    const { exportStartMs: start, exportEndMs: end } = clip.selection ?? {};
    const created = typeof clip.createdAt === "string" ? Date.parse(clip.createdAt) : NaN;
    const validRange = Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(end) && end > start;
    const provenance = importMark(clip.importProvenance, clip.importedByName, projectId, clipId);
    cards.push({
      ...(provenance ? { importMark: provenance } : {}),
      ...(clip.video?.youtubeVideoId ? { youtubeVideoId: clip.video.youtubeVideoId } : {}),
      projectId: key(projectId), clipId, clipVersion: clip.version,
      title: text(clip.notes) || text(clip.video?.title) || "Saved footage",
      transcript: text(clip.englishText) || text(clip.selection?.text) || "No saved transcript",
      startMs: validRange ? start : null, endMs: validRange ? end : null,
      loggedAt: Number.isFinite(created) ? new Date(created).toISOString() : null,
      ...libraryLogger(clip.createdBy, clip.createdByName), labels: libraryLabels(clip.tags),
      scriptCount: matching.filter(u => u.surface === "script").length,
      stashCount: matching.filter(u => u.surface === "stash").length,
      approximateTimes: hasApproximateTimes(clip.selection), mediaUnavailable: true,
    });
  }
  for (const clip of plainClips) {
    if (!validId(clip?.clipId) || !validId(clip.researchProjectId) || key(clip.researchProjectId) !== key(projectId) ||
        !Number.isSafeInteger(clip.clipVersion) || clip.clipVersion < 1 || seen.has(key(clip.clipId))) return null;
    seen.add(key(clip.clipId));
    const card = plainFootageCard(projectId, clip, uses);
    if (!card) return null;
    cards.push(card);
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

export async function readFootageCatalog(get, timelineId, document, current = () => true) {
  if (!validId(timelineId) || document?.projectId !== timelineId || !current()) return unavailable();
  const base = "/authoring/research/" + timelineId + "/projects";
  return retryLibraryRead(async () => {
    const uses = savedLibraryUses(document);
    const response = await catalogResponse(get, base, current);
    if (!response.ok) return unavailable();
    const { projects } = await catalogJson(response, current);
    if (!current()) return unavailable();
    const projectId = selectLibraryProject(projects, uses.filter(u => u.surface === "script").map(u => u.projectId), timelineId);
    if (!projectId) return unavailable();
    const clipsResponse = await catalogResponse(get, base + "/" + projectId + "/clips", current);
    if (!clipsResponse.ok) return unavailable();
    const { clips, plainClips, labelWrites } = await catalogJson(clipsResponse, current);
    const cards = footageCatalogCards(projectId, clips, uses, plainClips);
    return cards === null || !current() ? unavailable() : { status: "available", projectId, cards, ...(labelWrites === true ? { labelWrites: true } : {}) };
  }, unavailable, current);
}
