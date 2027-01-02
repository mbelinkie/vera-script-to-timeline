import { expect, it } from "vitest";
import type { NarrationBlockV2 } from "@vera/contracts/v2";
import { narration } from "../../contracts/test/support/generate-v2.js";
import { named, openPanel, openScript, panel, photo, rowText, sizes, toneVoice } from "./script-preview-panel-fixture.js";

const SECONDS = 2.1, RATE = 48_000;
/** Two seconds or so of a steady low tone, as the host keeps a placed cue: 48 kHz mono PCM. */
function musicWav(): Buffer {
  const samples = Math.round(SECONDS * RATE), data = Buffer.alloc(44 + samples * 2);
  data.write("RIFF", 0); data.writeUInt32LE(36 + samples * 2, 4); data.write("WAVEfmt ", 8); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(RATE, 24); data.writeUInt32LE(RATE * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write("data", 36); data.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 110 * i / RATE) * 8000), 44 + i * 2);
  return data;
}
interface Started { when: number; length: number; offset: number; plays: number; stopped: boolean }

const CUE = "12345678-1234-1234-1234-123456789ab1";
/** A short row and a longer one, each a different length from the music, which starts on `from` and may run to the last row. */
async function openMusic({ from, silentClip = false }: { from: 0 | 1; silentClip?: boolean }) {
  const project = "12345678-1234-1234-1234-123456789abc", hash = "sha256:" + "a".repeat(64), ids: string[] = [];
  const opened = await openScript(sizes[0], { voice: toneVoice(),
    build: id => ["Morning comes slowly.", "Nobody on the dock says a word until the last ferry leaves."].map((text, index) => narration(id, text, `r00${index}`)),
    document: document => {
      const rows = document.activeDraft.blocks as NarrationBlockV2[];
      ids.push(...rows.map(row => row.id));
      const slot = rows[from]!.primaryVisualSequence!.slots[0]!;
      if (silentClip && slot.kind === "content") slot.payload = { ...photo(() => "12345678-1234-1234-1234-123456789ab3", "Ferry"), pictureKind: "clip", audioPolicy: "quiet", sourceUsage: { sourceInFrame: 0 } };
      document.rowAudioSpans = [{ id: CUE, startRowId: ids[from]!, endRowId: ids[1]!, settings: {}, source: { mediaReferenceId: project, artifactId: project, artifactVersion: 1, contentHash: hash,
        researchSelection: { researchProjectId: project, sourceId: project, sourceVersion: 1, itemId: project, itemVersion: 1, title: "Harbor theme", startMs: 0, endMs: SECONDS * 1000, playbackHash: hash } } }];
    } });
  const { page, prepared } = opened, wav = musicWav(), file = { readable: true };
  await page.route("**/authoring/script-preview-media", async route => {
    const body = route.request().postDataJSON() as { action: string; payloadId?: string };
    if (body.payloadId !== CUE) return route.fallback();
    prepared.push(CUE);
    return file.readable ? route.fulfill({ json: { handle: CUE, status: "ready", originalUrl: null, videoUrl: null, photoUrl: null, audioUrl: `/authoring/script-preview-media/bytes/${CUE}/original`, sourceHash: hash } })
      : route.fulfill({ status: 404, json: { error: "preview_source_unavailable" } });
  });
  await page.route(`**/authoring/script-preview-media/bytes/${CUE}/original`, route => {
    const [, first, to] = /^bytes=(\d+)-(\d+)$/u.exec(route.request().headers().range ?? "") ?? [];
    const last = Math.min(Number(to), wav.length - 1);
    return route.fulfill({ status: 206, contentType: "audio/wav", headers: { "Content-Range": `bytes ${first}-${last}/${wav.length}` }, body: wav.subarray(Number(first), last + 1) });
  });
  await page.evaluate(() => {
    const all: Started[] = (window as unknown as { started: Started[] }).started = [], of = new WeakMap<AudioScheduledSourceNode, Started>();
    /* eslint-disable @typescript-eslint/unbound-method */
    const start = AudioBufferSourceNode.prototype.start, stop = AudioBufferSourceNode.prototype.stop;
    /* eslint-enable @typescript-eslint/unbound-method */
    AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0, duration = this.buffer!.duration) {
      const entry = { when, offset, plays: duration, length: this.buffer!.duration, stopped: false };
      all.push(entry); of.set(this, entry);
      start.call(this, when, offset, duration);
    };
    AudioBufferSourceNode.prototype.stop = function (when?: number) { const entry = of.get(this); if (entry) entry.stopped = true; stop.call(this, when); };
  });
  const started = (length: number) => page.evaluate(wanted => (window as unknown as { started: Started[] }).started.filter(item => Math.abs(item.length - wanted) < 0.01), length);
  /** Opens the panel once both rows have been spoken, so the plan is the one that will be played. */
  const ready = async () => {
    await openPanel(page);
    await expect.poll(() => panel(page).locator(".preview-time").innerText(), { timeout: 15_000 }).toContain("/ 0:03");
  };
  return { ...opened, ids, file, started, ready };
}

it("asks for the music placed on a row and starts it with that row, and plays on with a note when it can't be read", async () => {
  const { page, errors, prepared, ids, file, started, ready, stop } = await openMusic({ from: 1 });
  try {
    await ready();
    await named(page, "Play").click();
    await expect.poll(async () => (await started(SECONDS)).length, { timeout: 15_000 }).toBe(1);
    expect(prepared).toContain(CUE);
    const [music] = await started(SECONDS), [speech] = await started(3);
    expect(music!.when, "with the first word of its row").toBeCloseTo(speech!.when, 2);
    await expect.poll(() => named(page, "Play").count(), { timeout: 15_000 }).toBe(1);

    // That row alone plays its music again, from the top of the row.
    await rowText(page, { id: ids[1]! }).click();
    await named(page, "Play this row only").click();
    await expect.poll(async () => (await started(SECONDS)).length, { timeout: 15_000 }).toBe(2);
    expect((await started(SECONDS))[1]!.when).toBeCloseTo((await started(3))[1]!.when, 2);
    await expect.poll(() => named(page, "Play").count(), { timeout: 15_000 }).toBe(1);

    // A fresh panel asks again, and this time the file is gone.
    file.readable = false;
    await named(page, "Close preview").click();
    await openPanel(page);
    await named(page, "Play").click();
    await expect.poll(() => panel(page).locator(".preview-note").innerText(), { timeout: 15_000 }).toBe("Could not load the sound: Music: Harbor theme");
    expect(await named(page, "Pause").count(), "the script plays on").toBe(1);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 60_000);

it("names music that can't be read even while a clip without sound is on screen", async () => {
  const { page, errors, prepared, file, ready, stop } = await openMusic({ from: 1, silentClip: true });
  try {
    file.readable = false;
    await ready();
    await named(page, "Play").click();
    // By now both answers are in: the clip has no sound, the music could not be read.
    await expect.poll(() => panel(page).locator(".preview-time").innerText(), { timeout: 15_000, interval: 50 }).toContain("0:02 /");
    await expect.poll(() => panel(page).locator(".preview-note").innerText(), { timeout: 1500 }).toBe("Could not load the sound: Music: Harbor theme");
    expect(prepared, "the clip was asked for too").toContain("12345678-1234-1234-1234-123456789ab3");
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 60_000);

it("seeks into music, stops it on pause, and cuts it where a row played alone ends", async () => {
  const { page, errors, ids, started, ready, stop } = await openMusic({ from: 0 });
  try {
    await ready();
    const slider = panel(page).getByRole("slider");
    await slider.press("Home");
    await slider.press("ArrowRight");
    await named(page, "Play").click();
    await expect.poll(async () => (await started(SECONDS)).length, { timeout: 15_000 }).toBe(1);
    expect((await started(SECONDS))[0]!.offset, "a second into the cue").toBeCloseTo(1, 1);
    await named(page, "Pause").click();
    expect((await started(SECONDS))[0]!.stopped).toBe(true);

    await rowText(page, { id: ids[0]! }).click();
    await named(page, "Play this row only").click();
    await expect.poll(async () => (await started(SECONDS)).length, { timeout: 15_000 }).toBe(2);
    const alone = (await started(SECONDS))[1]!;
    expect(alone.offset).toBeCloseTo(0, 1);
    expect(alone.plays, "only as long as its three words").toBeCloseTo(0.75, 1);
    expect(errors).toEqual([]);
  } finally { await stop(); }
}, 60_000);
