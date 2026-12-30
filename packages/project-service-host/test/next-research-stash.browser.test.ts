import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { researchCandidate, researchStashFixture } from "../../contracts/test/issue-367-fixture.js";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, opened } from "./next-live-studio.js";
import { presentationSeedCatalog } from "./youtube-presentation-seed-fixture.js";

it("#2518 captures still, kept audio and logged clip sound, undoes, reloads and uses each", async () => {
  const root = await mkdtemp(join(tmpdir(), "vera-research-stash-browser-"));
  try {
    const { doc } = researchStashFixture(false);
    doc.activeDraft.blocks = [narration("Choose these spoken words")];
    delete doc.stash;
    delete doc.stashOutline;
    const clip = researchCandidate(), researchProjectId = clip.projectId;
    const still = { itemId: randomUUID(), itemVersion: 3, researchProjectId, title: "Synthetic still", credit: "Generated credit", topics: [] };
    const stillPin = { researchProjectId, itemId: still.itemId, itemVersion: still.itemVersion, sourceId: randomUUID(),
      title: still.title, credit: still.credit,
      original: { versionId: "synthetic-still", sha256: "a".repeat(64), byteCount: 34, mimeType: "image/webp" as const, width: 1, height: 1 },
      provenance: { kind: "url" as const, sourceUrl: "https://offline.example.invalid/still.webp",
        pageUrl: "https://offline.example.invalid/article", inputSha256: "a".repeat(64) } };
    const hash = "sha256:" + "a".repeat(64);
    const selection = { researchProjectId, sourceId: randomUUID(), sourceVersion: 2, itemId: randomUUID(), itemVersion: 3,
      title: "Generated audio", startMs: 0, endMs: 2000, playbackHash: hash };
    const base = presentationSeedCatalog();
    let stale = false;
    const catalog = { ...base,
      stills: () => Promise.resolve({ stills: [still], nextOffset: null }),
      still: () => Promise.resolve({ ...stillPin, itemVersion: stillPin.itemVersion + Number(stale) }),
      stillThumbnail: () => Promise.resolve({ mimeType: "image/webp" as const,
        bytes: new Uint8Array(Buffer.from("UklGRhwAAABXRUJQVlA4TBAAAAAvAAAAAAcQBSxg/wMR0f8A", "base64")) }),
      audioSelections: () => Promise.resolve({ audio: [{ status: "candidate" as const, selection: { ...selection, role: "sound_effect" as const } }], nextOffset: null }),
      audioPreparationSelection: () => Promise.resolve({ role: "sound_effect" as const, mimeType: "audio/wav" as const, selection }),
      musicPlayback: () => Promise.resolve(Buffer.from([1, 2, 3])) };
    const worker = join(root, "worker");
    // Generated response only; neither path acquires real media.
    const keptMedia = randomUUID(), keptArtifact = randomUUID(), clipMedia = randomUUID(), clipArtifact = randomUUID();
    await writeFile(worker, `#!/usr/bin/env node
const input = require("node:fs").readFileSync(0);
const newline = input.indexOf(10);
const request = JSON.parse(input.subarray(0, newline < 0 ? input.length : newline).toString());
if (request.action === "prepare_music") {
  const { selection } = request;
  console.log(JSON.stringify({ durationSamples: (selection.endMs - selection.startMs) * 48,
    source: { mediaReferenceId: "${keptMedia}", artifactId: "${keptArtifact}", artifactVersion: 1,
      contentHash: "${hash}", researchSelection: selection } }));
} else if (request.action === "prepare_clip_audio") {
  const { exportStartMs, exportEndMs } = request.pin.loggedSelection;
  const durationSamples = (exportEndMs - exportStartMs) * 48;
  console.log(JSON.stringify({ durationSamples, source: { mediaReferenceId: "${clipMedia}", artifactId: "${clipArtifact}",
    artifactVersion: 1, contentHash: "${hash}", researchClipAudio: { snapshot: request.pin, cutHash: "${hash}",
      probeHash: "${hash}", sourceAudioHash: "${hash}", streamIndex: 1, firstSample: 6000, endSample: 6000 + durationSamples } } }));
} else process.exit(4);
`, { mode: 0o700 });
    await writeFile(join(root, "compiler-dependencies.json"), JSON.stringify({
      document: { projectId: doc.projectId }, timeline: { frameRate: { numerator: 24, denominator: 1 } },
    }));
    const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, false,
      undefined, undefined, { accountResearchCatalog: () => catalog, researchMedia: { projectId: doc.projectId,
        mediaRoot: root, exportRoot: root, preparedInputs: root, cwd: root, python: worker } }, doc);
    await opened(h, async ({ open, rows }) => {
      const page = await open("owner", "&panel=stash", page => {
        page.on("pageerror", error => console.error("#2518 startup page error:", error.message));
        return Promise.resolve();
      });
      const read = async () => (await h.documents.getDocument(h.projectId, h.actors.owner!)).document;
      const chooseStill = async () => {
        await page.locator("[data-addnotemenu]").click();
        await page.locator("[data-addstill]").click();
        return page.locator(`[data-z44-capture-still="${still.itemId}"]`);
      };
      const before = await read();
      const choice = await chooseStill();
      await choice.waitFor();
      stale = true;
      const refused = page.waitForResponse(response => new URL(response.url()).pathname === "/authoring/research-stash");
      await choice.click();
      expect((await refused).status()).toBe(409);
      expect(await read()).toEqual(before);
      stale = false;
      await expect.poll(() => choice.isEnabled()).toBe(true);
      await page.getByRole("button", { name: "Cancel adding a still" }).click();
      for (const kind of ["still", "file", "clip"] as const) {
        const capture = async () => {
          if (kind === "still") await (await chooseStill()).click();
          else {
            await page.locator("[data-foot-btn]").click();
            if (kind === "clip") page.once("dialog", dialog => void dialog.accept());
            await page.getByRole("button", { name: kind === "file" ? "Add audio to Stash" : "Add audio only to Stash", exact: true }).click();
          }
        };
        const previous = await read();
        await capture();
        await expect.poll(async () => (await read()).stashResearchItems?.length ?? 0).toBe(1);
        const captured = await read();
        expect(captured.activeDraft).toEqual(previous.activeDraft);
        expect(captured.rowAudioSpans).toEqual(previous.rowAudioSpans);
        const expected = kind === "still" ? { kind: "still", still: stillPin }
          : kind === "file" ? { kind: "audio", role: "effects", source: { researchSelection: selection } }
          : { kind: "audio", role: "dialogue", source: { researchClipAudio: { snapshot: {
            researchProjectId, clipId: clip.id, clipVersion: clip.version } } } };
        expect(captured.stashResearchItems![0]).toMatchObject(expected);
        await expect.poll(() => page.locator("[data-undo]").getAttribute("aria-disabled")).toBe("false");
        await page.locator("[data-undo]").click();
        await expect.poll(async () => (await read()).stashResearchItems ?? []).toEqual([]);
        if (kind !== "still") await page.locator("[data-stash-btn]").click();
        await capture();
        await expect.poll(async () => (await read()).stashResearchItems?.length ?? 0).toBe(1);
        const kept = (await read()).stashResearchItems![0]!;
        if (kind !== "still") await page.locator("[data-stash-btn]").click();
        const saved = page.locator(`[data-z44-research-id="${kept.id}"]`);
        await saved.waitFor();
        await page.reload();
        await page.locator('#next-frame[data-state="ready"]').waitFor();
        await saved.waitFor();
        expect((await read()).stashResearchItems).toEqual([kept]);
        await caret(page, rows[0]!, 0, 6);
        if (kind === "clip") page.once("dialog", dialog => void dialog.accept());
        await saved.getByRole("button", { name: "Place on selected words", exact: true }).click();
        await expect.poll(async () => (await read()).stashResearchItems ?? []).toEqual([]);
        const placed = await read();
        if (kind === "still") expect(placed.activeDraft.blocks[0]).toMatchObject({ primaryVisualSequence: {
          slots: expect.arrayContaining([expect.objectContaining({ payload: expect.objectContaining({ researchStill: stillPin }) as unknown })]) as unknown } });
        else {
          if (kept.kind !== "audio") throw new Error("Missing kept audio");
          expect(placed.rowAudioSpans).toEqual(expect.arrayContaining([expect.objectContaining({ role: kept.role, source: kept.source })]));
          // Audio placement intentionally opens Trim and timing. Close it as
          // an editor would before selecting another Library card.
          const panel = page.locator("[data-z70-dark-panel]");
          await panel.waitFor();
          await panel.locator('[data-f="fclose"]').click();
          await panel.waitFor({ state: "hidden" });
        }
      }
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 180_000);
