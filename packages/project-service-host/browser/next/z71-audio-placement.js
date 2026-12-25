// S17: only authorized catalog identities and exact saved word selections
// enter the writer. The host owns all media resolution and role routing.
import { selectedDropPlacement } from "../visual-selection.js";
import { sameAuthoringJsonV2 as same } from "../../../contracts/browser/authoring-v2-json.js";

const roles = { sound_effect: "effects", ambience: "ambience", speech: "dialogue", music: "music" };
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const version = n => Number.isSafeInteger(n) && n > 0;

export function audioChoice(choice, projectId) {
  const s = choice?.selection;
  if (!s || !uuid(projectId) || s.researchProjectId !== projectId || !uuid(s.itemId) ||
      !version(s.itemVersion) || !version(s.sourceVersion) ||
      !["candidate", "unassigned"].includes(choice.status) ||
      (choice.status === "candidate" && !Object.hasOwn(roles, s.role)) ||
      (choice.status === "unassigned" && s.role !== undefined)) return null;
  return { kind: "file", researchProjectId: projectId, itemId: s.itemId,
    itemVersion: s.itemVersion, sourceVersion: s.sourceVersion,
    role: roles[s.role] ?? "music", unassigned: choice.status === "unassigned", title: s.title };
}

export function audioIntent(source, document, snapshot, cueId, confirmed) {
  const placement = selectedDropPlacement(document, snapshot);
  if (!placement || !uuid(cueId) || !source) return null;
  const common = { cueId, placement };
  if (source.kind === "file" && uuid(source.researchProjectId) && uuid(source.itemId) &&
      version(source.itemVersion) && version(source.sourceVersion) &&
      Object.values(roles).includes(source.role) && (source.role !== "dialogue" || confirmed)) {
    const { researchProjectId, itemId, itemVersion, sourceVersion, role } = source;
    return { path: "research-audio-insert", body: { ...common, researchProjectId, itemId,
      itemVersion, sourceVersion, role, acknowledgeNarrationOverlap: role === "dialogue" } };
  }
  if (source.kind === "clip" && uuid(source.researchProjectId) && uuid(source.clipId) &&
      version(source.clipVersion) && confirmed) {
    const { researchProjectId, clipId, clipVersion } = source;
    return { prepare: "research-clip-audio-prepare", path: "research-clip-audio-insert",
      body: { ...common, researchProjectId, clipId, clipVersion,
        authorizationConfirmed: true, overlapPolicy: "allow_overlap" } };
  }
  if (source.kind === "stash") {
    const item = document.stashResearchItems?.find(i => i.id === source.item?.id);
    if (item?.kind !== "audio" || !same(item, source.item) ||
        (item.role === "dialogue" || item.source.researchClipAudio) && !confirmed) return null;
    return { prepare: "research-stash-audio-prepare", path: "research-stash",
      body: { ...common, action: "place", itemId: item.id,
        acknowledgeNarrationOverlap: item.role === "dialogue",
        ...(item.source.researchClipAudio ? { authorizationConfirmed: true } : {}) } };
  }
  return null;
}

export function matchesAudioPlacement(prior, next, source, cueId, placement) {
  if (next?.id !== prior.id || next.projectId !== prior.projectId ||
      next.rowEditRevision !== (prior.rowEditRevision ?? 0) + 1 ||
      !same(next.activeDraft, prior.activeDraft)) return false;
  const before = prior.rowAudioSpans ?? [], after = next.rowAudioSpans ?? [];
  if (after.length !== before.length + 1 || before.some(cue => !same(cue, after.find(c => c.id === cue.id)))) return false;
  const cue = after.find(c => c.id === cueId);
  if (!cue || before.some(c => c.id === cueId)) return false;
  const role = cue.role ?? "music";
  if (cue.startRowId !== placement.rowId || cue.endRowId !== placement.rowId) return false;
  if (role !== "music" && (cue.timing?.timelineIn?.anchor?.tokenId !== placement.startTokenId ||
      (role !== "effects" && cue.timing?.timelineOut?.anchor?.tokenId !== placement.endTokenId))) return false;
  if (source.kind === "stash") return role === source.item.role && same(cue.source, source.item.source) &&
    same(next.stashResearchItems ?? [], (prior.stashResearchItems ?? []).filter(i => i.id !== source.item.id));
  if (!same(next.stashResearchItems ?? [], prior.stashResearchItems ?? [])) return false;
  if (source.kind === "clip") {
    const pin = cue.source?.researchClipAudio?.snapshot;
    return role === "dialogue" && cue.settings?.overlapPolicy === "allow_overlap" &&
      cue.settings.narrationOverlapAcknowledged === undefined && pin?.researchProjectId === source.researchProjectId &&
      pin.clipId === source.clipId && pin.clipVersion === source.clipVersion;
  }
  const pin = cue.source?.researchSelection;
  return (role === source.role || source.unassigned && role === "effects") &&
    pin?.researchProjectId === source.researchProjectId && pin.itemId === source.itemId &&
    pin.itemVersion === source.itemVersion && pin.sourceVersion === source.sourceVersion;
}

/** A level edit is bound to the exact saved occurrence and row revision. */
export function audioLevelIntent(document, cue, level) {
  if (!cue || !["full", "low"].includes(level) || !cue.settings ||
      (cue.settings.level ?? "full") === level) return null;
  const matches = (document?.rowAudioSpans ?? []).filter(item => item.id === cue.id);
  const revision = document?.rowEditRevision ?? 0;
  if (matches.length !== 1 || !same(matches[0], cue) ||
      !Number.isSafeInteger(revision) || revision < 0 || revision === Number.MAX_SAFE_INTEGER) return null;
  return { kind: "edit_saved_row_audio", cueId: cue.id, expectedRevision: revision, edit: { kind: "level", level } };
}

export function matchesAudioLevelEdit(prior, next, command) {
  const expected = structuredClone(prior);
  const index = expected.rowAudioSpans?.findIndex(item => item.id === command.cueId) ?? -1;
  if (index < 0) return false;
  const cue = structuredClone(expected.rowAudioSpans[index]);
  if (!same(audioLevelIntent(prior, cue, command.edit?.level), command)) return false;
  expected.rowAudioSpans[index] = cue;
  if (command.edit.level === "low") cue.settings.level = "low";
  else delete cue.settings.level;
  expected.rowEditRevision = command.expectedRevision + 1;
  return same(expected, next);
}
