#!/usr/bin/env node
/* global fetch, localStorage */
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
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import { inventory, inventoryMarkdown } from "./seed-design-inventory.mjs";
import { ResearchApi, researchBearer, seedResearch } from "./seed-design-research.mjs";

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

class AppSession {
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
    const receipt = await this.session.request(`/authoring/projects/${this.projectId}/document`, "PUT", {
      expectedRevision: this.revision, clientMutationId: seedId("save", this.projectId, String(this.revision)), document: this.document,
    });
    this.revision = receipt.revision;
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
}

async function writeScriptLayer(writer, seed) {
  const plan = planScript(seed);
  const created = [];
  let previous = null;
  for (const entry of plan) {
    const words = typedWords(entry.row.words);
    if (!words) continue; // Wordless footage and still rows come from Research (later layer).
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
  for (const entry of deleted) await writer.command({ kind: "delete_rows", rowIds: [entry.rowId] });
  return { created, deleted };
}

/** The words a visual covers: from its cue to the word before the next visual on the row. */
function wordRange(row, visuals, index) {
  const start = visuals[index].cue ?? 0;
  const next = visuals.slice(index + 1).find((visual) => !visual.overlay && visual.level === visuals[index].level && visual.cue !== null && visual.cue !== undefined);
  const end = (visuals[index].outAt ?? next?.cue ?? row.tokens.length) - 1;
  invariant(row.tokens[start], `row has ${row.tokens.length} words; a visual starts at word ${start}`);
  return { startTokenId: row.tokens[start].id, endTokenId: row.tokens[Math.min(end, row.tokens.length - 1)].id };
}

function placementOn(row, range) {
  return { kind: "selected_words", rowId: row.id, expectedRowVersion: row.version,
    expectedSequenceVersion: row.primaryVisualSequence.version, ...range };
}

/** Place the Library in the script: stills on their words, footage rows, the row-1 cutaway. */
async function writePlacementLayer(writer, seed, script, research) {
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
        placed.stills += 1;
      }
      previous = rowsByKey.get(entry.key);
      continue;
    }
    const rowId = rowsByKey.get(entry.key);
    const visuals = entry.row.visuals;
    for (const [index, visual] of visuals.entries()) {
      const row = writer.row(rowId);
      if (visual.kind === "still" && !research.stills[visual.customText]) {
        // The design draws this card with no picture (no tile in SRT_TILE): a Still Image
        // with nothing chosen yet.
        const range = wordRange(row, visuals, index);
        const slotId = seedId("slot", entry.key, String(index));
        await writer.visual({ kind: "add_visual_on_selection", blockId: rowId, slotId, payloadId: seedId("payload", entry.key, String(index)),
          ...range, visualType: "need_to_find" });
        // The host does not yet take a media type with nothing picked ("waits for the media-picker
        // issues"), so the card is a Need to Find named for the still it waits for.
        await writer.visual({ kind: "change_visual_type", blockId: rowId, slotId, to: { type: "need_to_find", description: visual.customText } });
        placed.wanted = (placed.wanted ?? 0) + 1;
      } else if (visual.kind === "still") {
        const still = research.stills[visual.customText];
        await writer.research("research-still-insert", { researchProjectId: research.projectId, itemId: still.id, itemVersion: still.version,
          placement: placementOn(row, wordRange(row, visuals, index)) });
        placed.stills += 1;
      } else if (visual.kind === "clip") {
        const clip = research.clips[visual.img];
        invariant(clip, `no logged clip ${visual.img}`);
        await writer.research("research-insert", { researchProjectId: research.projectId, clipId: clip.id, clipVersion: clip.version,
          placement: placementOn(row, wordRange(row, visuals, index)) });
        placed.clips += 1;
      }
    }
    previous = rowId;
  }
  return { placed, rows: Object.fromEntries(rowsByKey) };
}

/** The graphic layer: the design's Lower third on c3, placed as the Place graphic dialog places it. */
async function writeGraphicLayer(writer, seed, rowsByKey) {
  const schema = await writer.session.page.evaluate(async () => (await import("/ev24-lower-third-schema.js")).default);
  let placed = 0;
  for (const entry of seed.script.rows) {
    for (const visual of entry.visuals.filter((item) => item.overlay && item.kind === "graphic")) {
      const row = writer.row(rowsByKey[entry.id]);
      invariant(row?.tokens.length, `graphic row ${entry.id} needs narration`);
      const last = row.tokens[Math.min(visual.outAt ?? row.tokens.length, row.tokens.length) - 1];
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
async function writeStashLayer(writer, seed, research) {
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
  const wanted = seed.stash.items.map((item) => outline().find((entry) => entry.rowId === ids[item.id]))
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
async function writePeopleAndComments(writer, seed, people, rowsByKey) {
  const { session, projectId } = writer;
  for (const key of Object.keys(seed.people.members)) {
    invariant(people[key], `the host has no account for ${key}`);
    await session.request(`/authoring/projects/${projectId}/members/${people[key].actorId}`, "PATCH", { role: "editor" });
  }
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
      const fields = { threadId, messageId: seedId("comment-message", thread.id, String(index)), body: message.b, mentionActorIds: mentions(message.b) };
      const anchor = index === 0 ? anchorFor(thread) : null;
      // The capture the composer sends: the saved revision the selection was made on.
      await send(message.a, anchor ? { kind: "create", ...fields, anchor,
        anchorCapture: { projectId, documentRevision: writer.revision, anchor } } : { kind: "reply", ...fields });
    }
    if (thread.resolved) await send(thread.resolved.a, { kind: "resolve", threadId });
  }
  return { threads: seed.comments.threads.length, revision };
}

async function startHost(env = {}) {
  const child = spawn(process.execPath, ["--import", "tsx", "packages/project-service-host/test/fidelity-app-host.ts"], {
    cwd: ROOT, stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ...env },
  });
  const lines = readline.createInterface({ input: child.stdout });
  const ready = await new Promise((resolve, reject) => {
    child.once("exit", (code) => reject(new Error(`the fidelity host exited (${code})`)));
    lines.on("line", (line) => {
      if (line.startsWith("FIDELITY_APP_READY ")) resolve(JSON.parse(line.slice("FIDELITY_APP_READY ".length)));
    });
  });
  return { ...ready, stop: () => child.stdin.end() };
}

function option(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

async function main(argv) {
  const seed = JSON.parse(await readFile(SEED_FILE, "utf8"));
  const researchUrl = option(argv, "--research-url");
  const mediaDirectory = option(argv, "--media");
  invariant(!researchUrl || mediaDirectory, "--research-url needs --media <dir> (cut by design-seed-extract.mjs --media).");
  const host = argv.includes("--start-host")
    ? await startHost({ VERA_FIDELITY_PEOPLE: Object.keys(seed.people.members).join(","),
      ...(researchUrl ? { VERA_RESEARCH_URL: researchUrl, VERA_RESEARCH_BEARER: researchBearer("alex") } : {}) })
    : null;
  const origin = host?.origin ?? option(argv, "--origin");
  const launchCode = host?.launchCode ?? option(argv, "--launch-code");
  invariant(origin && launchCode, "Give --origin and --launch-code, or --start-host.");
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${origin}/#launch=${launchCode}`);
    await page.waitForFunction(() => Boolean(localStorage.getItem("vera.authoring.sessionProof")), null, { timeout: 30_000 });
    const session = new AppSession(page, origin);
    const projectId = seedId("project", seed.design.id, option(argv, "--run") ?? "default");
    const document = {
      schemaVersion: "script-document/v2", id: seedId("document", projectId), projectId, title: seed.script.title,
      activeDraft: { blocks: [], supportingItems: [] }, ideaOutline: [], extras: [],
      liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"0".repeat(64)}`,
    };
    await session.request("/authoring/projects", "POST", { projectId, title: seed.script.title, clientRequestId: seedId("create", projectId), document });
    const saved = await session.request(`/authoring/projects/${projectId}/document`);
    const writer = new ScriptWriter(session, projectId, saved);
    const script = await writeScriptLayer(writer, seed);
    let library = null;
    let placements = null;
    if (researchUrl) {
      library = await seedResearch(new ResearchApi(researchUrl), seed, mediaDirectory);
      placements = await writePlacementLayer(writer, seed, script, library);
      placements.graphics = await writeGraphicLayer(writer, seed, placements.rows);
      placements.stash = await writeStashLayer(writer, seed, library);
      if (host?.people) placements.comments = await writePeopleAndComments(writer, seed, host.people, placements.rows);
    }
    const report = {
      origin, projectId, revision: writer.revision, commands: writer.commands,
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
      const videoOf = (item) => item.sourceId ?? null; // Research keeps one source per logged video
      const videos = clipItems.map(videoOf);
      researchCounts = { clips: clipItems.length, videos: videos.every(Boolean) ? new Set(videos).size : null,
        quotes: (await count("quote")).length, stills: (await count("still")).length };
    }
    await page.goto(`${origin}/?project=${projectId}`);
    await page.locator("[data-row-id]").first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2_000);
    let comments = null;
    let members = null;
    if (host?.people && placements?.comments) {
      const response = await fetch(`${origin}/v1/projects/${projectId}/comments`, { headers: { Authorization: host.people.mira.bearer } });
      invariant(response.ok, `the comments readback failed (${response.status})`);
      comments = await response.json();
      const actors = new Set(Object.values(host.people).map((person) => person.actorId));
      members = (await session.request(`/authoring/projects/${projectId}/members`)).members.filter((member) => actors.has(member.actorId));
    }
    const lines = await inventory({ seed, document: savedBack.document, research: researchCounts, page, comments, members });
    const shot = option(argv, "--screenshot");
    if (shot) await page.screenshot({ path: shot, fullPage: false });
    const inventoryOut = option(argv, "--inventory");
    if (inventoryOut) await writeFile(inventoryOut, `${inventoryMarkdown(lines)}\n`);
    report.inventory = lines;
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
    await browser.close();
    host?.stop();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.stack ?? String(error));
    process.exitCode = 1;
  });
}
