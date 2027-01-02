import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createResearchClient, ResearchReadError } from "@vera/contracts/research-clip-client";
import type { DirectionBlock, ScriptDocumentV2 } from "@vera/contracts/v2";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { actAndHold, caret, interceptable, narration, opened, prose, status } from "./next-live-studio.js";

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
  "#2318 saves and undoes row-start audio and refuses untimed, stale or read-only placement at $width × $height", async viewport => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "vera-row-audio-")));
    try {
      const { document } = JSON.parse(await readFile(fixture, "utf8")) as { document: ScriptDocumentV2 };
      const spoken = narration("A spoken row.");
      const blank = narration("");
      const direction: DirectionBlock = { type: "direction", id: randomUUID(), orderKey: "direction",
        text: "[Camera pans]", buildBehavior: "none", version: 1 };
      const pictures = JSON.parse(await readFile(visualFixture, "utf8")) as { document: ScriptDocumentV2 };
      const visual = pictures.document.activeDraft.blocks.find(row => row.type === "visual_only")!;
      document.activeDraft.blocks = [spoken, visual, blank, direction];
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
        let holdUpdates = false;
        const updates: Array<() => void> = [];
        const releaseUpdates = () => {
          holdUpdates = false;
          updates.splice(0).forEach(deliver => deliver());
        };
        const page = await open("owner", "", async page => {
          await page.setViewportSize(viewport);
          await interceptable(page);
          await page.routeWebSocket(/\/collaboration/u, browser => {
            browser.connectToServer().onMessage(message => {
              if (holdUpdates) updates.push(() => browser.send(message));
              else browser.send(message);
            });
          });
        });
        const read = () => h.documents.getDocument(h.projectId, h.actors.owner!);
        const picker = page.getByRole("dialog", { name: /Add audio bed at the start of/u });
        const choose = picker.getByRole("button", { name: /Synthetic bed/u });
        const selectAudio = async (rowId: string, label: string) => {
          await page.locator(`[data-rowmenu="${rowId}"]`).click();
          await page.getByRole("menuitem").filter({ hasText: label }).click();
        };
        const openPicker = async (rowId: string, label: string) => {
          await selectAudio(rowId, label);
          await picker.waitFor({ timeout: 2500 });
          await choose.waitFor();
        };
        const spokenLabel = "Add audio bed starting in this row";
        const wordlessLabel = "Add audio starting at this row’s start";
        const toast = page.locator("[data-cmt-toast]");
        for (const [rowId, label] of [[spoken.id, spokenLabel], [visual.id, wordlessLabel]] as const) {
          const before = await read();
          await openPicker(rowId, label);
          await picker.getByRole("button", { name: "Cancel", exact: true }).press("Escape");
          await picker.waitFor({ state: "detached" });
          expect(await read()).toEqual(before);

          await openPicker(rowId, label);
          await choose.click();
          await toast.filter({ hasText: "Add audio bed completed." }).waitFor();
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
          await toast.filter({ hasText: "Add audio bed completed." }).waitFor();
          await expect.poll(async () => (await read()).document.rowAudioSpans?.length).toBe(count + 1);
          const retained = await read();
          await page.reload();
          await page.locator(`[data-bed-face="${retained.document.rowAudioSpans!.at(-1)!.id}"]`).waitFor();
          expect(await read()).toEqual(retained);
        }

        for (const row of [blank, direction]) {
          const before = await read();
          await selectAudio(row.id, wordlessLabel);
          expect(await toast.innerText()).toContain("This row has no timed start.");
          expect(await picker.count()).toBe(0);
          expect(await read()).toEqual(before);
          await toast.getByRole("button", { name: "Dismiss notification" }).click();
        }

        const beforeRefusal = await read();
        await openPicker(spoken.id, spokenLabel);
        audioChanged = true;
        await choose.click();
        await expect.poll(() => status(page)).toContain("The saved audio selection changed.");
        expect(await read()).toEqual(beforeRefusal);
        audioChanged = false;

        // Test a delayed answer and a lost answer after the same guarded save has reached storage.
        for (const loseAnswer of [false, true]) {
          await openPicker(spoken.id, spokenLabel);
          const held = await actAndHold(page, "document", "the audio save", async () => {
            await choose.click();
          });
          expect(held.request().method()).toBe("PUT");
          holdUpdates = true;
          try {
            const response = await held.fetch({ headers: { ...await held.request().allHeaders(), "sec-fetch-site": "same-origin" } });
            expect(response.ok(), `audio save returned ${response.status()}`).toBe(true);
            const saved = await read();
            const cue = saved.document.rowAudioSpans!.at(-1)!;
            expect(saved.document.rowAudioSpans).toHaveLength(beforeRefusal.document.rowAudioSpans!.length + 1);
            await expect.poll(() => updates.length).toBeGreaterThan(0);
            expect(await page.locator(`[data-bed-face="${cue.id}"]`).count()).toBe(0);
            expect(await toast.filter({ hasText: /completed/u }).count()).toBe(0);
            if (loseAnswer) {
              const retried = page.waitForResponse(reply => reply.url().endsWith("/document") && reply.request().method() === "PUT");
              await held.abort();
              const replay = await retried;
              expect(replay.request().postDataJSON()).toEqual(held.request().postDataJSON());
              expect(replay.ok()).toBe(true);
              expect(await replay.json()).toMatchObject({ duplicateDelivery: true, revision: saved.revision });
            } else await held.fulfill({ response });
            releaseUpdates();
            await toast.filter({ hasText: "Add audio bed completed." }).waitFor();
            await page.locator(`[data-bed-face="${cue.id}"]`).waitFor();
          } finally { releaseUpdates(); }
          await toast.getByRole("button", { name: "Undo", exact: true }).click();
          await expect.poll(async () => (await read()).document.rowAudioSpans).toEqual(beforeRefusal.document.rowAudioSpans);
        }

        const peer = await open("editor");
        await openPicker(spoken.id, spokenLabel);
        const held = await actAndHold(page, "command", "Add audio", () => choose.click());
        holdUpdates = true;
        try {
          await caret(peer, spoken.id, spoken.text.length);
          await peer.keyboard.type(" Changed.");
          await expect.poll(async () => (await read()).document.activeDraft.blocks.find(row => row.id === spoken.id),
            { timeout: 10_000 }).toMatchObject({ text: "A spoken row. Changed." });
          const peerSaved = await read();
          await expect.poll(() => updates.length).toBeGreaterThan(0);
          expect(await prose(page, spoken.id).innerText()).toBe(spoken.text);
          const refused = page.waitForResponse(response => response.url().endsWith("/document") &&
            response.request().method() === "PUT");
          await held.continue();
          expect((await refused).status()).toBe(409);
          expect(await prose(page, spoken.id).innerText()).toBe(spoken.text);
          await expect.poll(() => status(page)).toContain("The script changed. Choose audio again.");
          expect(await read()).toEqual(peerSaved);
        } finally { releaseUpdates(); }
        await expect.poll(() => prose(page, spoken.id).innerText()).toBe("A spoken row. Changed.");
        expect((await read()).document.rowAudioSpans).toEqual(beforeRefusal.document.rowAudioSpans);
        const viewer = await open("viewer");
        expect(await viewer.locator("[data-rowmenu]:not([data-z20-unwired]), .row-music-picker").count()).toBe(0);
        expect((await read()).document.rowAudioSpans).toEqual(beforeRefusal.document.rowAudioSpans);
      });
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 90_000);

it("places music uploaded to Research from the row menu, and explains an old short preview", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "vera-uploaded-audio-")));
  try {
    const { document } = JSON.parse(await readFile(fixture, "utf8")) as { document: ScriptDocumentV2 };
    const spoken = narration("A spoken row.");
    document.activeDraft.blocks = [spoken];
    const wav = silentWav();
    const hash = createHash("sha256").update(wav).digest("hex");
    const projectId = randomUUID();
    const record = (title: string, originalSha256: string) => ({ itemId: randomUUID(), sourceId: randomUUID(), title, originalSha256 });
    const uploaded = record("Uploaded theme", hash), preview = record("Older theme", "b".repeat(64));
    const sounds = [uploaded, preview];
    const item = (sound: typeof uploaded) => ({ id: sound.itemId, projectId, sourceId: sound.sourceId, version: 1, kind: "audio",
      content: { title: sound.title, startMs: 0, endMs: 1000 } });
    // Real client, real manifests: only Research's answers are synthetic.
    const catalog = createResearchClient({ bearer: "research-fixture", request: input => {
      const { pathname } = new URL(input instanceof Request ? input.url : input);
      const base = "/api/projects/" + projectId;
      if (pathname === "/api/projects") return Promise.resolve(Response.json([{ id: projectId, name: "Synthetic Research" }]));
      if (pathname === base + "/items") return Promise.resolve(Response.json(sounds.map(item)));
      for (const sound of sounds) {
        if (pathname === base + "/items/" + sound.itemId) return Promise.resolve(Response.json(item(sound)));
        if (pathname === base + "/sources/" + sound.sourceId) return Promise.resolve(Response.json({
          id: sound.sourceId, projectId, kind: "audio", version: 1, bibliography: {}, details: {} }));
        if (pathname === base + "/audio/" + sound.sourceId) return Promise.resolve(Response.json({
          durationMs: 1000, playbackDurationMs: 1000, mimeType: "audio/wav", peaks: Array<number>(256).fill(0),
          playbackSha256: hash, origin: { kind: "file", originalSha256: sound.originalSha256 } }));
        if (pathname === base + "/audio/" + sound.sourceId + "/playback") return Promise.resolve(
          new Response(new Uint8Array(wav), { headers: { "Content-Type": "audio/wav" } }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    } });
    const python = process.env.VERA_PROOF_PYTHON ?? join(repository, ".venv", "bin", "python");
    const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      false, undefined, undefined, {
        accountResearchCatalog: () => ({ ...catalog, clips: () => Promise.resolve([]) }),
        researchMedia: { projectId: document.projectId, mediaRoot: root, cwd: repository, python },
      }, document);
    await opened(h, async ({ open }) => {
      const page = await open("owner", "");
      await page.locator(`[data-rowmenu="${spoken.id}"]`).click();
      await page.getByRole("menuitem").filter({ hasText: "Add audio bed starting in this row" }).click();
      const picker = page.getByRole("dialog", { name: /Add audio bed at the start of/u });
      await picker.getByText("Older theme · 0–1 s · Only a short preview was kept. Add this file to Research again.").waitFor();
      expect(await picker.getByRole("button", { name: /Older theme/u }).count()).toBe(0);
      await picker.getByRole("button", { name: /Uploaded theme/u }).click();
      await page.locator("[data-cmt-toast]").filter({ hasText: "Add audio bed completed." }).waitFor();
      const spans = (await h.documents.getDocument(h.projectId, h.actors.owner!)).document.rowAudioSpans!;
      expect(spans).toHaveLength(1);
      expect(spans[0]).toMatchObject({ startRowId: spoken.id, source: { researchSelection: {
        itemId: uploaded.itemId, playbackHash: "sha256:" + hash } } });
      await page.locator(`[data-bed-face="${spans[0]!.id}"]`).waitFor();
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
