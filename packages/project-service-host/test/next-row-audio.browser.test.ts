import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ResearchReadError } from "@vera/contracts/research-clip-client";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { actAndHold, caret, interceptable, narration, opened, shows, status } from "./next-live-studio.js";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const fixture = new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url);
const visualFixture = new URL("../../../tests/data/authoring_v2/issue_173/compiler/visual-only-image-still-25fps-default.input.golden.json", import.meta.url);

function silentWav() {
  const wav = Buffer.alloc(44 + 48_000 * 2);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(48_000, 24); wav.writeUInt32LE(96_000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
  return wav;
}

it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
  "#2318 saves and undoes row-start audio at $width × $height and refuses stale or Viewer placement", async viewport => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "vera-row-audio-")));
    try {
      const { document } = JSON.parse(await readFile(fixture, "utf8")) as { document: ScriptDocumentV2 };
      const spoken = narration("A spoken row.");
      const pictures = JSON.parse(await readFile(visualFixture, "utf8")) as { document: ScriptDocumentV2 };
      const visual = pictures.document.activeDraft.blocks.find(row => row.type === "visual_only")!;
      document.activeDraft.blocks = [spoken, visual];
      const wav = silentWav();
      const selection = { researchProjectId: randomUUID(), itemId: randomUUID(), sourceId: randomUUID(),
        itemVersion: 3, sourceVersion: 2, title: "Synthetic bed", startMs: 0, endMs: 1000,
        playbackHash: "sha256:" + createHash("sha256").update(wav).digest("hex") };
      let audioChanged = false;
      const catalog = {
        projects: () => Promise.resolve([{ id: selection.researchProjectId, name: "Synthetic Research" }]),
        clips: () => Promise.resolve([]),
        clip: () => Promise.reject(new Error("No clips in this fixture.")),
        audioSelections: () => Promise.resolve({ audio: [{ status: "candidate" as const,
          selection: { ...selection, role: "music" as const } }], nextOffset: null }),
        audioPreparationSelection: () => audioChanged
          ? Promise.reject(new ResearchReadError(409, "The saved audio selection changed."))
          : Promise.resolve({ role: "music" as const, mimeType: "audio/wav", selection }),
        musicPlayback: () => Promise.resolve(wav),
      };
      const python = process.env.VERA_PROOF_PYTHON ?? join(repository, ".venv", "bin", "python");
      const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        false, undefined, undefined, {
          accountResearchCatalog: () => catalog,
          researchMedia: { projectId: document.projectId, mediaRoot: root, cwd: repository, python },
        }, document);
      await opened(h, async ({ open }) => {
        const page = await open("owner", "", async page => {
          await page.setViewportSize(viewport);
          await interceptable(page);
        });
        const read = () => h.documents.getDocument(h.projectId, h.actors.owner!);
        const picker = page.getByRole("dialog", { name: /Add audio bed at the start of/u });
        const choose = picker.getByRole("button", { name: /Synthetic bed/u });
        const openPicker = async (rowId: string, label: string) => {
          await page.locator(`[data-rowmenu="${rowId}"]`).click();
          await page.getByRole("menuitem").filter({ hasText: label }).click();
          await picker.waitFor({ timeout: 2500 });
          await choose.waitFor();
        };
        const spokenLabel = "Add audio bed starting in this row";
        const wordlessLabel = "Add audio starting at this row’s start";
        for (const [rowId, label] of [[spoken.id, spokenLabel], [visual.id, wordlessLabel]] as const) {
          const before = await read();
          await openPicker(rowId, label);
          await picker.getByRole("button", { name: "Cancel", exact: true }).press("Escape");
          await picker.waitFor({ state: "detached" });
          expect(await read()).toEqual(before);

          await openPicker(rowId, label);
          await choose.click();
          const count = before.document.rowAudioSpans?.length ?? 0;
          await expect.poll(async () => (await read()).document.rowAudioSpans?.length).toBe(count + 1);
          const saved = await read();
          const cue = saved.document.rowAudioSpans!.at(-1)!;
          expect(cue).toMatchObject({ startRowId: rowId, endRowId: rowId, source: { researchSelection: selection } });
          expect(cue.timing).toBeUndefined();
          expect(saved.document.activeDraft).toEqual(before.document.activeDraft);
          await page.locator(`[data-bed-face="${cue.id}"]`).waitFor();
          const undo = page.locator("[data-undo]");
          expect(await undo.getAttribute("title")).toBe("Undo Add audio bed (Cmd/Ctrl+Z)");
          await undo.click();
          await expect.poll(async () => (await read()).document.rowAudioSpans ?? []).toEqual(before.document.rowAudioSpans ?? []);

          await openPicker(rowId, label);
          await choose.click();
          await expect.poll(async () => (await read()).document.rowAudioSpans?.length).toBe(count + 1);
          const retained = await read();
          await page.reload();
          await page.locator(`[data-bed-face="${retained.document.rowAudioSpans!.at(-1)!.id}"]`).waitFor();
          expect(await read()).toEqual(retained);
        }

        const beforeRefusal = await read();
        await openPicker(spoken.id, spokenLabel);
        audioChanged = true;
        await choose.click();
        await expect.poll(() => status(page)).toContain("The saved audio selection changed.");
        expect(await read()).toEqual(beforeRefusal);
        audioChanged = false;

        const peer = await open("editor");
        await openPicker(spoken.id, spokenLabel);
        const held = await actAndHold(page, "command", "Add audio", () => choose.click());
        try {
          await caret(peer, spoken.id, spoken.text.length);
          await peer.keyboard.type(" Changed.");
          await expect.poll(async () => (await read()).document.activeDraft.blocks[0]).toMatchObject({ text: "A spoken row. Changed." });
          await shows(page, ["A spoken row. Changed."]);
        } finally { await held.continue(); }
        await expect.poll(() => status(page)).toMatch(/changed|could not be confirmed/iu);
        expect((await read()).document.rowAudioSpans).toEqual(beforeRefusal.document.rowAudioSpans);

        const viewer = await open("viewer");
        expect(await viewer.locator("[data-rowmenu]:not([data-z20-unwired]), .row-music-picker").count()).toBe(0);
        expect((await read()).document.rowAudioSpans).toEqual(beforeRefusal.document.rowAudioSpans);
      });
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 90_000);
