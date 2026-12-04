#!/usr/bin/env node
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
  // On Camera framing is the row's base passage choice; omitted means wide.
  for (const entry of created) {
    const first = entry.row.visuals?.[0];
    if (first?.kind !== "oc" || first.frame !== "tight") continue;
    const current = writer.row(entry.rowId);
    const slots = current.primaryVisualSequence.slots.map((slot, index) => index === 0
      ? { ...slot, payload: { ...slot.payload, framing: "tight" } } : slot);
    await writer.command({ kind: "edit_row", rowId: entry.rowId,
      row: { ...current, primaryVisualSequence: { ...current.primaryVisualSequence, slots } } });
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

async function startHost() {
  const child = spawn(process.execPath, ["--import", "tsx", "packages/project-service-host/test/fidelity-app-host.ts"], {
    cwd: ROOT, stdio: ["pipe", "pipe", "inherit"],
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
  const host = argv.includes("--start-host") ? await startHost() : null;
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
    const report = {
      origin, projectId, revision: writer.revision, commands: writer.commands,
      rows: Object.fromEntries(script.created.map((entry) => [entry.key, entry.rowId])),
      deleted: script.deleted.map((entry) => entry.key),
    };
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
