import { expect, it } from "vitest";
import { narration } from "../../contracts/test/support/generate-v2.js";
import { named, openPanel, openScript, panel, rowText, sizes, toneVoice } from "./script-preview-panel-fixture.js";

const SECONDS = 2.1, RATE = 48_000;
/** Two seconds or so of a steady low tone, as the host keeps a placed cue: 48 kHz mono PCM. */
function musicWav(): Buffer {
  const samples = Math.round(SECONDS * RATE), data = Buffer.alloc(44 + samples * 2);
  data.write("RIFF", 0); data.writeUInt32LE(36 + samples * 2, 4); data.write("WAVEfmt ", 8); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(RATE, 24); data.writeUInt32LE(RATE * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write("data", 36); data.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 110 * i / RATE) * 8000), 44 + i * 2);
  return data;
}
interface Started { when: number; length: number }

it("asks for the music placed on a row and starts it with that row, and plays on with a note when it can't be read", async () => {
  const cueId = "12345678-1234-1234-1234-123456789ab1", project = "12345678-1234-1234-1234-123456789abc", hash = "sha256:" + "a".repeat(64);
  // Three words, then twelve: each spoken row is a different length from the music, so its sound can be told apart.
  let rowId = "";
  const { page, errors, prepared, stop } = await openScript(sizes[0], { voice: toneVoice(),
    build: id => ["Morning comes slowly.", "Nobody on the dock says a word until the last ferry leaves."].map((text, index) => narration(id, text, `r00${index}`)),
    document: document => {
      const row = document.activeDraft.blocks[1]!;
      rowId = row.id;
      document.rowAudioSpans = [{ id: cueId, startRowId: row.id, endRowId: row.id, settings: {}, source: { mediaReferenceId: project, artifactId: project, artifactVersion: 1, contentHash: hash,
        researchSelection: { researchProjectId: project, sourceId: project, sourceVersion: 1, itemId: project, itemVersion: 1, title: "Harbor theme", startMs: 0, endMs: SECONDS * 1000, playbackHash: hash } } }];
    } });
  try {
    const wav = musicWav();
    let readable = true;
    await page.route("**/authoring/script-preview-media", async route => {
      const body = route.request().postDataJSON() as { action: string; payloadId?: string };
      if (body.payloadId !== cueId) return route.fallback();
      prepared.push(cueId);
      return readable ? route.fulfill({ json: { handle: cueId, status: "ready", originalUrl: null, videoUrl: null, photoUrl: null, audioUrl: `/authoring/script-preview-media/bytes/${cueId}/original`, sourceHash: hash } })
        : route.fulfill({ status: 404, json: { error: "preview_source_unavailable" } });
    });
    await page.route(`**/authoring/script-preview-media/bytes/${cueId}/original`, route => {
      const [, from, to] = /^bytes=(\d+)-(\d+)$/u.exec(route.request().headers().range ?? "") ?? [];
      const first = Number(from), last = Math.min(Number(to), wav.length - 1);
      return route.fulfill({ status: 206, contentType: "audio/wav", headers: { "Content-Range": `bytes ${first}-${last}/${wav.length}` }, body: wav.subarray(first, last + 1) });
    });
    await page.evaluate(() => {
      const started: Started[] = (window as unknown as { started: Started[] }).started = [];
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (when = 0, offset?: number, duration?: number) {
        started.push({ when, length: this.buffer!.duration });
        start.call(this, when, offset, duration);
      };
    });
    const started = (length: number) => page.evaluate(wanted => (window as unknown as { started: Started[] }).started.filter(item => Math.abs(item.length - wanted) < 0.01), length);
    await openPanel(page);
    // Both rows have been spoken, so the plan is the one that will be played.
    await expect.poll(() => panel(page).locator(".preview-time").innerText(), { timeout: 15_000 }).toContain("/ 0:03");
    await named(page, "Play").click();
    await expect.poll(async () => (await started(SECONDS)).length, { timeout: 15_000 }).toBe(1);
    expect(prepared).toContain(cueId);
    const [music] = await started(SECONDS), [speech] = await started(3);
    expect(music!.when, "with the first word of its row").toBeCloseTo(speech!.when, 2);
    await expect.poll(() => named(page, "Play").count(), { timeout: 15_000 }).toBe(1);

    // That row alone plays its music again, from the top of the row.
    await rowText(page, { id: rowId }).click();
    await named(page, "Play this row only").click();
    await expect.poll(async () => (await started(SECONDS)).length, { timeout: 15_000 }).toBe(2);
    expect((await started(SECONDS))[1]!.when).toBeCloseTo((await started(3))[1]!.when, 2);
    await expect.poll(() => named(page, "Play").count(), { timeout: 15_000 }).toBe(1);

    // A fresh panel asks again, and this time the file is gone.
    readable = false;
    await named(page, "Close preview").click();
    await openPanel(page);
    await named(page, "Play").click();
    await expect.poll(() => panel(page).locator(".preview-note").innerText(), { timeout: 15_000 }).toBe("Could not load the sound: Music: Harbor theme");
    expect(await named(page, "Pause").count(), "the script plays on").toBe(1);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 60_000);
