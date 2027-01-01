import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyRowEditV2 } from "@vera/contracts/authoring-v2-rows";
import { introOutroItemV2, introOutroRowV2, outroMusicStartV2, type IntroOutroCommandV2 } from "@vera/contracts/authoring-v2-intro-outro";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { afterEach, describe, expect, it } from "vitest";
import { defaultOutroStart, introMusic, introOutroRow, lengthText, outroMusic } from "../browser/next/z83-intro-outro-model.js";
import { readIntroOutroShow } from "../src/intro-outro-authoring.js";
import { accountFixture } from "./account-fixture.js";
import { flat, showFolder } from "./intro-outro-show.js";
import { narration } from "./next-live-studio.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

describe("the show's version and pictures (#2558)", () => {
  it("serves members the version without its private build files, and takes a bubble picture from an editor only", async () => {
    const root = await showFolder();
    roots.push(root);
    const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, root);
    try {
      const path = `/authoring/projects/${h.projectId}`;
      const shown = await h.request(path + "/intro-outro", "viewer");
      const show = await shown.json() as { current: string; versions: { name: string }[] };
      expect([shown.status, show.current, show.versions[0]!.name]).toEqual([200, "made-up-show-1", "Made-up Show 2025"]);
      expect(JSON.stringify(show)).not.toMatch(/private|sha256|\.png/u);
      const closing = await h.request(path + "/intro-outro/made-up-show-1/closing", "viewer");
      expect([closing.status, closing.headers.get("content-type")]).toEqual([200, "image/png"]);
      expect((await h.request(path + "/intro-outro/another-show/closing", "viewer")).status).toBe(404);
      expect((await h.request(path + "/intro-outro", "outsider")).status).not.toBe(200);

      const bytes = flat([200, 90, 60, 255]);
      const upload = async (who: string, type = "image/png") => await h.request(path + "/intro-picture", who, { method: "POST",
        headers: { "content-type": type, "x-vera-image-name": encodeURIComponent("Guest photo.png") }, body: new Uint8Array(bytes) });
      expect((await upload("viewer")).status).toBe(403);
      expect((await upload("editor", "image/svg+xml")).status).toBe(415);
      const { picture } = await (await upload("editor")).json() as { picture: { artifactId: string; width: number } };
      expect(picture).toMatchObject({ width: 160, height: 90, provenance: { origin: "local_import", originalFilename: "Guest photo.png" } });
      const back = await h.request(path + "/intro-picture/" + picture.artifactId, "viewer");
      expect(Buffer.from(await back.arrayBuffer()).equals(bytes)).toBe(true);
      expect((await h.request(path + "/intro-picture/" + randomUUID(), "viewer")).status).toBe(404);
    } finally { await h.stop(); }
  }, 60_000);

  it("offers nothing without a set-up show, and never half of a broken one", async () => {
    const h = await accountFixture();
    try {
      expect(await (await h.request(`/authoring/projects/${h.projectId}/intro-outro`, "editor")).json()).toEqual({ current: null, versions: [] });
    } finally { await h.stop(); }
    const version = { id: "a", name: "A", intro: {}, outro: {} };
    for (const bad of [null, {}, { current: "a", versions: [version] }, { current: "b", versions: [] }]) expect(readIntroOutroShow(bad)).toBeNull();
  }, 60_000);
});

describe("setting a show up by hand", () => {
  it("writes one named version the host accepts, and never rewrites it", async () => {
    const { setUpIntroOutro } = await import(new URL("../../../scripts/set-up-intro-outro.mjs", import.meta.url).href) as {
      setUpIntroOutro: (file: string, root: string, seconds: () => Promise<number>) => Promise<{ versions: { id: string }[] }> };
    const root = await mkdtemp(join(tmpdir(), "vera-2558-setup-"));
    roots.push(root);
    for (const name of ["bubble.png", "second.jpg", "closing.jpg", "one.mov", "two.mov", "end.mov", "in.wav", "out.wav"]) await writeFile(join(root, name), name);
    const version = { id: "made-up-2025", name: "Made-up 2025",
      intro: { shots: ["one.mov", "two.mov"], shotSeconds: [4, 2.5], title: "Bubble", music: "in.wav", musicLeadSeconds: 1,
        pictures: { bubble: "bubble.png", second: "second.jpg" }, bubble: { left: 60, top: 40, width: 50 } },
      outro: { animation: "end.mov", music: "out.wav", hitSeconds: 90, startSeconds: 23, fadeInSeconds: 1, pictures: { closing: "closing.jpg" } } };
    const file = join(root, "version.json");
    await writeFile(file, JSON.stringify(version));
    await setUpIntroOutro(file, root, () => Promise.resolve(12.5));
    const show = readIntroOutroShow(JSON.parse(await readFile(join(root, "intro-outro/versions.json"), "utf8")));
    expect(show).toMatchObject({ current: "made-up-2025", versions: [{ intro: { seconds: 6.5, musicSeconds: 12.5 },
      resolve: { shots: [{ path: join(root, "one.mov"), seconds: 12.5 }, { path: join(root, "two.mov") }] } }] });
    await expect(setUpIntroOutro(file, root, () => Promise.resolve(1))).rejects.toThrow("already set up");
    await writeFile(file, JSON.stringify({ ...version, id: "made-up-2026" }));
    expect((await setUpIntroOutro(file, root, () => Promise.resolve(1))).versions.map(({ id }) => id)).toEqual(["made-up-2025", "made-up-2026"]);
  });
});

describe("an animation given as rendered pictures", () => {
  it("becomes one movie, and a gap in the numbers is refused", async () => {
    type Make = (folder: string, movie: string, rate: number) => Promise<void>;
    const { setUpIntroOutro } = await import(new URL("../../../scripts/set-up-intro-outro.mjs", import.meta.url).href) as {
      setUpIntroOutro: (file: string, root: string, seconds: () => Promise<number>, make?: Make) => Promise<{ versions: { resolve: { closing: { path: string } } }[] }> };
    const root = await mkdtemp(join(tmpdir(), "vera-2559-setup-"));
    roots.push(root);
    for (const name of ["a.png", "one.mov", "in.wav"]) await writeFile(join(root, name), name);
    await mkdir(join(root, "end"));
    for (const n of [0, 1, 3]) await writeFile(join(root, "end", `end_0000${n}.png`), "x");
    const file = join(root, "version.json");
    await writeFile(file, JSON.stringify({ id: "made-up-2025", name: "Made-up 2025", framesPerSecond: 30,
      intro: { shots: ["one.mov", "one.mov"], shotSeconds: [4, 2.5], title: "Bubble", music: "in.wav", musicLeadSeconds: 1,
        pictures: { bubble: "a.png", second: "a.png" }, bubble: { left: 60, top: 40, width: 50 } },
      outro: { animation: "end", music: "in.wav", hitSeconds: 90, startSeconds: 23, fadeInSeconds: 1, pictures: { closing: "a.png" } } }));
    const seconds = () => Promise.resolve(12.5);
    await expect(setUpIntroOutro(file, root, seconds)).rejects.toThrow("not numbered in one run: end_00003.png");
    const made: unknown[] = [];
    const show = await setUpIntroOutro(file, root, seconds, async (folder, movie, rate) => {
      made.push([folder, rate]);
      await writeFile(movie, "movie");
    });
    expect(made).toEqual([[join(root, "end"), 30]]);
    expect(show.versions[0]!.resolve.closing.path).toBe(join(root, "intro-outro/made-up-2025-closing.mov"));
  });
});

describe("the browser's estimates", () => {
  const show = { intro: { seconds: 6.6, musicLeadSeconds: 1.0667, musicSeconds: 8 }, outro: { hitSeconds: 10, startSeconds: 5 } };
  const script = (texts: string[]) => ({ id: randomUUID(), projectId: randomUUID(), rowEditRevision: 0,
    activeDraft: { id: randomUUID(), blocks: texts.map(narration), supportingItems: [] } }) as unknown as ScriptDocumentV2;

  it("lines the Intro's music up around its row and picks the Outro's sentence", () => {
    // 150 words a minute is 0.4 seconds a word.
    const document = script(["One two three four five.", "", "Six seven eight nine ten.", "The end."]);
    const [, titles, , ending] = document.activeDraft.blocks;
    const intro = { id: randomUUID(), kind: "intro" as const, rowId: titles!.id, version: { id: "a", name: "A" },
      placement: { size: 100, x: 0, y: 0, rotation: 0, photoBoost: 100 } };
    document.introOutro = [intro];
    const music = introMusic(document, intro, show, 150);
    expect([music.start!.text, music.end!.text]).toEqual(["three", "Six"]);
    const start = defaultOutroStart(document, show, ending!.id, 150);
    expect(document.activeDraft.blocks.flatMap(row => row.type === "narration" ? row.tokens : []).find(token => token.id === start)?.value).toBe("Six");
    expect([lengthText(1), lengthText(23.4), lengthText(96.0075)]).toEqual(["1 second", "23 seconds", "1:36"]);
  });

  it("finds the same start as the save does, whatever was deleted, and names the first sentence that fits", () => {
    const document = script(["One two three. Four five six.", "Seven eight.", "The end."]);
    const [first, , ending] = document.activeDraft.blocks;
    const token = first!.type === "narration" ? first!.tokens[3]!.id : "";
    const command: IntroOutroCommandV2 = { kind: "edit_intro_outro", edit: { action: "add_outro", rowId: ending!.id, version: { id: "a", name: "A" }, startTokenId: token } };
    const base = { ...document, schemaVersion: "script-document/v2" } as unknown as ScriptDocumentV2;
    // Only the record matters here, so the edit runs on the bare helper document.
    const added = structuredClone(base);
    added.introOutro = [{ id: randomUUID(), kind: "outro", rowId: ending!.id, version: { id: "a", name: "A" }, musicStart: {
      blockId: first!.id, tokenId: token, quotedWord: "Four", wordsBefore: 3,
      followingTokenIds: first!.type === "narration" ? first!.tokens.slice(4).map(word => word.id) : [], nextBlockId: document.activeDraft.blocks[1]!.id } }];
    expect(applyRowEditV2(base, 1, command).ok).toBe(false);
    for (const [from, count] of [[0, 0], [0, 2], [3, 1], [2, 2], [3, 3]] as const) {
      const edited = structuredClone(added), row = edited.activeDraft.blocks[0]!;
      if (row.type === "narration") row.tokens.splice(from, count);
      const outro = introOutroItemV2(edited, "outro")!, saved = outroMusicStartV2(edited, outro)!;
      const shown = outroMusic(edited, outro, show, 150)!;
      expect([shown.word.tokenId, shown.moved !== null]).toEqual([saved.tokenId, saved.moved]);
    }
    const early = outroMusic(added, added.introOutro[0]!, { ...show, outro: { hitSeconds: 1, startSeconds: 1 } }, 150)!;
    expect([early.short, early.silent.map(word => word.text).join(" "), early.fix.text]).toEqual([true, "Four five six.", "Seven eight."]);
    for (const row of document.activeDraft.blocks) expect(introOutroRow(row)).toBe(introOutroRowV2(row));
  });

  it("never starts the Outro's music in the middle of a sentence split across rows", () => {
    const words = (count: number) => Array.from({ length: count }, () => "word").join(" ");
    // The ideal start falls inside the second row, whose first word begins a sentence only if the first row ended.
    const rows = [`I began. ${words(20)}`, `${words(56)}.`, "The end."].map(narration);
    const document = { activeDraft: { blocks: rows, supportingItems: [] } } as unknown as ScriptDocumentV2;
    const starts = (ending: string) => {
      rows[0]!.text = `I began. ${words(20)}${ending}`;
      return defaultOutroStart(document, show, rows[2]!.id, 150);
    };
    expect(starts("")).toBe(rows[0]!.tokens[2]!.id);
    expect(starts(".")).toBe(rows[1]!.tokens[0]!.id);
    // A silent stage direction neither hides the ending before it nor makes one of its own.
    const direct = (ending: string) => {
      const first = rows[0]!, start = first.text.length - first.text.split("word").at(-1)!.length;
      first.tokens = first.tokens.slice(0, 22);
      const at = start + ending.indexOf("beat");
      first.tokens.push({ id: randomUUID(), value: "beat.", startOffset: at, endOffset: at + 5, spoken: false });
      return starts(ending);
    };
    expect(direct(". [beat.]")).toBe(rows[1]!.tokens[0]!.id);
    expect(direct(" [beat.]")).toBe(rows[0]!.tokens[2]!.id);
    // Spoken words can stand in brackets and quotes too.
    for (const ending of [" “[Stop!]”", " [Stop!]", " (“Stop!”)", "!” [beat]"]) {
      rows[0] = narration(`I began. ${words(20)}${ending}`);
      for (const token of rows[0].tokens) if (token.value === "[beat]") token.spoken = false;
      expect(defaultOutroStart({ activeDraft: { blocks: rows, supportingItems: [] } } as unknown as ScriptDocumentV2, show, rows[2]!.id, 150), ending)
        .toBe(rows[1]!.tokens[0]!.id);
    }
    // The same inside one row.
    const inside = narration(`${words(3)}. [beat] Next ${words(56)}.`);
    inside.tokens.find(token => token.value === "[beat]")!.spoken = false;
    const single = { activeDraft: { blocks: [inside, rows[2]!], supportingItems: [] } } as unknown as ScriptDocumentV2;
    expect(defaultOutroStart(single, show, rows[2]!.id, 150)).toBe(inside.tokens.find(token => token.value === "Next")!.id);
  });
});
