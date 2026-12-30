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
      Object.values(roles).includes(source.role)) {
    const { researchProjectId, itemId, itemVersion, sourceVersion, role } = source;
    return { prepare: "research-audio-prepare", path: "research-audio-insert", body: { ...common, researchProjectId, itemId,
      itemVersion, sourceVersion, role, acknowledgeNarrationOverlap: false } };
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
        item.source.researchClipAudio && !confirmed) return null;
    return { prepare: "research-stash-audio-prepare", path: "research-stash",
      body: { ...common, action: "place", itemId: item.id,
        acknowledgeNarrationOverlap: false,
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
  return role === source.role &&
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

const exact = (object, keys) => object && typeof object === "object" && !Array.isArray(object) &&
  Object.keys(object).length === keys.length && keys.every(key => Object.hasOwn(object, key));
const whole = value => Number.isSafeInteger(value) && value >= 0;
function currentAudioWord(document, point, affinity) {
  if (!exact(point, ["kind", "anchor"]) || point.kind !== "word" ||
      !exact(point.anchor, ["blockId", "tokenId", "quotedWord", "anchorVersion", "affinity"]) || point.anchor.affinity !== affinity) return false;
  const row = document.activeDraft.blocks.find(block => block.id === point.anchor.blockId);
  const token = row?.tokens?.find(item => item.id === point.anchor.tokenId && item.spoken !== false);
  return row?.type === "narration" && row.state === "active" && row.version === point.anchor.anchorVersion && token?.value === point.anchor.quotedWord;
}

/** The host proves the delivered geometry; the browser proves the exact occurrence and intent. */
export function audioSettingsIntent(document, cue, edit) {
  const revision = document?.rowEditRevision ?? 0;
  const matches = (document?.rowAudioSpans ?? []).filter(item => item.id === cue?.id);
  if (matches.length !== 1 || !same(matches[0], cue) || !whole(revision) || revision === Number.MAX_SAFE_INTEGER) return null;
  if (edit?.kind === "fades") {
    if (!exact(edit, ["kind", "fadeInMs", "fadeOutMs"]) || ![edit.fadeInMs, edit.fadeOutMs].every(value => whole(value) && value <= 8000) ||
        edit.fadeInMs === cue.settings.fadeInMs && edit.fadeOutMs === cue.settings.fadeOutMs) return null;
  } else if (edit?.kind === "timing") {
    const t = edit.timing;
    if (!exact(edit, ["kind", "timing"]) || !t || typeof t !== "object" || Array.isArray(t) || Object.keys(t).length !== 3 ||
        Object.keys(t).some(key => !["timelineIn", "timelineOut", "sourceInFrame", "sourceOutFrame"].includes(key)) ||
        (Object.hasOwn(t, "timelineIn") && !currentAudioWord(document, t.timelineIn, "before")) ||
        (Object.hasOwn(t, "timelineOut") && !currentAudioWord(document, t.timelineOut, "after")) ||
        (Object.hasOwn(t, "sourceInFrame") && !whole(t.sourceInFrame)) ||
        (Object.hasOwn(t, "sourceOutFrame") && (!whole(t.sourceOutFrame) || t.sourceOutFrame === 0)) ||
        (t.sourceInFrame !== undefined && t.sourceOutFrame !== undefined && t.sourceInFrame >= t.sourceOutFrame) ||
        (same(cue.timing, t) && !cue.review)) return null;
  } else return null;
  return { kind: "edit_saved_row_audio", cueId: cue.id, expectedRevision: revision, edit: structuredClone(edit) };
}

export function matchesAudioSettingsEdit(prior, next, command) {
  const expected = structuredClone(prior);
  const index = expected.rowAudioSpans?.findIndex(item => item.id === command.cueId) ?? -1;
  if (index < 0) return false;
  const cue = structuredClone(expected.rowAudioSpans[index]);
  if (!same(audioSettingsIntent(prior, cue, command.edit), command)) return false;
  expected.rowAudioSpans[index] = cue;
  const edit = command.edit;
  if (edit.kind === "fades") {
    delete cue.settings.fadeInFrames;
    delete cue.settings.fadeOutFrames;
    Object.assign(cue.settings, { fadeInMs: edit.fadeInMs, fadeOutMs: edit.fadeOutMs });
  } else {
    cue.timing = structuredClone(edit.timing);
    cue.startRowId = (edit.timing.timelineIn ?? edit.timing.timelineOut).anchor.blockId;
    cue.endRowId = (edit.timing.timelineOut ?? edit.timing.timelineIn).anchor.blockId;
    delete cue.review;
  }
  expected.rowEditRevision = command.expectedRevision + 1;
  return same(expected, next);
}

/** Moving a source pin in a script range swaps the other source pin out;
 * a fixed-length cue instead keeps both source pins and its one script pin.
 * Never make up a fourth point or use a catalog duration as a source ceiling. */
export function sourceAudioTimingEdit(document, cue, geometry, edge, frame) {
  if (!["sourceInFrame", "sourceOutFrame"].includes(edge) || !whole(frame) ||
      !whole(geometry?.sourceFrames) || geometry.sourceFrames === 0 ||
      (edge === "sourceInFrame" ? frame >= geometry.sourceFrames : frame === 0 || frame > geometry.sourceFrames)) return null;
  const timing = structuredClone(cue?.timing);
  if (!timing || Object.keys(timing).length !== 3) return null;
  const other = edge === "sourceInFrame" ? "sourceOutFrame" : "sourceInFrame";
  if (timing.timelineIn && timing.timelineOut) delete timing[other];
  else if (!Object.hasOwn(timing, edge) || !Object.hasOwn(timing, other)) return null;
  timing[edge] = frame;
  const edit = { kind: "timing", timing };
  return audioSettingsIntent(document, cue, edit) ? edit : null;
}

/** Remove exactly this saved occurrence. A visual timed to it gets its own hold back. */
export function audioRemoveIntent(document, cue) {
  const matches = (document?.rowAudioSpans ?? []).filter(item => item.id === cue?.id);
  const revision = document?.rowEditRevision ?? 0;
  if (matches.length !== 1 || !same(matches[0], cue) || !whole(revision) || revision === Number.MAX_SAFE_INTEGER) return null;
  return (cue.role ?? "music") === "music" ? { kind: "delete_row_audio_span", cueId: cue.id }
    : { kind: "edit_saved_row_audio", cueId: cue.id, expectedRevision: revision, edit: { kind: "delete" } };
}

export function matchesAudioRemoval(prior, next, cueId) {
  const left = (prior.rowAudioSpans ?? []).filter(item => item.id !== cueId);
  return next?.id === prior.id && next.projectId === prior.projectId &&
    next.rowEditRevision === (prior.rowEditRevision ?? 0) + 1 && same(next.rowAudioSpans ?? [], left) &&
    same(next.activeDraft?.blocks?.map(({ id, text }) => [id, text ?? null]), prior.activeDraft.blocks.map(({ id, text }) => [id, text ?? null]));
}

function spokenWordAtCaret(row, target) {
  const offset = target?.selection?.start;
  if (row?.type !== "narration" || row.state !== "active" || row.plainDirection || row.text !== target.text ||
      !whole(offset) || offset !== target.selection.end || offset > row.text.length) return null;
  // Saved tokens are ordered. An exact end belongs to the word on its left.
  return row.tokens?.find(token => token.spoken !== false && token.startOffset <= offset && offset <= token.endOffset);
}

export function audioPlacementTarget(document, target) {
  if (!target || target.selection.start !== target.selection.end) return target;
  const row = document?.activeDraft?.blocks.find(block => block.id === target.rowId);
  const token = spokenWordAtCaret(row, target);
  // A caret starts the sound at its word and lets it play to the end of the row (#1194).
  if (!token) return null;
  const last = row.tokens.findLast(item => item.spoken !== false);
  return { ...target, selection: { start: token.startOffset, end: last.endOffset } };
}

/** A word pick uses the exact current narration token. In fixed-length mode
 * the other script pin floats. */
export function pickedAudioWord(document, edge, target) {
  if (!["timelineIn", "timelineOut"].includes(edge) || !target) return null;
  const row = document?.activeDraft?.blocks.find(block => block.id === target.rowId);
  const token = spokenWordAtCaret(row, target);
  if (!token) return null;
  return { kind: "word", anchor: { blockId: row.id, tokenId: token.id, quotedWord: token.value,
    anchorVersion: row.version, affinity: edge === "timelineIn" ? "before" : "after" } };
}

export function scriptAudioTimingEdit(document, cue, edge, target) {
  const point = pickedAudioWord(document, edge, target);
  if (!point) return null;
  const timing = structuredClone(cue?.timing);
  if (!timing || Object.keys(timing).length !== 3) return null;
  const other = edge === "timelineIn" ? "timelineOut" : "timelineIn";
  if (Object.hasOwn(timing, "sourceInFrame") && Object.hasOwn(timing, "sourceOutFrame")) delete timing[other];
  else if (!Object.hasOwn(timing, edge) || !Object.hasOwn(timing, other)) return null;
  timing[edge] = point;
  const edit = { kind: "timing", timing };
  return audioSettingsIntent(document, cue, edit) ? edit : null;
}


/** Switch timing modes using only compiler-projected edges and current words.
 * A legacy occurrence is not rewritten until the user explicitly converts it. */
export function modeAudioTimingEdit(document, cue, geometry, mode, source = geometry?.sourceRange) {
  if (!["fixed", "fixed-end", "range-in", "range-out"].includes(mode) || !whole(geometry?.sourceFrames) ||
      !whole(source?.startFrame) || !whole(source?.endFrame) ||
      source.startFrame >= source.endFrame || source.endFrame > geometry.sourceFrames) return null;
  const timelineIn = geometry.modeTimelineIn, timelineOut = geometry.modeTimelineOut;
  const timing = mode === "fixed-end"
    ? { sourceInFrame: source.startFrame, sourceOutFrame: source.endFrame, timelineOut }
    : mode === "fixed" ? { sourceInFrame: source.startFrame, sourceOutFrame: source.endFrame,
        ...(timelineIn ? { timelineIn } : timelineOut ? { timelineOut } : {}) }
    : { timelineIn, timelineOut, ...(mode === "range-in"
        ? { sourceInFrame: source.startFrame } : { sourceOutFrame: source.endFrame }) };
  const edit = { kind: "timing", timing };
  return audioSettingsIntent(document, cue, edit) ? edit : null;
}


// A fixed edge can fall in a pause or non-narration row. The user then
// explicitly chooses the missing word; never silently snap to a neighbour.
export function pickedAudioModeEdit(document, cue, geometry, mode, edge, target) {
  const point = pickedAudioWord(document, edge, target);
  if (!point) return null;
  return modeAudioTimingEdit(document, cue, { ...geometry,
    [edge === "timelineIn" ? "modeTimelineIn" : "modeTimelineOut"]: point }, mode);
}
