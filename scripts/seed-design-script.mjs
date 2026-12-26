#!/usr/bin/env node
/* global fetch, localStorage, setTimeout, clearTimeout */
// DF-03 (#1111): enter the S03 r36 design's "Harbor Lights Explainer" into a running
// Authoring app as a real script, through the app's normal document commands.
//
//   node scripts/seed-design-script.mjs --origin http://127.0.0.1:PORT --launch-code CODE
//   node scripts/seed-design-script.mjs --start-host        (starts the test-only PGlite host)
//
// It reads design/fidelity/seed/harbor-lights.json (written from the locked design by
// scripts/design-seed-extract.mjs) and does what a writer would do in the browser:
// it opens the app with the launch code in Chromium, and every request is the page's
// own same-origin call (`POST /authoring/command`, then `PUT …/document`), exactly as
// browser/app.js sends it. Nothing is written to the database directly.
//
// Layers, in order (DESIGN-FIDELITY-PLAN.md 8.2):
//   script   project, title, sections, narration rows, On Camera framing, then s07
//            written and deleted (the row Dana deleted in the design)
// Later layers (Research Library, placements, Stash, music, comments, people, and the
// test-only timed path) build on the row ids this layer reports.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import { ResearchStandin } from "./design-research-standin.mjs";
import { footageStandins, makeCutPackage, makeStandins, musicStandins } from "./design-seed-standins.mjs";
import { inventory, inventoryMarkdown, MEMBER_ROLE, sourceVideos } from "./seed-design-inventory.mjs";
import { ResearchApi, researchBearer, seedResearch, QUOTE_VARIANTS } from "./seed-design-research.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SEED_FILE = path.join(ROOT, "design/fidelity/seed/harbor-lights.json");

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

/** A fixed UUID for one design id, so two seeds of the same design use the same ids. */
export function seedId(...parts) {
  const hex = createHash("sha256").update(["vera-df03", ...parts].join("\u0000")).digest("hex");
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The smallest valid blank row, as the Add row control makes it (rows-editor.js createBlankNarrationRow). */
export function blankNarrationRow(rowKey) {
  const id = seedId("row", rowKey);
  return {
    type: "narration",
    id,
    orderKey: `row-${id}`,
    text: "",
    tokens: [],
    primaryVisualSequence: {
      id: seedId("sequence", rowKey),
      slots: [{
        id: seedId("slot", rowKey, "base"),
        kind: "content",
        relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" },
        payload: { kind: "on_camera", presenterChoiceId: null },
        playoutPolicy: "match_structural_interval",
        version: 1,
      }],
      version: 1,
    },
    overlayEvents: [],
    timingPolicy: "narration_spine",
    state: "active",
    notes: [],
    version: 1,
  };
}

/** Words as a writer types them: the design marks bold On Camera passages with **, which is formatting, not text. */
export function typedWords(words) {
  return String(words).replace(/\*\*/gu, "");
}

/**
 * The design's rows in script order, with the section each one opens and the rows
 * that only exist after Research (wordless footage and still rows) set apart.
 */
export function planScript(seed) {
  const rows = [];
  let section = null;
  for (const row of seed.script.rows) {
    if (row.section) section = row.section;
    rows.push({ key: row.id, section, opensSection: row.section ?? null, row });
  }
  // s07 sat after k2 until Dana deleted it (design cxEvents x3, cxApply).
  const s07 = seed.script.notShown.s07;
  const afterK2 = rows.findIndex((entry) => entry.key === "k2");
  invariant(afterK2 >= 0, "the design's k2 row is missing");
  rows.splice(afterK2 + 1, 0, {
    key: "s07", section: s07.section, opensSection: null, deletedBy: "dana",
    row: { id: "s07", words: s07.words, visuals: [] },
  });
  return rows;
}

export class AppSession {
  constructor(page, origin) {
    this.page = page;
    this.origin = origin;
  }

  async request(pathname, method = "GET", body) {
    const result = await this.page.evaluate(async ({ pathname, method, body }) => {
      const proof = localStorage.getItem("vera.authoring.sessionProof") ?? "";
      const headers = { "X-VERA-Authoring": "1", "X-VERA-Session": proof };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const response = await fetch(pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await response.text();
      return { status: response.status, text };
    }, { pathname, method, body });
    let json = null;
    try { json = JSON.parse(result.text); } catch { /* Report the text below. */ }
    if (result.status < 200 || result.status > 299 || json?.ok === false) {
      const detail = json?.diagnostics ? JSON.stringify(json.diagnostics) : result.text.slice(0, 600);
      throw new Error(`${method} ${pathname} ${body?.command ? `(${body.command.kind}) ` : ""}→ ${result.status}: ${detail}`);
    }
    return json;
  }
}

/** One open script: applies commands the way app.js does and saves each result. */
class ScriptWriter {
  constructor(session, projectId, saved) {
    this.session = session;
    this.projectId = projectId;
    this.document = saved.document;
    this.revision = saved.revision;
    this.commands = 0;
  }

  async command(command) {
    const result = await this.session.request("/authoring/command", "POST", { document: this.document, command });
    this.document = result.document;
    this.commands += 1;
    await this.save();
    return result;
  }

  /** A visual command, sent as the card menus send it (app.js applyBrowserCommand with the sequence version). */
  async visual(command) {
    const row = this.row(command.blockId);
    const result = await this.session.request("/authoring/command", "POST", {
      document: this.document, command, expectedSequenceVersion: row.primaryVisualSequence.version,
    });
    this.document = result.document;
    this.commands += 1;
    await this.save();
    return result;
  }

  /** A Library placement: the host reads Research, returns the new document, and the page saves it. */
  async research(route, body) {
    const result = await this.session.request(`/authoring/${route}`, "POST", {
      timelineProjectId: this.projectId, document: this.document,
      expectedDocumentRevision: this.document.rowEditRevision ?? 0, ...body,
    });
    if (!result.document && Array.isArray(result.rowCommands)) {
      for (const command of result.rowCommands) await this.command(command);
      return result;
    }
    this.document = result.document;
    this.commands += 1;
    await this.save();
    return result;
  }

  async save() {
    const body = { expectedRevision: this.revision, clientMutationId: seedId("save", this.projectId, String(this.revision)), document: this.document };
    if (this.actor) {
      // A design person's own edit: their bearer and write session, as their own app would save it.
      const { bearer, writeSessionId } = this.actor;
      const response = await fetch(`${this.session.origin}/v1/projects/${this.projectId}/document`, { method: "PUT",
        headers: { Authorization: bearer, "Content-Type": "application/json" }, body: JSON.stringify({ ...body, writeSessionId }) });
      const text = await response.text();
      invariant(response.ok, `save as ${this.actor.key} → ${response.status}: ${text.slice(0, 400)}`);
      this.revision = JSON.parse(text).revision;
      return;
    }
    const receipt = await this.session.request(`/authoring/projects/${this.projectId}/document`, "PUT", body);
    this.revision = receipt.revision;
  }

  /** Run `work` as one of the design's people (null: the signed-in owner). */
  async as(person, work) {
    const previous = this.actor;
    this.actor = person;
    try {
      return await work();
    } finally {
      this.actor = previous;
    }
  }

  blocks() {
    return this.document.activeDraft.blocks;
  }

  /** The section a block sits in (null before the first heading). */
  sectionOf(index) {
    return this.blocks().slice(0, index).reverse().find((block) => block.type === "section")?.id ?? null;
  }

  gapBefore(rowId) {
    const blocks = this.blocks();
    const index = blocks.findIndex((block) => block.id === rowId);
    const before = blocks[index - 1];
    return { sectionId: this.sectionOf(index), afterRowId: before && before.type !== "section" ? before.id : null, beforeRowId: rowId };
  }

  gapAfter(rowId) {
    const blocks = this.blocks();
    const index = blocks.findIndex((block) => block.id === rowId);
    const after = blocks[index + 1];
    return { sectionId: this.sectionOf(index), afterRowId: rowId, beforeRowId: after && after.type !== "section" ? after.id : null };
  }

  row(id) {
    return this.blocks().find((block) => block.id === id);
  }

  /** A revisioned row edit (music cues), sent as rows-editor.js sends it. */
  async rowEdit(command) {
    const result = await this.session.request("/authoring/command", "POST", {
      document: this.document, command, expectedRowEditRevision: this.document.rowEditRevision ?? 0,
    });
    this.document = result.document;
    this.commands += 1;
    await this.save();
    return result;
  }

  /** Bind one placed Research clip to its verified cut, as the footage panel's Bind button does
   * (app.js researchMediaRequest "bind"). The host saves the binding itself. */
  async bind(owner) {
    const head = await this.session.request(`/authoring/projects/${this.projectId}/document`);
    await this.session.request("/authoring/research-media", "POST", { timelineProjectId: this.projectId, ...owner,
      expectedRevision: head.revision, expectedDigest: head.digest, expectedRowEditRevision: head.document.rowEditRevision ?? 0,
      action: "bind" });
    const saved = await this.session.request(`/authoring/projects/${this.projectId}/document`);
    this.document = saved.document;
    this.revision = saved.revision;
    this.commands += 1;
  }
}

async function writeScriptLayer(writer, seed, timed = null) {
  const plan = planScript(seed);
  const created = [];
  let previous = null;
  let heldSection = null;
  for (const entry of plan) {
    let words = typedWords(entry.row.words);
    if (!words) continue; // Wordless footage and still rows come from Research (later layer).
    if (timed?.heldRows.has(entry.key)) {
      // Added later by its author (F11). The section it opens is already there: it opens
      // above the next row, and the author's row goes in at the section's top.
      heldSection = entry.opensSection ?? heldSection;
      continue;
    }
    if (heldSection && !entry.opensSection) entry.opensSection = heldSection;
    heldSection = null;
    words = timed?.baselineText.get(entry.key) ?? words;
    const row = blankNarrationRow(entry.key);
    await writer.command({ kind: "create_row", row, destination: previous ? writer.gapAfter(previous) : { sectionId: null, afterRowId: null, beforeRowId: null } });
    await writer.command({ kind: "edit_narration_text", rowId: row.id, startOffset: 0, endOffset: 0, insertedText: words, editId: seedId("edit", entry.key) });
    created.push({ ...entry, rowId: row.id });
    previous = row.id;
  }
  // On Camera framing is the row's base passage choice (the card's Wide/Tight menu); omitted means wide.
  for (const entry of created) {
    const first = entry.row.visuals?.[0];
    if (first?.kind !== "oc" || first.frame !== "tight") continue;
    const base = writer.row(entry.rowId).primaryVisualSequence.slots[0];
    await writer.visual({ kind: "set_on_camera_framing", blockId: entry.rowId, slotId: base.id, framing: "tight" });
  }
  // Sections open before their first row. A divider cannot sit at the very top, so the
  // first heading goes under row 1 and row 1 then moves below it, as a writer would.
  for (const entry of created.filter((item) => item.opensSection)) {
    const title = seed.script.sections.find((section) => section.id === entry.opensSection)?.title;
    invariant(title, `section ${entry.opensSection} has no title`);
    const sectionId = seedId("section", entry.opensSection);
    const gap = writer.gapBefore(entry.rowId);
    if (gap.afterRowId) {
      await writer.command({ kind: "create_section", sectionId, title, destination: gap });
      continue;
    }
    const next = writer.gapAfter(entry.rowId);
    invariant(next.beforeRowId, `section ${entry.opensSection} needs a row after ${entry.key}`);
    await writer.command({ kind: "create_section", sectionId, title, destination: next });
    await writer.command({ kind: "move_rows", rowIds: [entry.rowId],
      destination: { sectionId, afterRowId: null, beforeRowId: next.beforeRowId } });
  }
  const deleted = created.filter((entry) => entry.deletedBy);
  // With the timed path, the deletion is Dana's own edit (contribution x3).
  if (!timed) for (const entry of deleted) await writer.command({ kind: "delete_rows", rowIds: [entry.rowId] });
  return { created, deleted };
}

/** The words a visual covers: from its cue to the word before the next visual on the row. */
export function wordRange(row, visuals, index) {
  const start = visuals[index].cue ?? 0;
  const next = visuals.slice(index + 1).find((visual) => !visual.overlay && visual.level === visuals[index].level && visual.cue !== null && visual.cue !== undefined);
  // outAt is inclusive; a following cue or row length is exclusive.
  const end = visuals[index].outAt ?? ((next?.cue ?? row.tokens.length) - 1);
  invariant(row.tokens[start], `row has ${row.tokens.length} words; a visual starts at word ${start}`);
  return { startTokenId: row.tokens[start].id, endTokenId: row.tokens[Math.min(end, row.tokens.length - 1)].id };
}

/** An overlay's last word: the design's outAt is inclusive (r36 draws n│ after words[outAt]). */
export function overlayLastToken(row, visual) {
  return row.tokens[Math.min(visual.outAt ?? row.tokens.length - 1, row.tokens.length - 1)];
}

function placementOn(row, range) {
  return { kind: "selected_words", rowId: row.id, expectedRowVersion: row.version,
    expectedSequenceVersion: row.primaryVisualSequence.version, ...range };
}

/** Place the Library in the script: stills on their words, footage rows, the row-1 cutaway. */
async function writePlacementLayer(writer, seed, script, research, skip = () => false) {
  const placed = { stills: 0, clips: 0 };
  const rowsByKey = new Map(script.created.map((entry) => [entry.key, entry.rowId]));
  let previous = null;
  for (const entry of planScript(seed)) {
    if (entry.deletedBy) continue;
    const words = typedWords(entry.row.words);
    if (!words) {
      const visual = entry.row.visuals[0];
      if (visual.kind === "clip") {
        const key = seed.library.footage.find((clip) => clip.title === visual.title || clip.key === entry.key)?.key;
        const clip = research.clips[key];
        invariant(clip, `no logged clip for wordless row ${entry.key}`);
        await writer.research("research-insert", { researchProjectId: research.projectId, clipId: clip.id, clipVersion: clip.version,
          placement: { kind: "gap", destination: previous ? writer.gapAfter(previous) : { sectionId: null, afterRowId: null, beforeRowId: null } } });
        const added = writer.blocks().find((block) => block.type === "visual_only" && !rowsByKey.has(`id:${block.id}`) &&
          ![...rowsByKey.values()].includes(block.id));
        invariant(added, `footage row ${entry.key} was not added`);
        rowsByKey.set(entry.key, added.id);
        placed.clips += 1;
      } else {
        const row = blankNarrationRow(entry.key);
        await writer.command({ kind: "create_row", row, destination: writer.gapAfter(previous) });
        const still = research.stills[visual.customText];
        invariant(still, `no still named ${visual.customText}`);
        // A Library still needs a narrated row; the writer places it waiting on the row above and
        // drags it onto the empty row, where it is simply that row's picture (D146).
        const host = writer.row(previous);
        invariant(host?.type === "narration" && host.tokens.length, `wordless still row ${entry.key} needs narration above it`);
        const before = new Set((host.unattachedVisuals ?? []).map((visual) => visual.slotId));
        await writer.research("research-still-insert", { researchProjectId: research.projectId, itemId: still.id, itemVersion: still.version,
          placement: { kind: "unattached", rowId: host.id, expectedRowVersion: host.version, expectedSequenceVersion: host.primaryVisualSequence.version } });
        const waiting = writer.row(host.id).unattachedVisuals.find((visual) => !before.has(visual.slotId));
        await writer.visual({ kind: "move_visual_to_row", blockId: host.id, slotId: waiting.slotId, destinationBlockId: row.id });
        rowsByKey.set(entry.key, row.id);
        placed.stills = (placed.stills ?? 0) + 1;
      }
      previous = rowsByKey.get(entry.key);
      continue;
    }
    const rowId = rowsByKey.get(entry.key);
    if (!rowId) continue; // A row its author adds later (F11).
    const visuals = entry.row.visuals;
    for (const [index, visual] of visuals.entries()) {
      if (skip(entry.key, visual)) continue;
      await placeNarratedVisual(writer, entry.key, rowId, visuals, index, research, placed);
    }
    previous = rowId;
  }
  return { placed, rows: Object.fromEntries(rowsByKey) };
}

/** One card on a narrated row, through the Library placement routes (or a Still Image with no picture). */
async function placeNarratedVisual(writer, rowKey, rowId, visuals, index, research, placed = {}) {
  const visual = visuals[index];
  const entry = { key: rowKey };
  const row = writer.row(rowId);
  if (visual.kind === "still" && !research.stills[visual.customText]) {
    // The design draws this card with no picture (no tile in SRT_TILE): a Still Image
    // with nothing chosen yet.
    const range = wordRange(row, visuals, index);
    const slotId = seedId("slot", entry.key, String(index));
    await writer.visual({ kind: "add_visual_on_selection", blockId: rowId, slotId, payloadId: seedId("payload", entry.key, String(index)),
      ...range, visualType: "need_to_find" });
    // Named for the still it waits for, then made a Still Image with no picture (#1131): the
    // card keeps that name and waits for an image to be chosen.
    await writer.visual({ kind: "change_visual_type", blockId: rowId, slotId, to: { type: "need_to_find", description: visual.customText } });
    await writer.visual({ kind: "change_visual_type", blockId: rowId, slotId, to: { type: "still_image" } });
    placed.pictureless = (placed.pictureless ?? 0) + 1;
  } else if (visual.kind === "still") {
    const still = research.stills[visual.customText];
    await writer.research("research-still-insert", { researchProjectId: research.projectId, itemId: still.id, itemVersion: still.version,
      placement: placementOn(row, wordRange(row, visuals, index)) });
    placed.stills = (placed.stills ?? 0) + 1;
  } else if (visual.kind === "clip") {
    const clip = research.clips[visual.img];
    invariant(clip, `no logged clip ${visual.img}`);
    await writer.research("research-insert", { researchProjectId: research.projectId, clipId: clip.id, clipVersion: clip.version,
      placement: placementOn(row, wordRange(row, visuals, index)) });
    placed.clips = (placed.clips ?? 0) + 1;
  }
}

/** The graphic layer: the design's Lower third on c3, placed as the Place graphic dialog places it. */
async function writeGraphicLayer(writer, seed, rowsByKey) {
  const schema = await writer.session.page.evaluate(async () => (await import("/ev24-lower-third-schema.js")).default);
  let placed = 0;
  for (const entry of seed.script.rows) {
    for (const visual of entry.visuals.filter((item) => item.overlay && item.kind === "graphic")) {
      const row = writer.row(rowsByKey[entry.id]);
      invariant(row?.tokens.length, `graphic row ${entry.id} needs narration`);
      const last = overlayLastToken(row, visual);
      const anchor = (token, affinity) => ({ blockId: row.id, tokenId: token.id, affinity, anchorVersion: row.version, quotedWord: token.value });
      // The design's card is a generic "Lower third"; the app's one template is EV24. Country
      // "otis" needs no year, and no line is overridden, so the template writes its own text.
      const values = { country: schema.values.if.properties.country.const, badgeOverrideAssetId: null };
      for (const key of Object.keys(schema.values.properties)) if (!(key in values) && key !== "year") values[key] = null;
      const event = { id: seedId("lower-third", entry.id, visual.id), version: 1,
        timing: { kind: "timed", start: { kind: "word", anchor: anchor(row.tokens[visual.cue ?? 0], "before") },
          end: { kind: "audible_word_end", anchor: anchor(last, "after") } },
        lowerThird: { templateRevision: schema.revision, values },
        payload: { kind: "visual", payloadId: seedId("payload", entry.id, visual.id), pictureKind: "graphic", sourceUsage: null,
          audioPolicy: "mute", framingPolicy: "contain",
          source: { kind: "graphic_revision", graphicId: "5580321e-660b-4e31-aabc-a922a940055d",
            revisionId: "7abb4e07-a3c6-472f-993e-6b752a862385" } } };
      await writer.command({ kind: "edit_row", rowId: row.id, row: { ...row, overlayEvents: [...row.overlayEvents, event] } });
      placed += 1;
    }
  }
  return placed;
}

/** The Stash: two sections, five notes, the clip attached to sn2 and the two clip cards (plan 8.1). */
/** Every Research clip occurrence in the active script: narrated cards by payload, wordless rows by row. */
export function clipOccurrences(document) {
  const found = [];
  for (const block of document.activeDraft.blocks) {
    if (block.type === "visual_only" && block.researchClip) {
      found.push({ owner: { clipRowId: block.id }, pin: block.researchClip, bound: Boolean(block.frameBinding) });
    }
    if (block.type !== "narration") continue;
    for (const slot of block.primaryVisualSequence?.slots ?? []) {
      if (slot.kind !== "content" || !slot.payload.researchClip) continue;
      found.push({ owner: { payloadId: slot.payload.payloadId }, pin: slot.payload.researchClip, bound: Boolean(slot.payload.frameBinding) });
    }
  }
  return found;
}

/** Footage: each logged clip's stand-in cut goes where Research's exporter puts it, then the
 * research-media worker verifies and binds it (frame binding is real; only the pixels stand in). */
async function bindFootage(writer, library, standinDirectory, exportRoot) {
  const sources = new Map([...Object.values(library.clips), ...Object.values(library.stashClips)]
    .map((clip) => [clip.id, clip.sourceFile]));
  const cut = new Set();
  let bound = 0;
  for (const { owner, pin, bound: already } of clipOccurrences(writer.document)) {
    if (already) continue;
    if (!cut.has(pin.clipId)) {
      invariant(sources.has(pin.clipId), `no stand-in source for Research clip ${pin.clipId}`);
      await makeCutPackage(standinDirectory, sources.get(pin.clipId), pin, exportRoot);
      cut.add(pin.clipId);
    }
    await writer.bind(owner).catch((error) => {
      throw new Error(`binding ${JSON.stringify(owner)} (clip ${pin.clipId}, ${sources.get(pin.clipId)}): ${error.message}`);
    });
    bound += 1;
  }
  return bound;
}

/** Music: the design's tracks enter Research's Library; the one bed (plan 8.1: across s16-s18)
 * is an ordinary music cue: Music menu choice on the first row, then its end bracket. */
export function musicBedSpecs(seed, { audioVisualOnly = false } = {}) {
  const [first, , last] = seed.script.music.bedRows;
  const beds = [{ key: "M1", title: seed.script.music.cues.M1.title, first, last }];
  if (audioVisualOnly) beds.push({ key: "Z23-visual-only", title: "Pier Morning Strings", first: "s02", last: "s03" });
  return beds;
}

export async function writeMusicLayer(writer, seed, api, researchProjectId, rowsByKey, options) {
  const base = `/api/projects/${researchProjectId}`;
  const items = {};
  for (const track of musicStandins(seed, options)) {
    const source = await api.call("alex", `${base}/audio/from-url`, { body: { title: track.title, role: "music",
      idempotencyKey: `df03:music:${track.title}`, url: `https://standin.invalid/music/${encodeURIComponent(track.file)}` } });
    items[track.title] = await api.call("alex", `${base}/items`, { body: { kind: "audio", sourceId: source.id,
      idempotencyKey: `df03:music-item:${track.title}`, content: { title: track.title, role: "music", startMs: 0, endMs: track.seconds * 1000 } } });
  }
  const beds = musicBedSpecs(seed, options);
  for (const { key, title, first, last } of beds) {
    const menu = await writer.session.request(`/authoring/research/${writer.projectId}/projects/${researchProjectId}/music?offset=0`);
    const choice = menu.music.find((entry) => entry.selection.itemId === items[title].id);
    invariant(choice?.status === "candidate", `the Music menu does not offer ${title} (${choice?.status ?? "absent"})`);
    const cueId = seedId("music-cue", key);
    const startRow = writer.row(rowsByKey[first]);
    await writer.rowEdit({ kind: "create_row_audio_span", cueId, rowId: startRow.id, expectedRowVersion: startRow.version,
      selection: choice.selection });
    await writer.rowEdit({ kind: "move_music_cue_endpoint", cueId, endpoint: "timelineOut",
      point: { kind: "row_edge", blockId: rowsByKey[last], edge: "end" }, expectedRevision: writer.document.rowEditRevision ?? 0 });
  }
  // The design's 2.5 s trim and 2 s fade use the cue settings commands, which need prepared
  // timeline inputs (a build) that the test host does not have: not entered.
  return { tracks: Object.keys(items).length, beds: beds.length };
}

async function writeStashLayer(writer, seed, research, held = new Set()) {
  const ids = {};
  for (const section of seed.stash.sections) {
    ids[section.id] = seedId("stash-section", section.id);
    await writer.command({ kind: "create_stash_section", sectionId: ids[section.id], title: section.title });
  }
  const outline = () => writer.document.stashOutline ?? [];
  const lastChild = (sectionId, parentRowId) => outline().filter((item) => item.sectionId === sectionId && item.parentRowId === parentRowId).at(-1)?.rowId ?? null;
  const clipIn = (key) => {
    const clip = research.stashClips[key];
    invariant(clip, `no logged clip ${key} for the Stash`);
    return { researchProjectId: research.stashProjectId, clipId: clip.id, clipVersion: clip.version };
  };
  for (const item of seed.stash.items) {
    if (held.has(item.id)) continue; // Added later by its author (F11).
    const sectionId = item.sec ? ids[item.sec] : null;
    const parentRowId = item.par ? ids[item.par] : null;
    if (item.clip) {
      const before = new Set(outline().map((entry) => entry.rowId));
      await writer.research("research-insert", { ...clipIn(item.clip.key), placement: { kind: "stash", sectionId, noteRowId: null, replace: false } });
      ids[item.id] = outline().find((entry) => !before.has(entry.rowId))?.rowId;
      invariant(ids[item.id], `Stash clip ${item.id} was not added`);
      continue;
    }
    const row = blankNarrationRow(`stash:${item.id}`);
    row.text = item.note;
    const words = [...item.note.matchAll(/[^\s[\]]+/gu)];
    row.tokens = words.map((match, index) => ({ id: seedId("token", item.id, String(index)), value: match[0],
      startOffset: match.index, endOffset: match.index + match[0].length }));
    await writer.command({ kind: "create_stash_note", bundleId: seedId("stash-bundle", item.id), row,
      sectionId, parentRowId, afterRowId: lastChild(sectionId, parentRowId) });
    ids[item.id] = row.id;
    if (item.foot) {
      await writer.research("research-insert", { ...clipIn(item.foot.key), placement: { kind: "stash", sectionId, noteRowId: row.id, replace: false } });
    }
    if (item.done) await writer.command({ kind: "set_stash_completion", rowId: row.id, completed: true });
  }
  // Library clips land at the top of their section; the outline puts each where the design shows it.
  const wanted = seed.stash.items.filter((item) => !held.has(item.id)).map((item) => outline().find((entry) => entry.rowId === ids[item.id]))
    .filter(Boolean).map((entry) => {
      const item = seed.stash.items.find((candidate) => ids[candidate.id] === entry.rowId);
      return { ...entry, sectionId: item.sec ? ids[item.sec] : null, parentRowId: item.par ? ids[item.par] : null };
    });
  const rest = outline().filter((entry) => !wanted.some((item) => item.rowId === entry.rowId));
  const entries = [...wanted, ...rest].map(({ rowId, kind, parentRowId, sectionId }) => ({ rowId, kind, parentRowId, sectionId }));
  if (JSON.stringify(entries) !== JSON.stringify(outline().map(({ rowId, kind, parentRowId, sectionId }) => ({ rowId, kind, parentRowId, sectionId })))) {
    await writer.command({ kind: "set_stash_outline", entries });
  }
  return ids;
}

/** People and comments: the four members join the project through the ordinary members route,
 * and each thread, reply and resolve goes through the ordinary comment API as its author. */
async function addMembers(writer, seed, people) {
  for (const key of Object.keys(seed.people.members)) {
    invariant(people[key], `the host has no account for ${key}`);
    if ((await writer.session.request(`/authoring/projects/${writer.projectId}/members`)).members.some((member) => member.actorId === people[key].actorId)) continue;
    await writer.session.request(`/authoring/projects/${writer.projectId}/members/${people[key].actorId}`, "PATCH", { role: MEMBER_ROLE });
  }
}

/** Each thread, reply and resolve goes through the ordinary comment API as its author. */
async function writePeopleAndComments(writer, seed, people, rowsByKey, clock = null) {
  const { session, projectId } = writer;
  await addMembers(writer, seed, people);
  const base = `${session.origin}/v1/projects/${projectId}/comments`;
  // Resolving is an edit: like the app, the resolver writes inside their own write session.
  const writeSessions = {};
  const writeSession = async (who) => {
    if (writeSessions[who]) return writeSessions[who];
    const response = await fetch(`${session.origin}/v1/projects/${projectId}/write-session`, { method: "POST",
      headers: { Authorization: people[who].bearer, "Content-Type": "application/json" }, body: "{}" });
    invariant(response.ok, `no write session for ${who} (${response.status})`);
    writeSessions[who] = (await response.json()).writeSessionId;
    return writeSessions[who];
  };
  const call = async (who, pathname = "", body, writeSessionId) => {
    const response = await fetch(`${base}${pathname}`, { method: body ? "POST" : "GET",
      headers: { Authorization: people[who].bearer, ...(body ? { "Content-Type": "application/json" } : {}),
        ...(writeSessionId ? { "X-VERA-Write-Session": writeSessionId } : {}) },
      body: body && JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`comments ${pathname || "read"} as ${who} → ${response.status}: ${text.slice(0, 400)}`);
    return JSON.parse(text);
  };
  let revision = (await call("mira")).commentRevision;
  const send = async (who, operation) => {
    const edit = operation.kind === "resolve" ? await writeSession(who) : undefined;
    const result = await call(who, "/operations", { expectedCommentRevision: revision, clientMutationId: seedId("comment-op", projectId, String(revision)), operation }, edit);
    revision = result.commentRevision;
  };
  const anchorFor = (thread) => {
    const row = writer.row(rowsByKey[thread.rowId]);
    invariant(row, `comment ${thread.id} has no row ${thread.rowId}`);
    if (thread.kind === "row") return { kind: "block", blockId: row.id };
    if (thread.kind === "gap") return { kind: "between_blocks", afterBlockId: row.id, beforeBlockId: rowsByKey[thread.nextId] };
    if (thread.kind === "card") {
      const index = seed.script.rows.find((item) => item.id === thread.rowId).visuals.findIndex((visual) => visual.id === thread.slotId);
      const cardId = row.type === "visual_only" ? (index === 0 ? row.payload.payloadId : row.additionalVisuals[index - 1].payload.payloadId)
        : row.primaryVisualSequence.slots.filter((slot) => slot.kind === "content")[index].id;
      return { kind: "card", blockId: row.id, cardId };
    }
    const start = row.text.indexOf(typedWords(thread.quote));
    invariant(start >= 0, `comment ${thread.id}: the quote is not in row ${thread.rowId}`);
    const end = start + typedWords(thread.quote).length;
    const covered = row.tokens.filter((token) => token.endOffset > start && token.startOffset < end);
    return { kind: "text", blockId: row.id, startTokenId: covered[0].id, endTokenId: covered.at(-1).id };
  };
  const mentions = (body) => [...new Set([...body.matchAll(/@([a-z]+)/gu)].map((match) => people[match[1]]?.actorId).filter(Boolean))];
  for (const thread of seed.comments.threads) {
    const threadId = seedId("comment-thread", thread.id);
    for (const [index, message] of thread.msgs.filter((item) => !item.sys).entries()) {
      if (clock) await clock(commentTime(seed, thread, message));
      const fields = { threadId, messageId: seedId("comment-message", thread.id, String(index)), body: message.b, mentionActorIds: mentions(message.b) };
      const anchor = index === 0 ? anchorFor(thread) : null;
      // The capture the composer sends: the saved revision the selection was made on.
      await send(message.a, anchor ? { kind: "create", ...fields, anchor,
        anchorCapture: { projectId, documentRevision: writer.revision, anchor } } : { kind: "reply", ...fields });
    }
    if (thread.resolved) {
      if (clock) await clock(commentTime(seed, thread, thread.resolved));
      await send(thread.resolved.a, { kind: "resolve", threadId });
    }
  }
  return { threads: seed.comments.threads.length, revision };
}

/* ---------- The test-only timed path (plan flag F11) ---------- */

/** The owner's baseline time: before every design event and comment. */
export const BASELINE_TIME = "2026-10-21T09:00:00.000Z";
const WEEKDAY_DATES = { Thu: "2026-10-22", Fri: "2026-10-23", Sat: "2026-10-24", Sun: "2026-10-25",
  Mon: "2026-10-26", Tue: "2026-10-27", Wed: "2026-10-28" };
const iso = (local) => new Date(`${local.length === 16 ? `${local}:00` : local}${local.endsWith("Z") ? "" : "Z"}`).toISOString();

/**
 * The design writes comment times as a weekday and clock time ("Tue 09:02"), and contribution
 * times in full. Comment weekdays are the seven days before Mira's last visit (Thu 22 to Wed 28
 * October), which keeps every thread's messages in order. Jonah's reply on d9 is contribution x6,
 * so it takes x6's time.
 */
export function commentTime(seed, thread, message) {
  const reply = seed.contributions.events.find((event) => event.kind === "reply" && event.disc === thread.id && event.who === message.a);
  if (reply && thread.msgs.indexOf(message) > 0) return iso(reply.at);
  const [day, time] = String(message.t).split(" ");
  invariant(WEEKDAY_DATES[day] && /^\d{2}:\d{2}$/u.test(time ?? ""), `comment ${thread.id}: no time in ${message.t}`);
  return iso(`${WEEKDAY_DATES[day]}T${time}`);
}

/** The design's contributions shown on the page (the late one arrives after it loads). */
export function timedEvents(seed) {
  return [...seed.contributions.events].sort((a, b) => iso(a.at).localeCompare(iso(b.at)));
}

/** What the owner's baseline leaves out, for the design's people to add at their own times. */
export function timedPlan(seed) {
  const events = timedEvents(seed);
  const heldRows = new Set(events.filter((event) => event.kind === "rowAdd").map((event) => event.row));
  const baselineText = new Map();
  for (const event of events.filter((item) => item.kind === "words" && !item.removed)) {
    const row = seed.script.rows.find((item) => item.id === event.row);
    const words = typedWords(row.words);
    invariant(words.includes(`${event.phrase} `), `contribution ${event.id}: "${event.phrase}" is not in ${event.row}`);
    baselineText.set(event.row, words.replace(`${event.phrase} `, ""));
  }
  return { events, heldRows, baselineText,
    heldVisuals: new Set(events.filter((event) => event.kind === "visual").map((event) => `${event.row}:${event.slot}`)),
    heldStash: new Set(events.filter((event) => event.kind === "stash").map((event) => event.item)) };
}

async function openWriteSession(origin, projectId, person) {
  const response = await fetch(`${origin}/v1/projects/${projectId}/write-session`, { method: "POST",
    headers: { Authorization: person.bearer, "Content-Type": "application/json" }, body: "{}" });
  invariant(response.ok, `no write session (${response.status})`);
  return (await response.json()).writeSessionId;
}

/** Each design contribution, made by its author in their own write session at its own time. */
async function writeTimedEvents(writer, seed, research, people, clock, rowsByKey, timed) {
  const actors = {};
  const as = async (who, work) => {
    actors[who] ??= { key: who, bearer: people[who].bearer, writeSessionId: await openWriteSession(writer.session.origin, writer.projectId, people[who]) };
    return await writer.as(actors[who], work);
  };
  const rows = seed.script.rows;
  const replace = async (rowKey, from, to, editId) => {
    const row = writer.row(rowsByKey[rowKey]);
    const at = row.text.indexOf(from);
    invariant(at >= 0, `"${from}" is not in ${rowKey}`);
    await writer.command({ kind: "edit_narration_text", rowId: row.id, startOffset: at, endOffset: at + from.length, insertedText: to, editId });
  };
  const made = [];
  for (const event of timed.events) {
    await clock(iso(event.at));
    if (event.kind === "words" && !event.removed) {
      // An insertion: the phrase goes back where the design has it.
      const words = typedWords(rows.find((row) => row.id === event.row).words);
      const at = words.indexOf(`${event.phrase} `);
      await as(event.who, () => writer.command({ kind: "edit_narration_text", rowId: rowsByKey[event.row], startOffset: at, endOffset: at,
        insertedText: `${event.phrase} `, editId: seedId("event", event.id) }));
    } else if (event.kind === "words") {
      await as(event.who, () => replace(event.row, event.removed, event.phrase, seedId("event", event.id)));
    } else if (event.kind === "rowAdd") {
      // Dana's row as she typed it, before Jonah's and Mira's rewrites of its phrase.
      const index = rows.findIndex((row) => row.id === event.row);
      const later = timed.events.filter((item) => item.row === event.row && item.kind === "words");
      let words = typedWords(rows[index].words);
      for (const edit of [...later].reverse()) words = words.replace(edit.phrase, edit.removed);
      const row = blankNarrationRow(event.row);
      await as(event.who, async () => {
        const opens = rows[index].section;
        await writer.command({ kind: "create_row", row, destination: opens
          ? { sectionId: seedId("section", opens), afterRowId: null, beforeRowId: rowsByKey[rows[index + 1].id] }
          : writer.gapAfter(rowsByKey[rows[index - 1].id]) });
        await writer.command({ kind: "edit_narration_text", rowId: row.id, startOffset: 0, endOffset: 0, insertedText: words, editId: seedId("event", event.id) });
      });
      rowsByKey[event.row] = row.id;
    } else if (event.kind === "rowDel") {
      await as(event.who, () => writer.command({ kind: "delete_rows", rowIds: [seedId("row", "s07")] }));
    } else if (event.kind === "visual") {
      const visuals = rows.find((row) => row.id === event.row).visuals;
      const index = visuals.findIndex((visual) => visual.id.endsWith(event.slot));
      invariant(index >= 0, `contribution ${event.id}: no visual ${event.slot} on ${event.row}`);
      await as(event.who, () => placeNarratedVisual(writer, event.row, rowsByKey[event.row], visuals, index, research));
    } else if (event.kind === "stash") {
      const item = seed.stash.items.find((candidate) => candidate.id === event.item);
      const row = blankNarrationRow(`stash:${item.id}`);
      row.text = item.note;
      row.tokens = [...item.note.matchAll(/[^\s[\]]+/gu)].map((match, index) => ({ id: seedId("token", item.id, String(index)),
        value: match[0], startOffset: match.index, endOffset: match.index + match[0].length }));
      await as(event.who, () => writer.command({ kind: "create_stash_note", bundleId: seedId("stash-bundle", item.id), row,
        sectionId: null, parentRowId: null, afterRowId: null }));
    } else if (event.kind === "reply") {
      continue; // A comment reply: the comment layer posts it at this time.
    } else {
      throw new Error(`contribution ${event.id}: no seed step for ${event.kind}`);
    }
    made.push(event.id);
  }
  return made;
}

// Two real immutable checkpoints, with the actual synthetic members as authors.
export async function seedHistoryCheckpoints(session, projectId, people, fetchRequest = fetch) {
  const project = "/authoring/projects/" + projectId;
  const base = session.origin + "/v1/projects/" + projectId + "/checkpoints";
  const head = await session.request(project + "/document");
  invariant(head.revision >= 2, "History checkpoint seed needs two saved predecessors");
  const post = async (actor, suffix, body) => {
    const response = await fetchRequest(base + suffix, { method: "POST",
      headers: { Authorization: actor.bearer, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    invariant(response.status === 201, "checkpoint seed POST failed (" + response.status + ")");
    return await response.json();
  };
  const ids = [seedId("history-checkpoint-a", projectId), seedId("history-checkpoint-b", projectId)].sort().reverse();
  const create = async (actor, index, name) => {
    const sourceRevision = head.revision - index - 1;
    const source = await session.request(project + "/history/" + sourceRevision);
    const checkpointId = ids[index];
    const created = await post(actor, "", { checkpointId, name, sourceRevision,
      clientMutationId: seedId("history-checkpoint-create", projectId, checkpointId) });
    invariant(created.checkpointId === checkpointId && created.projectId === projectId &&
      created.sourceRevision === sourceRevision && created.sourceDigest === source.digest &&
      source.attribution.digest === source.digest && created.duplicateDelivery === false &&
      JSON.stringify(created.document) === JSON.stringify(source.document) &&
      created.documentId === head.document.id && created.createdBy === actor.actorId &&
      created.name === name && created.approval === null, "invalid checkpoint creation receipt");
    return created;
  };
  // Create the pending cut last so it sorts first by timestamp or by ID on a tie.
  const approved = await create(people.dana, 1, "Approved review cut");
  const pending = await create(people.jonah, 0, "Cut for Dana");
  // The canonical people are Editors. Dana must actually be Producer to approve;
  // temporarily grant this synthetic account the role and restore the inventory.
  const memberPath = project + "/members/" + people.dana.actorId;
  const roster = await session.request(project + "/members");
  invariant(roster.members.find(member => member.actorId === people.dana.actorId)?.role === MEMBER_ROLE,
    "unexpected Dana fixture role");
  await session.request(memberPath, "PATCH", { role: "producer" });
  try {
    const receipt = await post(people.dana, "/" + approved.checkpointId + "/approve", {
      clientMutationId: seedId("history-checkpoint-approve", projectId, approved.checkpointId),
    });
    invariant(receipt.projectId === projectId && receipt.checkpointId === approved.checkpointId &&
      receipt.approvedBy === people.dana.actorId && receipt.duplicateDelivery === false, "invalid approval receipt");
  } finally {
    await session.request(memberPath, "PATCH", { role: MEMBER_ROLE });
  }
  const restoredRoster = await session.request(project + "/members");
  invariant(restoredRoster.members.find(member => member.actorId === people.dana.actorId)?.role === MEMBER_ROLE,
    "Dana fixture role was not restored");
  const list = await session.request(project + "/checkpoints?limit=20");
  invariant(list.projectId === projectId && list.nextBeforeCheckpointId === null && list.checkpoints.length === 2,
    "expected two saved checkpoints");
  for (const [index, row] of list.checkpoints.entries()) {
    const original = [pending, approved][index];
    invariant(row.checkpointId === original.checkpointId && row.sourceDigest === original.sourceDigest &&
      row.sourceRevision === original.sourceRevision && row.createdBy === original.createdBy &&
      (index === 0 ? row.approval === null : row.approval?.approvedBy === people.dana.actorId), "checkpoint readback mismatch");
  }
  const after = await session.request(project + "/document");
  invariant(JSON.stringify(after) === JSON.stringify(head), "checkpoint seed changed saved head");
  return list.checkpoints.map(({ checkpointId, sourceRevision, sourceDigest, createdBy, approval }) =>
    ({ checkpointId, sourceRevision, sourceDigest, createdBy, approval }));
}

export async function startHost(env = {}) {
  // The people's bearers come back through a private 0600 file, never through stdout.
  const secrets = env.VERA_FIDELITY_PEOPLE ? await mkdtemp(path.join(os.tmpdir(), "vera-df03-people-")) : null;
  if (secrets) env = { ...env, VERA_FIDELITY_PEOPLE_FILE: path.join(secrets, "people.json") };
  if (secrets) env.VERA_FIDELITY_ACCOUNT_FILE = path.join(secrets, "account.json");
  if (secrets && env.VERA_FIDELITY_VIEWER === "1") env.VERA_FIDELITY_VIEWER_FILE = path.join(secrets, "viewer.json");
  if (secrets && env.VERA_FIDELITY_EDITOR === "1") env.VERA_FIDELITY_EDITOR_FILE = path.join(secrets, "editor.json");
  if (secrets && env.VERA_FIDELITY_RESEARCHER === "1") env.VERA_FIDELITY_RESEARCHER_FILE = path.join(secrets, "researcher.json");
  const child = spawn(process.execPath, ["--import", "tsx", "packages/project-service-host/test/fidelity-app-host.ts"], {
    cwd: ROOT, stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ...env },
  });
  const lines = readline.createInterface({ input: child.stdout });
  const exited = new Promise(resolve => {
    child.once("close", resolve);
  });
  const stop = async () => { child.stdin.end(); await exited; };
  let ready, people;
  try {
    ready = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`the fidelity host exited (${code})`)));
      lines.on("line", (line) => {
        if (line.startsWith("FIDELITY_APP_READY ")) {
          try { resolve(JSON.parse(line.slice("FIDELITY_APP_READY ".length))); }
          catch { reject(new Error("invalid fidelity host readiness receipt")); }
        }
      });
    });
    if (secrets) {
      ready.account = JSON.parse(await readFile(env.VERA_FIDELITY_ACCOUNT_FILE, "utf8"));
      people = JSON.parse(await readFile(env.VERA_FIDELITY_PEOPLE_FILE, "utf8"));
      if (env.VERA_FIDELITY_VIEWER_FILE) ready.viewer = JSON.parse(await readFile(env.VERA_FIDELITY_VIEWER_FILE, "utf8"));
      if (env.VERA_FIDELITY_EDITOR_FILE) ready.editor = JSON.parse(await readFile(env.VERA_FIDELITY_EDITOR_FILE, "utf8"));
      if (env.VERA_FIDELITY_RESEARCHER_FILE) ready.researcher = JSON.parse(await readFile(env.VERA_FIDELITY_RESEARCHER_FILE, "utf8"));
    }
  } catch (error) {
    await stop();
    throw error;
  } finally {
    if (secrets) await rm(secrets, { recursive: true, force: true });
  }
  // F11: set the host's fixture clock and wait until it answers.
  const clock = (at) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the host did not set its clock to ${at}`)), 10_000);
    const listen = (line) => {
      const failed = line.startsWith(`CLOCK_FAILED ${at} `);
      if (line !== `CLOCK_OK ${at}` && !failed) return;
      clearTimeout(timer);
      lines.off("line", listen);
      if (failed) reject(new Error(`the host could not set its clock to ${at}: ${line.slice(`CLOCK_FAILED ${at} `.length)}`));
      else resolve();
    };
    lines.on("line", listen);
    child.stdin.write(`CLOCK ${at}\n`);
  });
  return { ...ready, ...(people ? { people } : {}), clock, stop };
}

function option(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

// Use the normal authorized placement endpoint; no fabricated provenance or DOM.
export async function placeGazetteVariant(writer, library) {
  for (const key of ["Q-0031", "Q-0032"]) {
    const quote = library.quotes[key];
    invariant(quote, "Missing saved Gazette quote " + key);
    const last = writer.document.activeDraft.blocks.at(-1);
    invariant(last && last.type !== "section", "Gazette variant needs a populated final section");
    const result = await writer.research("research-quote-insert", {
      researchProjectId: library.projectId, quoteId: quote.id, quoteVersion: quote.version,
      placement: { kind: "gap", destination: writer.gapAfter(last.id) },
    });
    invariant(result.ok, "Gazette quote placement refused");
  }
}

export function quoteSeedProjectId(designId, run, variant = "default") {
  invariant(QUOTE_VARIANTS.includes(variant), "Unknown quote seed variant");
  return seedId("project", designId, run, ...(variant === "default" ? [] : [variant]));
}

// Never reuse the producer context or export the raw fixture cookie.
export async function accountStorage(browser, account) {
  const context = await browser.newContext();
  try {
    await context.addCookies([{ name: "qa_account", value: account.cookie,
      url: account.origin, httpOnly: true, sameSite: "Strict" }]);
    return { origin: account.origin, storageState: await context.storageState(),
      ...(account.actorId ? { actorId: account.actorId } : {}) };
  } finally { await context.close(); }
}

export async function main(argv, { afterSeed, viewer: wantViewer = false, editor: wantEditor = false, researcher: wantResearcher = false } = {}) {
  const seed = JSON.parse(await readFile(SEED_FILE, "utf8"));
  const useStandin = argv.includes("--research-standin");
  const variant = option(argv, "--quote-variant") ?? "default";
  invariant(QUOTE_VARIANTS.includes(variant), "Unknown quote seed variant");
  invariant(variant === "default" || (useStandin && argv.includes("--start-host") && argv.includes("--timed")),
    "Quote variants require an isolated timed stand-in host");
  let researchUrl = option(argv, "--research-url");
  invariant(!(useStandin && researchUrl), "Give --research-url or --research-standin, not both.");
  const mediaDirectory = option(argv, "--media");
  invariant(!(researchUrl || useStandin) || mediaDirectory, "Research needs --media <dir> (cut by design-seed-extract.mjs --media).");
  // The comments and people layers run as the test host's people accounts; an outside app has none.
  invariant(argv.includes("--start-host") || !(researchUrl || useStandin),
    "--origin cannot seed the comments and people layers: they need the test host's people accounts. " +
    "Use --start-host, or leave out Research to seed the script layer only.");
  const audioVisualOnly = argv.includes("--z23-audio-visual-only");
  invariant(!audioVisualOnly || (argv.includes("--start-host") && useStandin && option(argv, "--standins")
    && option(argv, "--run") && option(argv, "--run") !== "default"),
    "--z23-audio-visual-only requires an isolated named --start-host --research-standin --standins run.");
  const musicOptions = { audioVisualOnly };
  const timedRun = argv.includes("--timed");
  invariant(!timedRun || (argv.includes("--start-host") && (researchUrl || useStandin)),
    "--timed needs --start-host and Research (the test host's fixture clock).");
  const projectId = quoteSeedProjectId(seed.design.id, option(argv, "--run") ?? "default", variant);
  // Labelled stand-in footage and music (DF-82 replaces them with the Producer's files).
  const standinOption = option(argv, "--standins");
  const standinDirectory = standinOption ? path.resolve(standinOption) : null;
  if (standinDirectory) {
    invariant(mediaDirectory, "--standins needs --media <dir> (the design thumbnails)");
    // Generate them unless every one is already there (a stopped run can leave some out).
    const expected = [...footageStandins(seed).map((item) => path.join("footage", item.file)),
      ...musicStandins(seed, musicOptions).map((item) => path.join("music", item.file))];
    const present = await Promise.all(expected.map((file) => access(path.join(standinDirectory, file)).then(() => true, () => false)));
    if (!present.every(Boolean)) await makeStandins(seed, mediaDirectory, standinDirectory, musicOptions);
  }
  // Everything started from here on is stopped and removed in the finally, even when setup fails.
  let research = null;
  let work = null;
  let host = null;
  let browser = null;
  try {
    const standin = useStandin ? new ResearchStandin({ audioDirectory: standinDirectory && path.join(standinDirectory, "music") }) : null;
    research = standin ? await standin.listen() : null;
    if (research) researchUrl = research.url;
    // The research-media worker's project media root and Research export root (test host only).
    // The worker refuses cache paths through symlinks (macOS /var and /tmp are links).
    work = standinDirectory && argv.includes("--start-host") ?
      await realpath(await mkdtemp(path.join(os.tmpdir(), "vera-df03-media-"))) : null;
    const mediaEnv = work ? { VERA_RESEARCH_MEDIA_PROJECT: projectId, VERA_RESEARCH_MEDIA_ROOT: path.join(work, "media"),
      VERA_RESEARCH_EXPORT_ROOT: path.join(work, "exports"),
      VERA_RESEARCH_MEDIA_PYTHON: path.resolve(option(argv, "--python") ?? path.join(ROOT, ".venv/bin/python")) } : {};
    if (work) {
      await mkdir(mediaEnv.VERA_RESEARCH_MEDIA_ROOT);
      await mkdir(mediaEnv.VERA_RESEARCH_EXPORT_ROOT);
    }
    host = argv.includes("--start-host")
      ? await startHost({ VERA_FIDELITY_PEOPLE: Object.keys(seed.people.members).join(","),
        ...(timedRun ? { VERA_FIDELITY_CLOCK: "1", VERA_FIDELITY_HISTORY_PROJECT: projectId,
          VERA_FIDELITY_HISTORY_NAMES: JSON.stringify({ ...seed.people.members, owner: seed.people.signedIn.name }) } : {}), ...(wantViewer ? { VERA_FIDELITY_VIEWER: "1" } : {}),
        ...(wantEditor ? { VERA_FIDELITY_EDITOR: "1" } : {}), ...(wantResearcher ? { VERA_FIDELITY_RESEARCHER: "1" } : {}), ...mediaEnv,
        ...(researchUrl ? { VERA_RESEARCH_URL: researchUrl, VERA_RESEARCH_BEARER: researchBearer("alex") } : {}) })
      : null;
    const origin = host?.origin ?? option(argv, "--origin");
    const launchCode = host?.launchCode ?? option(argv, "--launch-code");
    invariant(origin && launchCode, "Give --origin and --launch-code, or --start-host.");
    const { chromium } = await import("playwright");
    browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(`${origin}/#launch=${launchCode}`);
    await page.waitForFunction(() => Boolean(localStorage.getItem("vera.authoring.sessionProof")), null, { timeout: 30_000 });
    const session = new AppSession(page, origin);
    const timed = timedRun ? timedPlan(seed) : null;
    const clock = timed ? host.clock : null;
    if (clock) await clock(BASELINE_TIME);
    const document = {
      schemaVersion: "script-document/v2", id: seedId("document", projectId), projectId, title: seed.script.title,
      activeDraft: { blocks: [], supportingItems: [] }, ideaOutline: [], extras: [],
      liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"0".repeat(64)}`,
    };
    await session.request("/authoring/projects", "POST", { projectId, title: seed.script.title, clientRequestId: seedId("create", projectId), document });
    const saved = await session.request(`/authoring/projects/${projectId}/document`);
    const writer = new ScriptWriter(session, projectId, saved);
    const script = await writeScriptLayer(writer, seed, timed);
    let library = null;
    let placements = null;
    if (researchUrl) {
      library = await seedResearch(new ResearchApi(researchUrl), seed, mediaDirectory, { standin, variant });
      const heldVisual = (key, visual) => Boolean(timed?.heldVisuals.has(`${key}:${String(visual.id).split("-").pop()}`));
      placements = await writePlacementLayer(writer, seed, script, library, heldVisual);
      placements.graphics = await writeGraphicLayer(writer, seed, placements.rows);
      placements.stash = await writeStashLayer(writer, seed, library, timed?.heldStash);
      if (timed) {
        await addMembers(writer, seed, host.people);
        placements.events = await writeTimedEvents(writer, seed, library, host.people, clock, placements.rows, timed);
        // The owner then places the cards on the rows the design's people added.
        const last = timed.events.at(-1);
        await clock(new Date(Date.parse(iso(last.at)) + 60_000).toISOString());
        for (const key of timed.heldRows) {
          const visuals = seed.script.rows.find((row) => row.id === key).visuals;
          for (const index of visuals.keys()) await placeNarratedVisual(writer, key, placements.rows[key], visuals, index, library, placements.placed);
        }
      }
      if (work) {
        placements.footage = await bindFootage(writer, library, standinDirectory, mediaEnv.VERA_RESEARCH_EXPORT_ROOT);
        // Binding turns a Research placeholder into a renamable clip. Save
        // the placement's design title separately from its source filename.
        for (const row of seed.script.rows) {
          const visual = row.visuals[0];
          if (row.words || visual?.kind !== "clip" || !visual.title) continue;
          const added = writer.row(placements.rows[row.id]);
          if (added.payload.displayName !== visual.title) {
            await writer.rowEdit({ kind: "rename_visual_placement", rowId: added.id,
              payloadId: added.payload.payloadId, name: visual.title });
          }
        }
        // Real Research imports music only from a public URL; the stand-in serves its own files.
        if (research) placements.music = await writeMusicLayer(writer, seed, new ResearchApi(researchUrl), library.projectId, placements.rows, musicOptions);
      }
      if (host?.people) placements.comments = await writePeopleAndComments(writer, seed, host.people, placements.rows, clock);
      if (clock) await clock("now");
      if (variant === "quote-gazette") await placeGazetteVariant(writer, library);
    }
    const historyCheckpoints = timed ? await seedHistoryCheckpoints(session, projectId, host.people) : null;
    const report = {
      ...(historyCheckpoints ? { historyCheckpoints } : {}),
      origin, projectId, revision: writer.revision, commands: writer.commands,
      ...(variant === "default" ? {} : { quoteVariant: variant }),
      rows: Object.fromEntries(script.created.map((entry) => [entry.key, entry.rowId])),
      deleted: script.deleted.map((entry) => entry.key),
      ...(library ? { research: library, placed: placements.placed, allRows: placements.rows } : {}),
    };
    // The inventory check reads everything back: the saved document, Research, the page.
    const savedBack = await session.request(`/authoring/projects/${projectId}/document`);
    let researchCounts = null;
    if (library) {
      const api = new ResearchApi(researchUrl);
      const base = `/api/projects/${library.projectId}`;
      const count = async (kind) => (await api.call("alex", `${base}/items?kind=${kind}&limit=100`, { method: "GET" }));
      const clipItems = await count("clip");
      // Source videos as Research reports them, not as the seed sent them.
      researchCounts = { clips: clipItems.length, videos: sourceVideos(clipItems),
        quotes: (await count("quote")).length, stills: (await count("still")).length };
    }
    await page.goto(`${origin}/classic?project=${projectId}`);
    await page.locator("[data-row-id]").first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2_000);
    let comments = null;
    let members = null;
    if (host?.people && placements?.comments) {
      const response = await fetch(`${origin}/v1/projects/${projectId}/comments`, { headers: { Authorization: host.people.mira.bearer } });
      invariant(response.ok, `the comments readback failed (${response.status})`);
      comments = await response.json();
      const keyOf = new Map(Object.entries(host.people).map(([key, person]) => [person.actorId, key]));
      members = (await session.request(`/authoring/projects/${projectId}/members`)).members
        .filter((member) => keyOf.has(member.actorId))
        .map((member) => ({ name: seed.people.members[keyOf.get(member.actorId)] ?? null, role: member.role }));
    }
    let timedEvidence = null;
    if (timed) {
      const revisions = [];
      for (let before = null; ;) {
        const query = `limit=100${before === null ? "" : `&beforeRevision=${before}`}`;
        const response = await fetch(`${origin}/v1/projects/${projectId}/history?${query}`, { headers: { Authorization: host.people.mira.bearer } });
        invariant(response.ok, `the History readback failed (${response.status})`);
        const page = await response.json();
        revisions.push(...page.revisions);
        if (page.nextBeforeRevision === null) break;
        before = page.nextBeforeRevision;
      }
      timedEvidence = { revisions, baseline: BASELINE_TIME,
        actors: Object.fromEntries(Object.entries(host.people).map(([key, person]) => [key, person.actorId])) };
    }
    const lines = await inventory({ seed, document: savedBack.document, research: researchCounts, page, comments, members,
      timed: timedEvidence, audioVisualOnly, rowKeys: placements ? Object.entries(placements.rows) : null });
    const shot = option(argv, "--screenshot");
    if (shot) await page.screenshot({ path: shot, fullPage: false });
    const inventoryOut = option(argv, "--inventory");
    if (inventoryOut) await writeFile(inventoryOut, `${inventoryMarkdown(lines)}\n`);
    report.inventory = lines;
    // Grant the opt-in Viewer through the enrolled producer, after the unchanged seed inventory.
    let account, viewer, editor;
    if (afterSeed && host?.account) account = await accountStorage(browser, host.account);
    if (afterSeed && wantViewer) {
      invariant(host?.viewer, "the seed needs a separate Viewer account");
      await session.request(`/authoring/projects/${projectId}/members/${host.viewer.actorId}`, "PATCH", { role: "viewer" });
      viewer = await accountStorage(browser, host.viewer);
    }
    // The Editor is one of the seed's own members, so opting in changes no membership.
    if (afterSeed && wantEditor) {
      invariant(host?.editor, "the seed needs a separate Editor account");
      editor = await accountStorage(browser, host.editor);
    }
    let researcher;
    if (afterSeed && wantResearcher) {
      invariant(host?.researcher, "the seed needs a separate Researcher account");
      await session.request(`/authoring/projects/${projectId}/members/${host.researcher.actorId}`, "PATCH", { role: "researcher" });
      researcher = await accountStorage(browser, host.researcher);
    }
    if (afterSeed) await afterSeed({ page, origin, projectId, saved: savedBack, report, account, viewer, editor, researcher, people: host?.people,
      readSaved: () => session.request(`/authoring/projects/${projectId}/document`) });
    const documentOut = option(argv, "--document");
    if (documentOut) await writeFile(documentOut, `${JSON.stringify(savedBack.document, null, 2)}\n`);
    const out = option(argv, "--report");
    if (out) await writeFile(out, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Seeded "${seed.script.title}" as ${projectId}: ${script.created.length - script.deleted.length} narration rows, ${writer.commands} commands, revision ${writer.revision}.`);
    if (argv.includes("--hold")) {
      console.log(`Open ${origin}/#launch=… (the host stays up until Ctrl-C).`);
      await new Promise(() => undefined);
    }
    return report;
  } finally {
    await browser?.close();
    await host?.stop();
    await research?.close();
    if (work && !process.env.VERA_DF03_KEEP_WORK) await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.stack ?? String(error));
    process.exitCode = 1;
  });
}
