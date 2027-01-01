import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { compileTimelineV2 } from "@vera/contracts/compiler-core-v2";
import type { PreviewSoundV2 } from "@vera/contracts/preview-plan-v2";
import type { CompilerDependenciesV2, NarrationBlockV2, NarrationTokenTimingMapV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { documentOf, freshIds, narration } from "../../contracts/test/support/generate-v2.js";
import { PreviewNarration, type PreviewNarrationOptions, type PreviewPlanBase } from "../src/preview-narration.js";
import { createMacSayVoice, systemPreviewVoice, type PreviewVoice } from "../src/preview-voice.js";
import { accountFixture } from "./account-fixture.js";

const RATE = { numerator: 24000, denominator: 1001 };
const digest = (value: string | Buffer): string => `sha256:${createHash("sha256").update(value).digest("hex")}`;
let directory: string;
beforeEach(async () => { directory = await realpath(await mkdtemp(join(tmpdir(), "vera-preview-voice-"))); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

/** A WAV with an extra chunk before its sound, as macOS writes them. */
function wav(samples: number, bits = 16, level = 1000): Buffer {
  const chunk = (name: string, body: Buffer): Buffer => { const head = Buffer.alloc(8); head.write(name, "latin1"); head.writeUInt32LE(body.length, 4); return Buffer.concat([head, body]); };
  const format = Buffer.alloc(16); const frame = bits / 8;
  format.writeUInt16LE(1, 0); format.writeUInt16LE(1, 2); format.writeUInt32LE(48000, 4); format.writeUInt32LE(48000 * frame, 8); format.writeUInt16LE(frame, 12); format.writeUInt16LE(bits, 14);
  const data = Buffer.alloc(samples * frame);
  for (let at = 0; at < data.length; at += frame) data.writeIntLE(level, at, frame);
  return chunk("RIFF", Buffer.concat([Buffer.from("WAVE"), chunk("fmt ", format), chunk("FLLR", Buffer.alloc(20)), chunk("data", data)]));
}

/** Stands in for `say`: a tenth of a second for each word. */
function fakeVoice(more: Partial<PreviewVoice> = {}): PreviewVoice & { spoken: string[] } {
  const spoken: string[] = [];
  return { id: "fake", spoken, speak: async (text, path) => { spoken.push(text); await writeFile(path, wav(text.split(" ").length * 4800)); }, ...more };
}

function script(...texts: string[]) {
  const id = freshIds();
  const rows = texts.map((text, index) => narration(id, text, `r${index}`));
  const document = documentOf(id, rows);
  return { id, rows, document };
}
const base = (document: ScriptDocumentV2): PreviewPlanBase => ({ document, frameRate: RATE, wordsPerMinute: 150, visualOnlyStillDurationMs: 4000 });

/** Another version of the script in which one row's words were typed again, as an edit or its Undo leaves it. */
function retyped(document: ScriptDocumentV2, row: NarrationBlockV2, text: string): ScriptDocumentV2 {
  const next = structuredClone(document);
  const at = next.activeDraft.blocks.findIndex((block) => block.id === row.id);
  const { tokens } = narration(freshIds(7000), text, row.orderKey);
  next.activeDraft.blocks[at] = { ...row, text, version: row.version + 1, tokens: text === row.text ? row.tokens : tokens };
  return next;
}

/** Prepared build inputs with real, hash-matched narration files for the given rows. */
async function prepare(document: ScriptDocumentV2, rows: NarrationBlockV2[], folder = join(directory, "project", "Prepared")) {
  const { dependencies } = JSON.parse(readFileSync(new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { dependencies: CompilerDependenciesV2 };
  const narrationFolder = join(directory, "project", "Narration");
  await mkdir(folder, { recursive: true }); await mkdir(narrationFolder, { recursive: true });
  const paths: Record<string, string> = {};
  dependencies.document = { ...dependencies.document, documentId: document.id, projectId: document.projectId, liveHeadSequence: document.liveHeadSequence,
    contentHash: document.liveContentHash, textHash: digest(rows.map((row) => row.text).join("\n")) };
  dependencies.timeline.frameRate = RATE;
  dependencies.occurrenceResolutions = []; dependencies.preparedMedia = [];
  dependencies.narrationTimingMaps = [];
  for (const row of rows) {
    const spoken = row.tokens.filter((token) => token.spoken !== false);
    const audio = wav(spoken.length * 24000, 24, 90000); const audioHash = digest(audio); const narrationAssetId = randomUUID(); const timingHash = digest(row.id);
    const path = join(narrationFolder, `${narrationAssetId}.wav`);
    await writeFile(path, audio);
    paths[`source:${narrationAssetId}`] = path;
    const time = (halves: number) => halves % 4 ? { numerator: halves % 2 ? halves : halves / 2, denominator: halves % 2 ? 4 : 2 } : { numerator: halves / 4, denominator: 1 };
    dependencies.narrationTimingMaps.push({ blockId: row.id, blockRevision: row.version, textHash: digest(row.text), tokenizationVersion: "script-document/v2-frozen-tokens",
      narrationAssetId, audioHash, timingHash, alignmentVersion: "synthetic/v1", precision: "audible_word_marks",
      audio: { narrationAssetId, audioHash, timingHash, cacheAssetId: "a".repeat(64), locator: `narration/${row.id}.wav`, durationSamples: spoken.length * 24000, sampleRate: 48000, channels: 1 },
      tokens: spoken.map((token, at) => ({ tokenId: token.id, startOffset: token.startOffset, endOffset: token.endOffset, quotedText: token.value,
        startTime: time(at * 2), audibleEnd: time(at * 2 + 1), endBasis: "evidenced_audible_end" as const })) as unknown as NarrationTokenTimingMapV2["tokens"] });
  }
  await writeFile(join(folder, "compiler-dependencies.json"), JSON.stringify(dependencies));
  await writeFile(join(folder, "media-paths.json"), JSON.stringify(paths));
  return { folder, dependencies, paths, prepared: { projectId: document.projectId, directory: folder } };
}
const service = (options: Partial<PreviewNarrationOptions> = {}): PreviewNarration =>
  new PreviewNarration({ voiceRoot: join(directory, "voice"), buildRoots: [join(directory, "project")], ...options });
async function heard(narrator: PreviewNarration, document: ScriptDocumentV2, from?: string) {
  await narrator.plan(base(document), from);
  await narrator.settled();
  const { plan, preparing } = await narrator.plan(base(document), from);
  expect(preparing).toBe(0);
  return plan;
}
const narrationSounds = (sounds: PreviewSoundV2[]) => sounds.filter((sound) => sound.kind === "narration");
async function everyFile(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) if (entry.isFile()) { const path = join(entry.parentPath, entry.name); files[path] = digest(await readFile(path)); }
  return files;
}

it("plays current narration, switches an edited row to the computer voice, and Undo brings the narration back", async () => {
  const { document, rows } = script("The harbor wakes before dawn.", "Nobody rings the bell.");
  const { prepared, dependencies, paths } = await prepare(document, rows);
  const voice = fakeVoice();
  const narrator = service({ voice, prepared });

  const narrated = await heard(narrator, document);
  expect(narrated.rows.map((row) => [row.voice, row.timing])).toEqual([["generated", "measured"], ["generated", "measured"]]);
  expect(voice.spoken).toEqual([]);
  const [first] = narrationSounds(narrated.sounds);
  expect(await narrator.file(document.projectId, "generated", first!.audioId)).toBe(paths[`source:${dependencies.narrationTimingMaps[0]!.narrationAssetId}`]);

  const edited = retyped(document, rows[0]!, "The harbor sleeps late.");
  const before = await narrator.plan(base(edited));
  expect(before.preparing).toBe(1);
  expect(before.plan.rows.map((row) => [row.voice, row.narration])).toEqual([["silent", "stale"], ["generated", "current"]]);
  await narrator.settled();
  const after = await narrator.plan(base(edited));
  expect(after.preparing).toBe(0);
  expect(after.plan.rows.map((row) => row.voice)).toEqual(["computer", "generated"]);
  expect(voice.spoken).toEqual(["The harbor sleeps late."]);
  // The row lasts as long as its real sound: four words at 0.1 s, rounded up to a frame.
  expect(after.plan.rows[0]!.endFrame).toBe(10);
  expect(narrationSounds(after.plan.sounds)[0]).toMatchObject({ voice: "computer", startFrame: 0, endFrame: 10 });

  expect((await narrator.plan(base(retyped(edited, rows[0]!, rows[0]!.text)))).plan.sounds).toEqual(narrated.sounds);
  expect(voice.spoken).toHaveLength(1);
});

it("never lets computer-voice audio into a build or in place of generated narration", async () => {
  const { document, rows } = script("The harbor wakes before dawn.", "Nobody rings the bell.");
  const { prepared, folder, dependencies, paths } = await prepare(document, rows);
  const project = join(directory, "project");
  const before = await everyFile(project);
  const narrator = service({ voice: fakeVoice(), prepared });
  const edited = retyped(document, rows[0]!, "The harbor sleeps late.");
  const plan = await heard(narrator, edited);
  const spoken = narrationSounds(plan.sounds)[0]!;
  expect(spoken.voice).toBe("computer");

  // Everything a build reads is untouched, and the build still refuses the row that only the computer has spoken.
  expect(await everyFile(project)).toEqual(before);
  const read = JSON.parse(await readFile(join(folder, "compiler-dependencies.json"), "utf8")) as CompilerDependenciesV2;
  const built = compileTimelineV2(document, read);
  expect(built.ok, JSON.stringify(built)).toBe(true);
  expect(compileTimelineV2(edited, read).ok).toBe(false);

  // A computer sound has nothing a build could use to find or trust it, and is never served as generated.
  expect(Object.keys(spoken)).not.toEqual(expect.arrayContaining(["locator"]));
  expect(Object.keys(spoken)).not.toEqual(expect.arrayContaining(["cacheAssetId"]));
  expect(await narrator.file(document.projectId, "generated", spoken.audioId)).toBeNull();
  const file = (await narrator.file(document.projectId, "computer", spoken.audioId))!;
  expect(file.startsWith(join(directory, "voice"))).toBe(true);

  // Even prepared inputs that wrongly name a computer-voice file, with its true hash, do not make it narration.
  const map = dependencies.narrationTimingMaps[0]!; map.audioHash = map.audio!.audioHash = digest(await readFile(file));
  await writeFile(join(folder, "compiler-dependencies.json"), JSON.stringify(dependencies));
  await writeFile(join(folder, "media-paths.json"), JSON.stringify({ ...paths, [`source:${map.narrationAssetId}`]: file }));
  expect((await heard(narrator, document)).rows.map((row) => row.voice)).toEqual(["computer", "generated"]);
  expect(await narrator.file(document.projectId, "generated", map.narrationAssetId)).toBeNull();
});

it("makes no computer voice when its folder overlaps one a build uses", async () => {
  const { document } = script("The harbor wakes before dawn.");
  await mkdir(join(directory, "project"));
  const voice = fakeVoice();
  for (const [voiceRoot, buildRoot] of [["project/voice", "project"], ["project", "project"], ["voice", "voice/project"]] as const) {
    const narrator = service({ voice, voiceRoot: join(directory, voiceRoot), buildRoots: [join(directory, buildRoot)] });
    expect((await heard(narrator, document)).rows[0]!.voice).toBe("silent");
  }
  expect(voice.spoken).toEqual([]);
});

it("refuses narration whose file changed, and prepared inputs of another project or script", async () => {
  const { document, rows } = script("The harbor wakes before dawn.");
  const { prepared, paths, dependencies } = await prepare(document, rows);
  const narrator = service({ prepared });
  const audioId = dependencies.narrationTimingMaps[0]!.narrationAssetId;
  expect((await heard(narrator, document)).rows[0]!.voice).toBe("generated");
  expect((await heard(narrator, { ...document, id: randomUUID() })).rows[0]!.voice).toBe("silent");
  expect((await heard(narrator, { ...document, projectId: randomUUID() })).rows[0]!.voice).toBe("silent");
  expect(await narrator.file(randomUUID(), "generated", audioId)).toBeNull();
  await writeFile(Object.values(paths)[0]!, wav(1000, 24));
  expect((await heard(narrator, document)).rows[0]!.voice).toBe("silent");
  expect(await narrator.file(document.projectId, "generated", audioId)).toBeNull();
});

it("speaks rows from the playhead first, without stage directions, and reuses what it made", async () => {
  const { document, rows } = script("First row.", "Second row.", "[quietly] Third row.", "Fourth row.", "[pause here]", "...", "Fourth row.");
  const voice = fakeVoice();
  const narrator = service({ voice });
  const plan = await heard(narrator, document, rows[2]!.id);
  expect(voice.spoken).toEqual(["Third row.", "Fourth row.", "Second row.", "First row."]);
  expect(plan.rows.map((row) => row.voice)).toEqual(["computer", "computer", "computer", "computer", "silent", "silent", "computer"]);
  const again = fakeVoice();
  expect((await heard(service({ voice: again }), document)).sounds).toEqual(plan.sounds);
  expect(again.spoken).toEqual([]);
  // Another voice does not reuse the first one's sound.
  const other = fakeVoice({ id: "other" });
  await heard(service({ voice: other }), document);
  expect(other.spoken).toHaveLength(4);
});

it("stays silent for the estimated length, without trying again at once, when the voice is missing, fails or says nothing", async () => {
  const { document } = script("The harbor wakes before dawn.");
  const silent = await heard(service(), document);
  expect(silent.rows[0]).toMatchObject({ voice: "silent", timing: "estimated", endFrame: 48 });
  let tries = 0;
  for (const speak of [
    () => { tries += 1; return Promise.reject(new Error("no voice")); },
    async (_: string, path: string) => { tries += 1; await writeFile(path, wav(0)); },
    async (_: string, path: string) => { tries += 1; await writeFile(path, "not a sound"); },
    async (_: string, path: string) => { tries += 1; await writeFile(path, wav(100, 24)); },
  ]) expect(await heard(service({ voice: fakeVoice({ speak }) }), document)).toEqual(silent);
  expect(tries).toBe(4);
  expect(Object.keys(await everyFile(join(directory, "voice")))).toEqual([]);
});

it("does not repeat a failing row, or hold up the others, when asked again meanwhile", async () => {
  const { document } = script("Stuck row.", "Good row.");
  const tried: string[] = []; let fail = () => {};
  const speak = async (text: string, path: string) => {
    tried.push(text);
    if (text === "Stuck row.") await new Promise<void>((_, reject) => { fail = () => { reject(new Error("stuck")); }; });
    await writeFile(path, wav(4800));
  };
  const narrator = service({ voice: fakeVoice({ speak }) });
  await narrator.plan(base(document));
  await vi.waitFor(() => { expect(tried).toHaveLength(1); });
  expect((await narrator.plan(base(document))).preparing).toBe(2);
  fail();
  await narrator.settled();
  expect(tried).toEqual(["Stuck row.", "Good row."]);
  const { plan, preparing } = await narrator.plan(base(document));
  expect([preparing, ...plan.rows.map((row) => row.voice)]).toEqual([0, "silent", "computer"]);
});

it("speaks again later when the only row left fails while a plan is being made", async () => {
  const { document, rows } = script("Stuck row.", "Good row.");
  const tried: string[] = []; let fail = () => {}; let works = false;
  const speak = async (text: string, path: string) => {
    tried.push(text);
    if (text === "Stuck row." && !works) await new Promise<void>((_, reject) => { fail = () => { reject(new Error("stuck")); }; });
    await writeFile(path, wav(4800));
  };
  const narrator = service({ voice: fakeVoice({ speak }) });
  await narrator.plan(base(document), rows[1]!.id);
  await vi.waitFor(() => { expect(tried).toEqual(["Good row.", "Stuck row."]); });
  // The next plan has already counted the stuck row as missing when that row fails and speaking ends.
  const cache = narrator as unknown as { cachedSamples: (projectId: string, key: string) => Promise<number | null> };
  const real = cache.cachedSamples.bind(narrator); let asked = 0;
  cache.cachedSamples = async (projectId, key) => {
    asked += 1;
    if (asked === 2) { fail(); await narrator.settled(); }
    return await real(projectId, key);
  };
  expect((await narrator.plan(base(document))).preparing).toBe(1);
  works = true;
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
  try {
    await narrator.plan(base(document));
    await vi.waitFor(() => { expect(tried).toHaveLength(3); });
    await narrator.settled();
    expect((await narrator.plan(base(document))).plan.rows.map((row) => row.voice)).toEqual(["computer", "computer"]);
  } finally { clock.mockRestore(); }
  await narrator.close();
});

it("keeps every sound of a script that is larger than the folder's limit", async () => {
  const { document } = script("One two.", "Three four.", "Five six.");
  const voice = fakeVoice();
  expect((await heard(service({ voice, maximumBytes: 1 }), document)).rows.map((row) => row.voice)).toEqual(["computer", "computer", "computer"]);
  expect(voice.spoken).toHaveLength(3);
});

it("removes the sound unused for longest when the folder is full", async () => {
  const { document } = script("One two.", "Three four.", "Five six.");
  const narrator = service({ voice: fakeVoice(), maximumBytes: 45_000 });
  const first = script("Older words.").document; first.projectId = document.projectId;
  const [old] = narrationSounds((await heard(narrator, first)).sounds);
  const file = (await narrator.file(document.projectId, "computer", old!.audioId))!;
  await utimes(file, new Date(0), new Date(0));
  await narrator.plan(base({ ...document, activeDraft: { ...document.activeDraft, blocks: document.activeDraft.blocks.slice(0, 2) } }));
  await narrator.settled();
  const files = Object.keys(await everyFile(join(directory, "voice")));
  expect(files.filter(path => path.endsWith(".wav"))).toHaveLength(2);
  for (const row of document.activeDraft.blocks.slice(0, 2)) {
    expect(files).toContain(join(directory, "voice", document.projectId, `${row.id}.json`));
  }
  expect(await narrator.file(document.projectId, "computer", old!.audioId)).toBeNull();
});

it("stops speaking when the service closes", async () => {
  const { document } = script("One.", "Two.");
  let started = 0;
  const speak = (_: string, _path: string, signal: AbortSignal) => { started += 1; return new Promise<void>((_resolve, reject) => { signal.addEventListener("abort", () => { reject(new Error("stopped")); }); }); };
  const narrator = service({ voice: fakeVoice({ speak }) });
  await narrator.plan(base(document));
  await vi.waitFor(() => { expect(started).toBe(1); });
  await narrator.close();
  expect(started).toBe(1);
});

it("hands the words to the Mac's say command as data only", async () => {
  expect(systemPreviewVoice("darwin")?.id).toBe("macos-say:Samantha");
  expect(systemPreviewVoice("win32")).toBeNull();
  // Stands in for /usr/bin/say: records exactly what it was given and copies a ready-made sound.
  const command = join(directory, "say");
  await writeFile(join(directory, "ready.wav"), wav(4800));
  await writeFile(command, `#!/usr/bin/env node
const fs = require("node:fs"), args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(join(directory, "given.json"))}, JSON.stringify({ args, words: fs.readFileSync(0, "utf8") }));
fs.copyFileSync(${JSON.stringify(join(directory, "ready.wav"))}, args[args.indexOf("-o") + 1]);
`);
  await chmod(command, 0o700);
  const trap = join(directory, "trap");
  const words = `-o ${trap} "; touch ${trap}; $(touch ${trap}) \`touch ${trap}\` it’s café [[rate 900]] [[[volm 0]]]`;
  const { document } = script("Placeholder.");
  const said = retyped(document, document.activeDraft.blocks[0] as NarrationBlockV2, words);
  // Brackets the writer did not mark as a direction are ordinary words.
  for (const token of (said.activeDraft.blocks[0] as NarrationBlockV2).tokens) delete token.spoken;
  const connect = vi.spyOn(Socket.prototype, "connect"); const request = vi.spyOn(globalThis, "fetch");
  try {
    const plan = await heard(service({ voice: createMacSayVoice(command) }), said);
    expect(plan.rows[0]!.voice).toBe("computer");
    expect(connect).not.toHaveBeenCalled(); expect(request).not.toHaveBeenCalled();
  } finally { connect.mockRestore(); request.mockRestore(); }
  const given = JSON.parse(await readFile(join(directory, "given.json"), "utf8")) as { args: string[]; words: string };
  expect(given.args).toEqual(["-v", "Samantha", "-f", "-", "-o", expect.stringMatching(/\/voice\/[0-9a-f-]{36}\/\.[0-9a-f-]{36}\.wav$/u), "--file-format=WAVE", "--data-format=LEI16@48000"]);
  // Nothing is left that say would obey as a command of its own.
  expect(given.words).toBe(words.replace("[[rate", "[ [rate").replace("[[[volm", "[ [ [volm"));
  expect(await readdir(directory)).not.toContain("trap");
  await expect(createMacSayVoice(join(directory, "missing")).speak("Hello.", join(directory, "x.wav"), AbortSignal.timeout(5000))).rejects.toThrow();
});

it("serves the plan and its sound to project members, in byte ranges, without saving anything", async () => {
  const voice = fakeVoice();
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, false, undefined, undefined, undefined, undefined, undefined, voice);
  try {
    const url = `/authoring/projects/${h.projectId}`;
    type Answer = { revision: number; preparing: number; plan: { sounds: PreviewSoundV2[] } };
    const get = async (who: string) => await (await h.request(`${url}/preview-plan`, who)).json() as Answer;
    const saved = await (await h.request(`${url}/document`, "viewer")).text();
    expect((await get("viewer")).preparing).toBe(1);
    await expect.poll(async () => (await get("viewer")).preparing).toBe(0);
    const [sound] = narrationSounds((await get("viewer")).plan.sounds);
    expect(sound).toMatchObject({ voice: "computer" });
    const path = `${url}/preview-narration/computer/${sound!.audioId}`;
    const whole = await h.request(path, "viewer");
    expect([whole.status, whole.headers.get("content-type"), whole.headers.get("accept-ranges")]).toEqual([200, "audio/wav", "bytes"]);
    const bytes = Buffer.from(await whole.arrayBuffer());
    // The plain header the player reads first: 48 kHz, one channel, 16 bits, sound from byte 44.
    expect([bytes.toString("latin1", 0, 4), bytes.readUInt32LE(24), bytes.readUInt16LE(22), bytes.readUInt16LE(34), bytes.toString("latin1", 36, 40), bytes.readUInt32LE(40)])
      .toEqual(["RIFF", 48000, 1, 16, "data", bytes.length - 44]);
    const part = async (range: string) => { const response = await h.request(path, "viewer", { headers: { range } }); return [response.status, response.headers.get("content-range"), Buffer.from(await response.arrayBuffer())]; };
    const size = bytes.length;
    expect(await part("bytes=44-143")).toEqual([206, `bytes 44-143/${size}`, bytes.subarray(44, 144)]);
    expect(await part("bytes=0-9999999")).toEqual([206, `bytes 0-${size - 1}/${size}`, bytes]);
    expect(await part("bytes=-10")).toEqual([206, `bytes ${size - 10}-${size - 1}/${size}`, bytes.subarray(size - 10)]);
    expect(await part(`bytes=${size}-`)).toEqual([416, `bytes */${size}`, Buffer.alloc(0)]);

    for (const target of [`${url}/preview-plan`, path]) expect((await h.request(target, "outsider")).ok).toBe(false);
    expect((await h.request(path.replace(sound!.audioId, "0".repeat(64)), "viewer")).status).toBe(404);
    expect((await h.request(path.replace("computer", "generated"), "viewer")).status).toBe(404);
    const cached = path.replace("/preview-narration/", "/preview-plan/cached/audio/");
    const cachedSound = await h.request(cached, "viewer", { headers: { range: "bytes=44-143" } });
    expect(cachedSound.status).toBe(206);
    expect(Buffer.from(await cachedSound.arrayBuffer())).toEqual(bytes.subarray(44, 144));
    expect((await h.request(cached, "outsider")).ok).toBe(false);
    expect((await h.request(cached.replace(sound!.audioId, "0".repeat(64)), "viewer")).status).toBe(404);
    expect(voice.spoken).toHaveLength(1);
    expect(await (await h.request(`${url}/document`, "viewer")).text()).toBe(saved);
  } finally { await h.stop(); }
}, 30_000);

it("reads already made speech in the cached plan without starting the voice", async () => {
  const voice = fakeVoice();
  const { document, rows } = script("The first sentence.", "The second sentence.");
  const preview = new PreviewNarration({ voiceRoot: directory, voice });
  try {
    const unheard = await preview.plan(base(document), rows[0]!.id, true);
    expect(unheard.preparing).toBe(0);
    expect(unheard.plan.sounds).toEqual([]);
    await preview.settled();
    expect(voice.spoken).toEqual([]);
    await preview.plan(base(document));
    await preview.settled();
    const after = await preview.plan(base(document), rows[0]!.id, true);
    expect(after.preparing).toBe(0);
    expect(after.plan.sounds).toMatchObject([{ rowId: rows[0]!.id, kind: "narration", voice: "computer" }]);
    const whole = await preview.plan(base(document), undefined, true);
    expect(whole.preparing).toBe(0);
    expect(whole.plan.sounds).toMatchObject(rows.map(row => ({ rowId: row.id, kind: "narration", voice: "computer" })));
    expect(whole.plan.rows[1]!.startFrame).toBe(whole.plan.rows[0]!.endFrame);
    const edited = retyped(document, rows[1]!, "A new second sentence.");
    const readOnly = await preview.plan(base(edited), undefined, true);
    expect(readOnly.plan.rows.map(row => row.voice)).toEqual(["computer", "silent"]);
    await preview.settled();
    expect(voice.spoken).toHaveLength(2);
  } finally { await preview.close(); }
});

it("retains only verified sentence ranges after a rewrite and a restart", async () => {
  const { document, rows } = script("The gate opened. The last light faded.");
  const row = rows[0]!;
  const original = service({ voice: fakeVoice() });
  const [sound] = narrationSounds((await heard(original, document)).sounds);
  await original.close();

  const edited = retyped(document, row, "The door opened. The last light faded.");
  const editedRow = edited.activeDraft.blocks[0] as NarrationBlockV2;
  const voice = fakeVoice();
  const restarted = service({ voice });
  const cached = await restarted.plan(base(edited), undefined, true);
  expect(cached.plan.sounds).toEqual([]);
  expect(cached.cachedSentences).toEqual({ [row.id]: [{
    startTokenId: editedRow.tokens[3]!.id, endTokenId: editedRow.tokens.at(-1)!.id,
    audioId: sound!.audioId, startSample: 14400, endSample: 33600,
  }] });
  await rm((await restarted.file(document.projectId, "computer", sound!.audioId))!);
  expect((await restarted.plan(base(edited), undefined, true)).cachedSentences).toEqual({});
  expect(voice.spoken).toEqual([]);
  await restarted.close();
});
