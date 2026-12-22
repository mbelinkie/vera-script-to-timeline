import { spawnSync } from "node:child_process";
import { chmodSync, linkSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  RESEARCH_CLI_EXIT, readResearchScript, replaceResearchScript, runResearchClipCli,
  type ResearchClipCliIo,
} from "../src/research-clip-cli.js";
import { validateScriptDocumentV2 } from "../src/authoring-v2-validation.js";
import type { QuoteBoxV2, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";
import { playerResearchCandidate, researchCandidate, researchId, researchNestedNote, researchNote, researchStashFixture, researchStillFixture, researchOccurrence } from "./issue-367-fixture.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const cliPath = join(root, "packages/contracts/src/research-clip-cli.ts");
const validatorPath = join(root, "packages/contracts/src/script-validator-cli.ts");
const SECRET = "private-dev-credential-do-not-print";
const PROJECT = researchId(710002);
const CLIP = researchId(710001);
const ANCHOR = researchId(820100);
const paths: string[] = [];

function tempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "vera-research-cli-"));
  paths.push(directory);
  return directory;
}

function makeScript(): { path: string; before: string; directory: string } {
  const directory = tempDirectory();
  const path = join(directory, "script.json");
  const doc = researchStashFixture(false).doc;
  doc.activeDraft.blocks = [researchNote(820100), researchNote(820200)];
  const before = `${JSON.stringify(doc, null, 2)}\n`;
  writeFileSync(path, before);
  return { path, before, directory };
}

function fakeService(options: {
  status?: number;
  projects?: unknown;
  clips?: unknown;
  clip?: unknown;
  outage?: boolean;
} = {}) {
  const calls: Array<{ pathname: string; init: RequestInit | undefined }> = [];
  const request: typeof fetch = (input, init) => {
    const { pathname, searchParams } = new URL(input instanceof Request ? input.url : input.toString());
    calls.push({ pathname, init });
    if (options.outage) return Promise.reject(new Error(`Bearer ${SECRET}: connection refused`));
    if (options.status) return Promise.resolve(options.status === 302
      ? new Response(null, { status: 302, headers: { Location: `https://${SECRET}.example.net` } })
      : Response.json({ error: { message: SECRET } }, { status: options.status }));
    if (pathname === "/api/projects") return Promise.resolve(Response.json(options.projects ?? [{ id: PROJECT, name: "Field Research" }]));
    if (pathname.endsWith("/clip-catalog")) {
      const rows = options.clips ?? [researchCandidate()];
      const cursor = searchParams.get("cursor");
      const offset = cursor ? Number(cursor.slice("pageoffset".length)) : 0;
      return Promise.resolve(Response.json({ projectId: PROJECT,
        clips: Array.isArray(rows) ? rows.slice(offset, offset + 50) : rows,
        nextCursor: Array.isArray(rows) && offset + 50 < rows.length ? "pageoffset" + (offset + 50) : null,
        syncCursor: "123" }));
    }
    return Promise.resolve(Response.json(options.clip ?? researchCandidate()));
  };
  return { request, calls };
}

function harness(options: Parameters<typeof fakeService>[0] = {}, overrides: Partial<ResearchClipCliIo> = {}) {
  const fake = fakeService(options);
  const output: string[] = [];
  const errors: string[] = [];
  const io: Partial<ResearchClipCliIo> = {
    stdout: (value) => { output.push(value); },
    stderr: (value) => { errors.push(value); },
    env: { bearer: SECRET },
    request: fake.request,
    ...overrides,
  };
  return {
    ...fake, output, errors,
    run: (...args: string[]) => runResearchClipCli(args, io),
  };
}

function expectSafeFailure(result: number, h: ReturnType<typeof harness>, file?: { path: string; before: string }) {
  expect(result).not.toBe(0);
  expect(h.output.join("")).toBe("");
  expect(h.errors).toHaveLength(1);
  expect(h.errors[0]).toMatch(/^[^\n\r]+\n$/u);
  expect(h.errors[0]).not.toContain("\u001b");
  expect(h.errors[0]).not.toContain(SECRET);
  if (file) expect(readFileSync(file.path, "utf8")).toBe(file.before);
}

afterEach(() => {
  for (const directory of paths.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("Research clip CLI", () => {
  it("lists only sanitized clip lines, resolves case-insensitive names, and sends GET/manual requests", async () => {
    const clip = researchCandidate();
    clip.video.title = `Title\n\u001b[31m${SECRET} source`;
    const h = harness({ clips: [clip] });
    expect(await h.run("clips", "field research")).toBe(RESEARCH_CLI_EXIT.ok);
    expect(h.output).toHaveLength(1);
    expect(h.output[0]).toContain(`${CLIP} | Title [31m[redacted] source | Frozen English text | 00:00.500–00:04.500`);
    expect(h.output.join("")).not.toContain(SECRET);
    expect(h.errors).toEqual([]);
    expect(h.calls.map((call) => call.pathname)).toEqual([
      "/api/projects", `/api/authoring/projects/${PROJECT}/clip-catalog`,
    ]);
    expect(h.calls.every((call) => call.init?.method === "GET" && call.init.redirect === "manual")).toBe(true);
    expect(h.calls.every((call) => (call.init?.headers as Record<string, string>).Authorization === `Bearer ${SECRET}`)).toBe(true);
    const empty = harness({ clips: [] });
    expect(await empty.run("clips", PROJECT)).toBe(0);
    expect(empty.output).toEqual(["No Timeline-supported logged clips in this Research project.\n"]);
  });

  it("lists only supported clips, distinguishes all-player results from refusals, and never inserts a player clip", async () => {
    const supported = researchCandidate();
    const player = playerResearchCandidate();
    for (const clips of [[supported, player], [player, supported]]) {
      const h = harness({ clips });
      expect(await h.run("clips", PROJECT)).toBe(RESEARCH_CLI_EXIT.ok);
      expect(h.output).toHaveLength(1);
      expect(h.output[0]).toContain(`${CLIP} | Frozen research source | Frozen English text`);
      expect(h.output[0]).not.toContain(player.id);
      expect(h.errors).toEqual([]);
    }
    const allPlayer = harness({ clips: [player] });
    expect(await allPlayer.run("clips", PROJECT)).toBe(RESEARCH_CLI_EXIT.ok);
    expect(allPlayer.output).toEqual(["No Timeline-supported logged clips in this Research project.\n"]);
    expect(allPlayer.errors).toEqual([]);
    for (const options of [
      { clips: [supported, { ...player, projectId: researchId(12345) }] },
      { clips: [supported, { ...player, selection: { ...player.selection, exportEndMs: 0 } }] },
      { clips: [supported, { ...player, id: supported.id.toUpperCase() }] },
      { status: 403 },
    ]) {
      const h = harness(options);
      expectSafeFailure(await h.run("clips", PROJECT), h);
    }
    const file = makeScript();
    const detail = harness({ clip: player });
    expectSafeFailure(await detail.run("add-clip", PROJECT, player.id, file.path, ANCHOR), detail, file);
  });

  it("lists the oldest supported clip after 500 and refuses late malformed rows without output", async () => {
    const oldest = { ...researchCandidate(), id: researchId(990001), englishText: "Unique oldest testimony" };
    const rows = Array.from({ length: 501 }, (_, i) => ({ ...researchCandidate(), id: researchId(991000 + i) }));
    const h = harness({ clips: [...rows, playerResearchCandidate(), oldest] });
    expect(await h.run("clips", PROJECT)).toBe(RESEARCH_CLI_EXIT.ok);
    expect(h.output.join("")).toContain(oldest.id);
    expect(h.output.join("")).not.toContain(playerResearchCandidate().id);
    expect(h.calls).toHaveLength(11);
    const bad = harness({ clips: [...rows, { ...oldest, projectId: researchId(990002) }] });
    expectSafeFailure(await bad.run("clips", PROJECT), bad);
  });

  it("saves frozen clip source fields after the active row; a second use creates a different row", async () => {
    const file = makeScript();
    chmodSync(file.path, 0o640);
    const originalOwner = statSync(file.path);
    const h = harness();
    for (let count = 1; count <= 2; count += 1) {
      expect(await h.run("add-clip", PROJECT, CLIP, file.path, ANCHOR)).toBe(0);
      const doc = JSON.parse(readFileSync(file.path, "utf8")) as ReturnType<typeof researchStashFixture>["doc"];
      expect(validateScriptDocumentV2(doc).valid).toBe(true);
      expect(doc.activeDraft.blocks).toHaveLength(count + 2);
      expect(doc.activeDraft.blocks[0]?.id).toBe(ANCHOR);
      const inserted = doc.activeDraft.blocks[1];
      expect(inserted?.type).toBe("visual_only");
      if (inserted?.type !== "visual_only") throw new Error("Missing clip row");
      expect(inserted.researchClip).toMatchObject({
        clipId: CLIP, video: researchCandidate().video, englishText: researchCandidate().englishText,
        loggedSelection: {
          text: researchCandidate().selection.text,
          exportStartMs: 500, exportEndMs: 4500,
        },
      });
      expect(inserted.frameBinding).toBeUndefined();
      expect(new Set(doc.activeDraft.blocks.map((row) => row.id)).size).toBe(doc.activeDraft.blocks.length);
      expect(lstatSync(file.path).mode & 0o777).toBe(0o640);
      expect(statSync(file.path).uid).toBe(originalOwner.uid);
      expect(statSync(file.path).gid).toBe(originalOwner.gid);
      expect(readdirSync(file.directory)).toEqual(["script.json"]);
    }
    expect(h.errors).toEqual([]);
    expect(h.output).toEqual(["Research clip added to the script.\n", "Research clip added to the script.\n"]);
    expect(h.calls.every((call) => call.init?.method === "GET" && call.init.redirect === "manual")).toBe(true);
    expect(readFileSync(file.path, "utf8")).not.toContain(SECRET);
  });

  it("uses the selected project UUID without relying on an unrelated project list", async () => {
    const h = harness({ projects: { invalid: "response" } });
    expect(await h.run("clips", PROJECT)).toBe(0);
    expect(h.calls.map((call) => call.pathname)).toEqual([`/api/authoring/projects/${PROJECT}/clip-catalog`]);
    expect(h.errors).toEqual([]);
  });

  it("refuses invalid usage, missing credential, unsafe origin, missing and duplicate project names", async () => {
    const file = makeScript();
    const examples = [
      [harness(), ["add-clip", PROJECT, CLIP, file.path]],
      [harness({}, { env: { bearer: undefined } }), ["add-clip", PROJECT, CLIP, file.path, ANCHOR]],
      [harness({}, { env: { bearer: SECRET, url: "https://research.example.org" } }), ["add-clip", PROJECT, CLIP, file.path, ANCHOR]],
      [harness(), ["add-clip", "not-visible", CLIP, file.path, ANCHOR]],
      [harness({ projects: [{ id: PROJECT, name: "Repeated" }, { id: researchId(777), name: "REPEATED" }] }),
        ["add-clip", "Repeated", CLIP, file.path, ANCHOR]],
    ] as const;
    for (const [h, args] of examples) {
      expectSafeFailure(await h.run(...args), h, file);
    }
  });

  it("never writes when server denies access, returns a redirect, goes offline or mismatches clip identity", async () => {
    const file = makeScript();
    for (const options of [
      { status: 401 }, { status: 403 }, { status: 404 }, { status: 302 },
      { outage: true }, { projects: { malformed: "list" } },
      { clip: { ...researchCandidate(), id: researchId(12345) } },
      { clip: { ...researchCandidate(), projectId: researchId(12345) } },
      { clip: { ...researchCandidate(), selection: null } },
    ]) {
      const h = harness(options);
      const project = "projects" in options ? "Field Research" : PROJECT;
      expectSafeFailure(await h.run("add-clip", project, CLIP, file.path, ANCHOR), h, file);
    }
    const mismatchedList = harness({ clips: [{ ...researchCandidate(), projectId: researchId(9876) }] });
    expectSafeFailure(await mismatchedList.run("clips", PROJECT), mismatchedList);
  });

  it("rejects missing clip IDs, invalid JSON, non-v2 and invalid v2 documents, and inactive anchors", async () => {
    const file = makeScript();
    for (const clipId of ["wrong-id", researchId(710999)]) {
      const h = clipId === "wrong-id" ? harness() : harness({ status: 404 });
      expectSafeFailure(await h.run("add-clip", PROJECT, clipId, file.path, ANCHOR), h, file);
    }
    for (const input of ["{broken", "{}", JSON.stringify({ ...researchStashFixture(false).doc, schemaVersion: "script-document/v1" })]) {
      writeFileSync(file.path, input);
      const h = harness();
      expectSafeFailure(await h.run("add-clip", PROJECT, CLIP, file.path, ANCHOR), h, { path: file.path, before: input });
    }
    const invalid = researchStashFixture(false).doc;
    invalid.activeDraft.blocks = [researchNote(820100)];
    invalid.activeDraft.blocks[0]!.orderKey = "";
    writeFileSync(file.path, JSON.stringify(invalid));
    const h = harness();
    expectSafeFailure(await h.run("add-clip", PROJECT, CLIP, file.path, ANCHOR), h,
      { path: file.path, before: JSON.stringify(invalid) });
    const valid = researchStashFixture(false).doc;
    valid.activeDraft.blocks = [researchNote(820100)];
    writeFileSync(file.path, JSON.stringify(valid));
    const wrongAnchor = harness();
    expectSafeFailure(await wrongAnchor.run("add-clip", PROJECT, CLIP, file.path, researchId(720100)), wrongAnchor,
      { path: file.path, before: JSON.stringify(valid) });
  });

  it("refuses symlink paths and does not modify the target or leave temp files", async () => {
    const file = makeScript();
    const link = join(file.directory, "linked.json");
    symlinkSync(file.path, link);
    const h = harness();
    expectSafeFailure(await h.run("add-clip", PROJECT, CLIP, link, ANCHOR), h, file);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readdirSync(file.directory).sort()).toEqual(["linked.json", "script.json"]);
  });

  it("refuses hard-linked script paths without splitting their contents", async () => {
    const file = makeScript();
    const anotherLink = join(file.directory, "another-link.json");
    linkSync(file.path, anotherLink);
    const h = harness();
    expectSafeFailure(await h.run("add-clip", PROJECT, CLIP, file.path, ANCHOR), h, file);
    expect(readFileSync(anotherLink, "utf8")).toBe(file.before);
    expect(readdirSync(file.directory).sort()).toEqual(["another-link.json", "script.json"]);
  });

  it("rejects a FIFO promptly rather than hanging on its opening read", () => {
    const directory = tempDirectory();
    const fifoPath = join(directory, "script.pipe");
    expect(spawnSync("mkfifo", [fifoPath], { timeout: 3_000 }).status).toBe(0);
    const probe = `import { readResearchScript } from ${JSON.stringify(pathToFileURL(cliPath).href)};
try { readResearchScript(${JSON.stringify(fifoPath)}); process.exitCode = 1; }
catch { process.exitCode = 0; }`;
    const attempt = spawnSync(process.execPath, ["--input-type=module", "--eval", probe], {
      cwd: root, encoding: "utf8", timeout: 3_000,
    });
    expect(attempt.error).toBeUndefined();
    expect(attempt.status, attempt.stderr).toBe(0);
  });

  it("detects stale source replacements and in-place edits and preserves externally changed contents", () => {
    const file = makeScript();
    const snapshot = readResearchScript(file.path);
    writeFileSync(file.path, "external change");
    expect(() => replaceResearchScript(file.path, snapshot, "would overwrite")).toThrow(/changed/);
    expect(readFileSync(file.path, "utf8")).toBe("external change");
    const snapshot2 = readResearchScript(file.path);
    rmSync(file.path);
    writeFileSync(file.path, "replacement inode");
    expect(() => replaceResearchScript(file.path, snapshot2, "would overwrite")).toThrow(/changed/);
    expect(readFileSync(file.path, "utf8")).toBe("replacement inode");
    expect(readdirSync(file.directory)).toEqual(["script.json"]);
  });

  it("reports a failed write without damaging the script", async () => {
    const file = makeScript();
    const h = harness({}, { replaceScript: () => { throw new Error(`failed write: ${SECRET}`); } });
    expect(await h.run("add-clip", PROJECT, CLIP, file.path, ANCHOR)).toBe(RESEARCH_CLI_EXIT.write);
    expectSafeFailure(RESEARCH_CLI_EXIT.write, h, file);
  });

  it("runs direct Node TS and npm scripts with fake fetch in a real subprocess; v2 validator accepts result", () => {
    const file = makeScript();
    const preloadPath = join(file.directory, "fake-research.mjs");
    const candidate = JSON.stringify(researchCandidate());
    writeFileSync(preloadPath, `globalThis.fetch = async (input, init) => {
  if (init?.method !== "GET" || init?.redirect !== "manual") throw Error("Unexpected request");
  const pathname = new URL(String(input)).pathname;
  return Response.json(pathname === "/api/projects" ? [{ id: ${JSON.stringify(PROJECT)}, name: "Field Research" }] : pathname.endsWith("/clip-catalog") ? { projectId: ${JSON.stringify(PROJECT)}, clips: [${candidate}], nextCursor: null, syncCursor: "123" } : ${candidate});
};\n`);
    const env = {
      ...process.env, VERA_RESEARCH_BEARER: SECRET, VERA_RESEARCH_URL: "http://127.0.0.1:43111",
      NODE_OPTIONS: `--import=${preloadPath}`,
    };
    const run = (command: string, args: string[]) => spawnSync(command, args, {
      cwd: root, encoding: "utf8", env, timeout: 30_000,
    });
    const list = run(process.execPath, [cliPath, "clips", "Field Research"]);
    expect(list.status, list.stderr).toBe(0);
    expect(list.stdout).toContain(`${CLIP} | Frozen research source | Frozen English text`);
    const first = run("npm", ["run", "research:add-clip", "--", "Field Research", CLIP, file.path, ANCHOR]);
    expect(first.status, first.stderr).toBe(0);
    const second = run(process.execPath, [cliPath, "add-clip", PROJECT, CLIP, file.path, ANCHOR]);
    expect(second.status, second.stderr).toBe(0);
    const doc = JSON.parse(readFileSync(file.path, "utf8")) as ReturnType<typeof researchStashFixture>["doc"];
    expect(validateScriptDocumentV2(doc).valid).toBe(true);
    expect(doc.activeDraft.blocks).toHaveLength(4);
    expect(doc.activeDraft.blocks[1]?.id).not.toBe(doc.activeDraft.blocks[2]?.id);
    const validation = run(process.execPath, [validatorPath, file.path]);
    expect(validation.status, validation.stderr).toBe(0);
    expect(validation.stdout).toContain("4 row(s) validated.");
    for (const result of [list, first, second, validation]) {
      expect(`${result.stdout}${result.stderr}`).not.toContain(SECRET);
    }
  }, 90_000);
});

describe("Research citation CLI", () => {
  it("preserves an exported script with malformed UTF-8", async () => {
    const file = makeScript();
    const damaged = Buffer.from(file.before);
    damaged[damaged.indexOf("Look closer")] = 0xff;
    writeFileSync(file.path, damaged);
    const h = harness();
    expect(await h.run("refresh-citations", PROJECT, file.path)).toBe(RESEARCH_CLI_EXIT.parse);
    expect(h.calls).toHaveLength(0);
    expect(readFileSync(file.path)).toEqual(damaged);
  });

  it("reads a saved source, edits all uses or one use, and exports the original bibliography once", async () => {
    const file = makeScript();
    const quoteId = researchId(880010);
    const otherQuoteId = researchId(880011);
    const sourceId = researchId(880020);
    const doc = researchStashFixture(false).doc;
    const rows = [880100, 880200, 880300].map(researchNestedNote);
    for (const [index, row] of rows.entries()) {
      const primary = row.primaryVisualSequence!.slots[0]!;
      if (primary.kind !== "content" || primary.payload.kind !== "visual") throw new Error("Missing test background");
      delete primary.payload.researchClip;
      const overlay = row.overlayEvents[0]!;
      overlay.payload = {
        kind: "visual", payloadId: overlay.payload.payloadId, pictureKind: "graphic",
        source: { kind: "graphic_revision", graphicId: researchId(880001), revisionId: researchId(880002) },
        sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
      };
      overlay.quoteBox = {
        researchQuoteId: index === 2 ? otherQuoteId : quoteId, displayText: "It held up.",
        speakerName: "", speakerTitle: "", citationText: "", italicSpan: null,
        backgroundPayloadId: primary.payload.payloadId, templateRevision: `sha256:${"a".repeat(64)}`,
      };
    }
    doc.activeDraft.blocks = rows;
    expect(validateScriptDocumentV2(doc).diagnostics).toEqual([]);
    writeFileSync(file.path, JSON.stringify(doc));

    const source = {
      projectId: PROJECT, id: sourceId, kind: "web_page", details: {},
      bibliography: {
        title: { value: "🔎 First account" }, authors: { value: ["Zoë Pérez"] },
        publication: { value: "Café Nord" }, date: { value: "2023-03-14" },
        url: { value: "https://example.com/article" },
      },
    };
    const sharedCitation = "Edited 🎬 from Café Nord, 14 Mar. 2023.";
    const individualCitation = "Longer 🗞️ lead-in about Café Nord, 14 Mar. 2023.";
    const originalQuote = {
      id: quoteId, projectId: PROJECT, sourceId, kind: "quote", version: 3,
      content: { text: "It held up.", latestDisplayText: "It held up!", speakerTitle: "Archivist" },
    };
    let quote = originalQuote;
    const requests: string[] = [];
    const request: typeof fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      requests.push(`${init?.method} ${url.pathname}`);
      if (url.pathname.endsWith(`/sources/${sourceId}`)) return Promise.resolve(Response.json(source));
      if (url.pathname.endsWith(`/items/${otherQuoteId}`)) return Promise.resolve(Response.json({ ...originalQuote, id: otherQuoteId }));
      if (!url.pathname.endsWith(`/items/${quoteId}`)) return Promise.resolve(new Response(null, { status: 404 }));
      if (init?.method === "PATCH") {
        if (typeof init.body !== "string") throw new Error("Expected JSON update");
        const payload = JSON.parse(init.body) as { expectedVersion: number; content: typeof quote.content };
        expect(payload).toEqual({
          expectedVersion: 3, content: { text: "It held up.", speakerTitle: "Archivist", citationOverride: sharedCitation },
        });
        quote = { ...quote, version: 4, content: { ...payload.content, latestDisplayText: quote.content.latestDisplayText } };
      }
      return Promise.resolve(Response.json(quote));
    };
    const h = harness({}, { request });
    const getBoxes = () => (JSON.parse(readFileSync(file.path, "utf8")) as ScriptDocumentV2).activeDraft.blocks
      .flatMap((row) => row.type === "narration" ? [row.overlayEvents[0]!.quoteBox!] : []);
    const verifyItalic = (box: QuoteBoxV2) => {
      expect(box.italicSpan).not.toBeNull();
      expect([...box.citationText].slice(box.italicSpan!.start, box.italicSpan!.end).join("")).toBe("Café Nord");
      expect(box.speakerName).toBe("");
      expect(box.citationText).not.toContain("https://");
    };
    expect(await h.run("refresh-citations", PROJECT, file.path)).toBe(0);
    expect(requests.filter((call) => call.includes("/sources/"))).toHaveLength(1);
    const originalCitation = 'Pérez, Zoë. "🔎 First account." Café Nord, 14 Mar. 2023.';
    expect(getBoxes().map((box) => box.citationText)).toEqual([originalCitation, originalCitation, originalCitation]);
    expect(await h.run("edit-use-citation", PROJECT, file.path, rows[0]!.overlayEvents[0]!.id, individualCitation)).toBe(0);
    expect(await h.run("edit-quote-citation", PROJECT, quoteId, sharedCitation)).toBe(0);
    expect(await h.run("refresh-citations", PROJECT, file.path)).toBe(0);
    const boxes = getBoxes();
    expect(boxes.map((box) => box.citationText)).toEqual([individualCitation, sharedCitation, originalCitation]);
    boxes.forEach(verifyItalic);
    expect(await h.run("edit-use-citation", PROJECT, file.path, rows[0]!.overlayEvents[0]!.id, "--reset")).toBe(0);
    expect(getBoxes()[0]).toMatchObject({ citationText: sharedCitation, italicSpan: boxes[1]!.italicSpan });
    expect(getBoxes()[0]?.citationOverridden).toBeUndefined();
    expect(await h.run("source-list", PROJECT, file.path)).toBe(0);
    expect(h.output.at(-1)).toBe('Pérez, Zoë. "🔎 First account." Café Nord, 14 Mar. 2023, https://example.com/article.\n');
    expect(h.errors).toEqual([]);
    const outputCount = h.output.length;
    source.bibliography.url.value += "\nEXTRA";
    expect(await h.run("source-list", PROJECT, file.path)).toBe(RESEARCH_CLI_EXIT.refused);
    expect(h.output).toHaveLength(outputCount);
  });
});

it("exports a placed still-only source and deduplicates mixed source uses within each project", async () => {
  const file = makeScript();
  const first = researchStillFixture(983000);
  const other = researchStillFixture(983100, researchId(983999), first.still.itemId);
  const quoteRow = researchNestedNote(983200);
  const primary = quoteRow.primaryVisualSequence!.slots[0]!;
  if (primary.kind !== "content" || primary.payload.kind !== "visual") throw new Error("Missing quote background");
  delete primary.payload.researchClip;
  const quoteId = researchId(983250);
  const event = quoteRow.overlayEvents[0]!;
  event.payload = {
    kind: "visual", payloadId: event.payload.payloadId, pictureKind: "graphic",
    source: { kind: "graphic_revision", graphicId: researchId(983251), revisionId: researchId(983252) },
    sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
  };
  event.quoteBox = {
    researchQuoteId: quoteId, displayText: "Quote", speakerName: "", speakerTitle: "",
    citationText: "", italicSpan: null, backgroundPayloadId: primary.payload.payloadId,
    templateRevision: `sha256:${"a".repeat(64)}`,
  };
  const sourceId = first.still.sourceId;
  const requests: string[] = [];
  const request: typeof fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    requests.push(`${init?.method} ${path}`);
    const [, , , projectId, collection, id] = path.split("/");
    if (collection === "items") {
      const kind = id === quoteId ? "quote" : id === CLIP ? "clip" : "still";
      return Promise.resolve(Response.json({ projectId, id, kind, sourceId, version: 1, content: kind === "quote" ? { text: "Quote" } : {} }));
    }
    if (collection === "sources" && id === sourceId) return Promise.resolve(Response.json({
      projectId, id, kind: "web_page", details: {},
      bibliography: { title: { value: projectId === PROJECT ? "First source" : "Other project source" },
        url: { value: "https://example.com/article" } },
    }));
    return Promise.resolve(new Response(null, { status: 404 }));
  };
  const h = harness({}, { request });
  expect(validateScriptDocumentV2(first.doc).diagnostics).toEqual([]);
  writeFileSync(file.path, JSON.stringify(first.doc));
  expect(await h.run("source-list", PROJECT, file.path)).toBe(0);
  expect(h.output.at(-1)).toBe('"First source." https://example.com/article.\n');
  expect(requests).toEqual([
    `GET /api/projects/${PROJECT}/items/${first.still.itemId}`,
    `GET /api/projects/${PROJECT}/sources/${sourceId}`,
  ]);
  requests.length = 0;
  first.doc.activeDraft.blocks = [first.row, quoteRow, researchOccurrence(983300, false), other.row];
  expect(validateScriptDocumentV2(first.doc).diagnostics).toEqual([]);
  writeFileSync(file.path, JSON.stringify(first.doc));
  expect(await h.run("source-list", PROJECT, file.path)).toBe(0);
  expect(h.output.at(-1)).toBe('"First source." https://example.com/article.\n"Other project source." https://example.com/article.\n');
  expect(requests).toEqual([
    `GET /api/projects/${PROJECT}/items/${quoteId}`,
    `GET /api/projects/${PROJECT}/sources/${sourceId}`,
    `GET /api/projects/${PROJECT}/items/${CLIP}`,
    `GET /api/projects/${PROJECT}/items/${first.still.itemId}`,
    `GET /api/projects/${other.still.researchProjectId}/items/${other.still.itemId}`,
    `GET /api/projects/${other.still.researchProjectId}/sources/${sourceId}`,
  ]);
});
