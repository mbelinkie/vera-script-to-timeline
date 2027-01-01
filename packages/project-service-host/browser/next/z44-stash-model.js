// Read-only projection of the authorized saved document. No active draft or
// prototype content is a source of Stash entries.
import { savedStashCount } from "./z11-row2-data.js";
import { hasApproximateTimes } from "./approximate-times.js";
import { plainResearchCard } from "../plain-research-card.js";
import { localVideoId } from "./z31-footage-model.js";

const validId = id => typeof id === "string" && id.length > 0;
const clipTitleText = (...values) => values.find(value => typeof value === "string" && value.trim().length > 0);
const text = (...values) => values.find(value => typeof value === "string" && value.length > 0);
// r36 ST_FMT: whole seconds as m:ss.
const clock = ms => { const s = Math.max(0, Math.round(ms / 1000)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };

// r36's clip lines (stVals `dur`): length, then the logged range. The title is
// the saved placement's label before the source title. The snapshot does not
// certify current source or thumbnail availability.
export function clipPresentation(row) {
  const snapshot = row?.researchClip;
  const plain = plainResearchCard(snapshot);
  if (plain) return {
    title: clipTitleText(row.payload?.displayName, plain.title) ?? plain.title,
    duration: [plain.range, plain.words].filter(Boolean).join(" · "),
    approximateTimes: false,
  };
  const range = snapshot?.loggedSelection;
  const start = range?.exportStartMs, end = range?.exportEndMs;
  return {
    title: clipTitleText(row?.payload?.displayName, snapshot?.video?.title, row?.title) ?? "Saved clip",
    duration: Number.isFinite(start) && Number.isFinite(end) && end >= start
      ? clock(end - start) + " · logged " + clock(start) + "–" + clock(end) : "Logged range unavailable",
    approximateTimes: hasApproximateTimes(range),
  };
}

/** A Research still set aside by Stash (stashedResearchStillV2): the one picture of an empty plain note. */
export function stashedStill(row) {
  const slots = row?.type === "narration" && row.plainDirection && row.text === "" ? row.primaryVisualSequence?.slots : null;
  const payload = slots?.length === 1 ? slots[0].payload : null;
  return payload?.kind === "visual" && payload.researchStill ? payload : null;
}
const stillTitle = row => {
  const still = stashedStill(row);
  return still ? clipTitleText(still.displayName, still.researchStill.title) : undefined;
};

// Only a saved, versioned Research pin can address the authorized picture route.
export function stashPictureRequest(row, timelineProjectId) {
  const pin = row?.researchClip;
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
  const ids = [timelineProjectId, pin?.researchProjectId, pin?.clipId];
  if (!ids.every(id => typeof id === "string" && id.length === 36 && uuid.test(id)) ||
      !Number.isSafeInteger(pin?.clipVersion) || pin.clipVersion < 1) return null;
  const [timeline, project, clip] = ids.map(id => id.toLowerCase());
  return "/authoring/research/" + timeline + "/projects/" + project +
    "/clips/" + clip + "/picture?version=" + pin.clipVersion;
}

function researchPresentation(item) {
  if (item.kind === "quote") return { label: item.quote?.displayText,
    detail: [item.quote?.speakerName, item.quote?.speakerTitle, item.quote?.citationText].filter(Boolean).join(" · "), type: "Quote" };
  if (item.kind === "still") return { label: item.still?.title, detail: item.still?.credit, type: "Still image" };
  if (item.kind === "audio") return { label: item.source?.researchSelection?.title ?? item.source?.researchClipAudio?.snapshot?.video?.title,
    type: "Audio" };
  return null;
}

// r36 cmOpening and cmUniqueName: a row by its first five words; a row whose
// opening it shares with another (five words or more) adds the words after.
const tokens = value => String(value ?? "").replace(/\[[^\]]*\]/gu, " ").replace(/\s+/gu, " ").trim().split(" ").filter(Boolean);
const joined = words => words.join(" ").replace(/[.,;:]+$/u, "");
const opening = (words, fallback) => words.length ? joined(words.slice(0, 5)) + (words.length > 5 ? "…" : "") : fallback;
function uniqueName(words, others, fallback) {
  let k = 0;
  for (const other of others) {
    let i = 0;
    while (i < words.length && i < other.length && other[i] === words[i]) i++;
    k = Math.max(k, i);
  }
  if (k < 5 || k >= words.length) return { label: opening(words, fallback) };
  const start = joined(words.slice(0, 3)), toldApartBy = joined(words.slice(k, k + 5)) + (words.length > k + 5 ? "…" : "");
  return { label: start + "… " + toldApartBy, start, toldApartBy };
}

const cutTo = (value, max) => {
  const characters = Array.from(value);
  return characters.length > max ? characters.slice(0, max - 1).join("").trimEnd() + "…" : value;
};
// A long name gives up its shared opening first: the words after it are what tell two rows apart.
function rowName({ label, start, toldApartBy }, max) {
  if (!toldApartBy || Array.from(label).length <= max) return cutTo(label, max);
  const room = Math.max(8, max - 2 - Array.from(toldApartBy).length);
  const head = Array.from(start).slice(0, room).join("").trimEnd() + "… ";
  return head + cutTo(toldApartBy, max - Array.from(head).length);
}

export function projectZ44(document) {
  if (!document || document.schemaVersion !== "script-document/v2") return null;
  for (const field of ["stash", "stashSections", "stashOutline", "stashGroups", "stashResearchItems"]) {
    if (document[field] !== undefined && (!Array.isArray(document[field]) ||
        document[field].some(item => !item || typeof item !== "object"))) return null;
  }
  if ((document.stash ?? []).some(bundle => !Array.isArray(bundle.rows) ||
      bundle.rows.some(row => !row || !validId(row.id)))) return null;
  const rows = (document.stash ?? []).flatMap(bundle => bundle.rows);
  const byId = new Map(rows.map(row => [row.id, row]));
  if (rows.some(row => !validId(row.id)) || byId.size !== rows.length) return null;
  const sections = [{ id: null, title: "Unsectioned", entries: [], research: [] }];
  const sectionById = new Map([[null, sections[0]]]);
  const legacy = new Map();
  for (const section of document.stashSections ?? []) {
    if (!validId(section.id) || sectionById.has(section.id) || typeof section.title !== "string" ||
      !Array.isArray(section.rowIds) || (document.stashOutline && section.rowIds.length)) return null;
    const entry = { id: section.id, title: section.title, entries: [], research: [] };
    sections.push(entry);
    sectionById.set(entry.id, entry);
    for (const rowId of section.rowIds ?? []) {
      if (legacy.has(rowId) || !byId.has(rowId)) return null;
      legacy.set(rowId, section.id);
    }
  }
  const outline = document.stashOutline ?? rows.map(row => ({
    rowId: row.id, kind: "row", sectionId: legacy.get(row.id) ?? null, parentRowId: null,
  }));
  const entries = new Map();
  const counts = { note: 0, clip: 0, row: 0, grp: 0, inGrp: 0, research: 0 };
  const attachedIds = new Set();
  for (const item of outline) {
    const row = byId.get(item.rowId), section = sectionById.get(item.sectionId);
    if (!row || !section || entries.has(item.rowId) || !["note", "clip", "row"].includes(item.kind)) return null;
    const attachment = row.attachedFootage?.clip;
    if (attachment && (item.kind !== "note" || !validId(attachment.id) || byId.has(attachment.id) || attachedIds.has(attachment.id))) return null;
    if (attachment) attachedIds.add(attachment.id);
    const entry = { ...item, row, depth: 0, hasChildren: false, research: [],
      label: item.kind === "clip" ? clipPresentation(row).title :
        text(row.text, row.title, row.payload?.displayName, plainResearchCard(row.researchClip)?.title,
          row.researchClip?.video?.title, stillTitle(row)) ?? "Saved row",
      completed: (item.kind === "note" || item.kind === "clip") && row.stashChecklist?.completed === true,
      attachment: attachment ? { row: attachment, ...clipPresentation(attachment) } : null };
    entries.set(item.rowId, entry);
    section.entries.push(entry);
    counts[item.kind]++;
    if (attachment) counts.clip++;
  }
  if (entries.size !== rows.length) return null;
  // r36 stName for a saved row: cmUniqueName, told apart from the other saved rows.
  const rowWords = [...entries.values()].filter(entry => entry.kind === "row").map(entry => [entry, tokens(entry.row.text)]);
  for (const [entry, words] of rowWords) {
    Object.assign(entry, uniqueName(words, rowWords.filter(([other]) => other !== entry).map(([, other]) => other),
      text(entry.row.title, entry.row.payload?.displayName, plainResearchCard(entry.row.researchClip)?.title,
        entry.row.researchClip?.video?.title, stillTitle(entry.row)) ?? "Saved row"));
  }
  for (const entry of entries.values()) {
    const seen = new Set([entry.rowId]);
    let parentId = entry.parentRowId;
    while (parentId !== null) {
      const parent = entries.get(parentId);
      if (!parent || parent.sectionId !== entry.sectionId || parent.kind !== "note" || seen.has(parentId)) return null;
      seen.add(parentId);
      parent.hasChildren = true;
      entry.depth++;
      parentId = parent.parentRowId;
    }
  }
  // The canonical saved outline is depth-first preorder, not arbitrary flat order.
  const parents = [];
  for (const entry of entries.values()) {
    if (entry.depth > parents.length || (entry.depth > 0 && parents[entry.depth - 1] !== entry.parentRowId)) return null;
    parents.length = entry.depth;
    parents.push(entry.rowId);
  }
  const groupIds = new Set(), grouped = new Set();
  const positions = new Map(outline.map((entry, index) => [entry.rowId, index]));
  for (const group of document.stashGroups ?? []) {
    if (!validId(group.id) || groupIds.has(group.id) || !Array.isArray(group.rowIds) || group.rowIds.length < 2) return null;
    groupIds.add(group.id);
    const members = group.rowIds.map(id => entries.get(id));
    if (members.some(member => !member || member.kind !== "row" ||
      member.sectionId !== members[0]?.sectionId || member.parentRowId !== members[0]?.parentRowId ||
      grouped.has(member.rowId)) || group.rowIds.some((id, index) => positions.get(id) !== positions.get(group.rowIds[0]) + index) || new Set(group.rowIds).size !== members.length) return null;
    counts.grp++;
    counts.inGrp += members.length;
    for (const member of members) {
      grouped.add(member.rowId);
      member.groupId = group.id;
      member.groupSize = members.length;
    }
  }
  const researchIds = new Set(), scriptResearch = [];
  for (const item of document.stashResearchItems ?? []) {
    const section = sectionById.get(item.sectionId), presentation = researchPresentation(item);
    if (!section || !presentation || !validId(item.id) || researchIds.has(item.id) || byId.has(item.id) || attachedIds.has(item.id)) return null;
    researchIds.add(item.id);
    const entry = { id: item.id, kind: item.kind, ...presentation };
    if (item.kind === "quote" && item.originalQuoteCue) {
      // A historical script occurrence is not a Notes quote.
      scriptResearch.push(item);
      if (item.noteRowId !== null) {
        const note = entries.get(item.noteRowId);
        if (note?.kind !== "note" || note.sectionId !== item.sectionId) return null;
      }
    } else if (item.noteRowId !== null) {
      const note = entries.get(item.noteRowId);
      if (note?.kind !== "note" || note.sectionId !== item.sectionId) return null;
      note.research.push(entry);
    } else section.research.push(entry);
    counts.research++;
  }
  const count = counts.note + counts.clip + counts.row + counts.research;
  if (count !== savedStashCount(document)) return null;
  // r36 cntIn: a section's notes, clips (a note's footage counts) and rows.
  for (const section of sections) {
    section.count = section.research.length + section.entries.reduce((n, entry) =>
      n + 1 + (entry.attachment ? 1 : 0) + entry.research.length, 0);
  }
  return { sections, counts, count, ...(scriptResearch.length ? { scriptResearch } : {}) };
}

// Filter a section's validated preorder, keeping the folded note itself.
// Use true outline depth, not the capped visual indentation.
export function visibleZ44Entries(entries, foldedNotes, hideCompleted = false) {
  // Work backwards through the validated preorder: unfinished descendants
  // retain their completed ancestors as context, independently of folding.
  const needed = new Set();
  if (hideCompleted) {
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (!entry.completed || needed.has(entry.rowId)) {
        needed.add(entry.rowId);
        if (entry.parentRowId !== null) needed.add(entry.parentRowId);
      }
    }
  }
  let hiddenBelow = null;
  return entries.filter(entry => {
    if (hiddenBelow !== null && entry.depth > hiddenBelow) return false;
    hiddenBelow = entry.kind === "note" && entry.hasChildren && foldedNotes?.has(entry.rowId)
      ? entry.depth : null;
    return !hideCompleted || needed.has(entry.rowId);
  });
}

// r36 stBreak; VERA's saved Research items, which r36 does not draw, follow it.
export function stashBreakdown(projection) {
  const { counts: c } = projection;
  const p = (n, w) => n + " " + w + (n === 1 ? "" : "s"), parts = [];
  if (c.note) parts.push(p(c.note, "note"));
  if (c.clip) parts.push(p(c.clip, "clip"));
  if (c.row) parts.push(p(c.row, "row") + (c.grp ? " (" + c.inGrp + " in " + p(c.grp, "group") + ")" : ""));
  if (c.research) parts.push(p(c.research, "Research item"));
  return parts.length ? parts.join(" · ") : "Nothing in Stash";
}

// r36 stName: a note by its words, cut to `max`; a clip as "Clip · title"; a
// saved row by its r36 unique name (set in projectZ44).
export function stashName(entry, max = 60) {
  const cut = value => value.length > max ? value.slice(0, max - 1).trimEnd() + "…" : value;
  if (entry.kind === "note") return cut(String(entry.row?.text ?? "").replace(/\s+/gu, " ").trim() || "Blank note");
  if (entry.kind === "clip") return "Clip · " + clipPresentation(entry.row).title;
  if (entry.kind === "row") return rowName(entry, max);
  return entry.label;
}

/** A missing original is positive host evidence, not a missing thumbnail or an unresolved Research pin. */
export function missingStashOriginal(entry, files) {
  const row = entry?.row;
  if (entry?.groupId || entry?.hasChildren || !["clip", "row"].includes(entry?.kind) ||
      row?.type !== "visual_only" || row.additionalVisuals?.length || row.clearedNarration || row.payload?.youtubePresentation) return null;
  const id = localVideoId(row);
  return id ? files?.find(file => file.fileId === id && file.kind === "video" && file.original === "missing") ?? null : null;
}
