import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { expect, it } from "vitest";
import { researchCandidate } from "../../contracts/test/issue-367-fixture.js";
import type { AuthoringResearchCatalog } from "../src/authoring.js";
import { accountFixture } from "./account-fixture.js";
import { caret, opened, savedTexts, shows } from "./next-live-studio.js";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const fixture = new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url);
const WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

/** Two seconds of 48 kHz mono PCM. */
function tone() {
  const samples = 96_000, wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF"); wav.writeUInt32LE(36 + samples * 2, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(48_000, 24);
  wav.writeUInt32LE(96_000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40);
  for (let at = 0; at < samples; at += 1) wav.writeInt16LE(Math.round(9_000 * Math.sin(at / 20)), 44 + at * 2);
  return wav;
}

/** A signed-in project exactly as the shared host serves one that was never built: media, and no prepared inputs. */
async function unbuilt() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "vera-unbuilt-")));
  const { document } = JSON.parse(await readFile(fixture, "utf8")) as { document: ScriptDocumentV2 };
  const first = document.activeDraft.blocks[0] as NarrationBlockV2;
  const row = (orderKey: string, words: string[]): NarrationBlockV2 => {
    let offset = 0;
    return { ...structuredClone(first), id: randomUUID(), orderKey, text: words.join(" "),
      tokens: words.map(value => {
        const startOffset = offset;
        offset += value.length + 1;
        return { id: randomUUID(), value, startOffset, endOffset: startOffset + value.length };
      }),
      primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{ id: randomUUID(), version: 1, kind: "content",
        relation: { kind: "base" }, boundaryBefore: { kind: "row_start" }, playoutPolicy: "match_structural_interval",
        payload: { kind: "on_camera", presenterChoiceId: null } }] } };
  };
  const rows = [row("a0", WORDS), row("b0", ["second", "host", "row"]), row("c0", [])] as const;
  document.activeDraft.blocks = [...rows];
  const wav = tone(), researchProjectId = randomUUID();
  const selection = { researchProjectId, sourceId: randomUUID(), sourceVersion: 1, itemId: randomUUID(), itemVersion: 1,
    title: "Generated tone", startMs: 0, endMs: 2000, playbackHash: "sha256:" + createHash("sha256").update(wav).digest("hex") };
  const python = process.env.VERA_PROOF_PYTHON ?? join(repository, ".venv", "bin", "python");
  const kept = { role: "sound_effect" as "sound_effect" | "music" };
  const catalog: AuthoringResearchCatalog = {
    projects: () => Promise.resolve([{ id: researchProjectId, name: "Synthetic Research" }]),
    clips: () => Promise.resolve([]), clip: () => Promise.resolve(researchCandidate()),
    audioPreparationSelection: () => Promise.resolve({ role: kept.role, mimeType: "audio/wav", selection }),
    audioSelection: () => Promise.resolve({ status: "candidate", selection }),
    musicPlayback: () => Promise.resolve(wav),
  };
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    false, undefined, undefined, {
      accountResearchCatalog: () => catalog,
      researchMedia: { projectId: document.projectId, mediaRoot: root, cwd: repository, python },
    }, document);
  const headers = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin: h.origin, "content-type": "application/json",
    cookie: h.cookies.editor!, "x-vera-csrf": h.sessions.get(h.cookies.editor!)!.csrfToken };
  const lease = await fetch(`${h.origin}/authoring/projects/${h.projectId}/write-session`, { method: "POST", headers, body: "{}" });
  const { writeSessionId } = await lease.json() as { writeSessionId: string };
  const send = async (path: string, body: unknown) => {
    const response = await fetch(`${h.origin}/authoring/${path}`, { method: "POST",
      headers: { ...headers, "x-vera-write-session": writeSessionId }, body: JSON.stringify(body) });
    const bytes = Buffer.from(await response.arrayBuffer());
    const json = response.headers.get("content-type")?.includes("json") ? JSON.parse(bytes.toString()) as Record<string, unknown> : {};
    return { status: response.status, bytes, json, detail: bytes.subarray(0, 400).toString() };
  };
  const head = async () => (await h.documents.getDocument(h.projectId, h.actors.editor!)).document;
  const save = async (next: ScriptDocumentV2) => {
    const { revision } = await h.documents.getDocument(h.projectId, h.actors.editor!);
    await h.documents.putDocument(h.projectId, h.actors.editor!, { document: next, expectedRevision: revision,
      clientMutationId: randomUUID(), writeSessionId });
    return head();
  };
  /** Prepare, then place, as the Library's "Place on selected words" does. */
  const place = async (current: ScriptDocumentV2, cueId: string, role: "effects" | "music") => {
    kept.role = role === "music" ? "music" : "sound_effect";
    const target = current.activeDraft.blocks.find(block => block.id === rows[0].id) as NarrationBlockV2;
    const body = { timelineProjectId: h.projectId, document: current, researchProjectId, itemId: selection.itemId, itemVersion: 1,
      sourceVersion: 1, role, cueId, acknowledgeNarrationOverlap: true, expectedDocumentRevision: current.rowEditRevision ?? 0,
      placement: { kind: "selected_words", rowId: target.id, expectedRowVersion: target.version,
        expectedSequenceVersion: target.primaryVisualSequence!.version, startTokenId: target.tokens[1]!.id, endTokenId: target.tokens[6]!.id } };
    const prepared = await send("research-audio-prepare", body);
    expect(prepared.status, prepared.detail).toBe(200);
    const placed = await send("research-audio-insert", { ...body, preparedReceipt: prepared.json.preparedReceipt });
    expect(placed.status, placed.detail).toBe(200);
    expect(placed.json.ok, placed.detail).toBe(true);
    return placed.json.document as ScriptDocumentV2;
  };
  return { h, root, rows, send, head, save, place, stop: async () => { await h.stop(); await rm(root, { recursive: true, force: true }); } };
}

it("places, trims, draws and plays a sound in a project that was never built", async () => {
  const t = await unbuilt();
  try {
    const effect = randomUUID(), music = randomUUID();
    let current = await t.save(await t.place(await t.head(), effect, "effects"));
    // Two seconds of sound at the project's own 23.976 frames a second.
    expect(current.rowAudioSpans?.[0]?.timing).toMatchObject({ sourceInFrame: 0, sourceOutFrame: 47 });
    current = await t.save(await t.place(current, music, "music"));
    const command = (kind: string, cueId: string, extra = {}) => t.send("command", { document: current,
      expectedRowEditRevision: current.rowEditRevision ?? 0, command: { kind, cueId, expectedRevision: current.rowEditRevision ?? 0, ...extra } });

    const geometry = await command("get_row_audio_settings", effect);
    expect(geometry.status, geometry.detail).toBe(200);
    // Ten words at 150 a minute take four seconds, so the second word starts 0.4 s in.
    expect(geometry.json.settings).toMatchObject({ frameRate: { numerator: 24000, denominator: 1001 }, sourceFrames: 47,
      sourceRange: { startFrame: 0, endFrame: 47 }, recordRange: { startFrame: 10, endFrame: 57 } });
    const waveform = await command("get_row_audio_waveform", effect);
    expect(waveform.status, waveform.detail).toBe(200);
    expect(waveform.bytes.length).toBe(1920);
    for (const kind of ["preview_row_audio_range", "preview_row_audio_source"]) {
      const heard = await command(kind, effect);
      expect(heard.status, heard.detail).toBe(200);
      expect(heard.bytes.subarray(0, 4).toString()).toBe("RIFF");
    }
    expect((await command("get_music_cue_settings", music)).json).toMatchObject({ ok: true, settings: { sourceFrames: 47 } });
    const faded = await command("set_music_cue_fade_out", music, { fadeOutMs: 500 });
    expect(faded.json, faded.detail).toMatchObject({ ok: true });
    expect((faded.json.document as ScriptDocumentV2).activeDraft).toEqual(current.activeDraft);

    const { timing } = current.rowAudioSpans!.find(({ id }) => id === effect)!;
    const trimmed = await command("edit_saved_row_audio", effect, { edit: { kind: "timing", timing: { ...timing, sourceInFrame: 5 } } });
    expect(trimmed.json, trimmed.detail).toMatchObject({ ok: true });
    // The file's real end is still the limit.
    const beyond = await command("edit_saved_row_audio", effect, { edit: { kind: "timing", timing: { ...timing, sourceOutFrame: 48 } } });
    expect(beyond.json, beyond.detail).toMatchObject({ ok: false });
    current = await t.save(trimmed.json.document as ScriptDocumentV2);

    // A changed file is refused, in words a writer can act on.
    const { artifactId } = current.rowAudioSpans![0]!.source;
    await writeFile(join(t.root, "Research Music", t.h.projectId, `${artifactId}.wav`), "changed");
    const changed = await command("get_row_audio_settings", effect);
    expect(changed.status).toBe(422);
    expect(changed.detail).toContain("This sound couldn't be checked.");
  } finally { await t.stop(); }
}, 120_000);

it("trims a sound and adds a dissolve between two host rows after live typing", async () => {
  const t = await unbuilt();
  try {
    const cueId = randomUUID();
    await t.save(await t.place(await t.head(), cueId, "effects"));
    await opened(t.h, async ({ open }) => {
      const page = await open("editor"), peer = await open("owner");
      await caret(peer, t.rows[1].id, t.rows[1].text.length);
      await peer.keyboard.type(" again");
      await shows(page, [t.rows[0].text, "second host row again", ""]);
      await expect.poll(async () => (await savedTexts(t.h))[1]).toBe("second host row again");
      const field = (name: string) => page.locator(`[data-z70-dark-panel="${cueId}"] [data-f="${name}"]`);
      await page.locator(`[data-bed-face="${cueId}"]`).click();
      await expect.poll(() => field("hIn").isEnabled(), { timeout: 15_000 }).toBe(true);
      await field("hIn").press("ArrowRight");
      await expect.poll(async () => (await t.head()).rowAudioSpans?.[0]?.timing?.sourceInFrame, { timeout: 15_000 }).toBe(1);
      await page.keyboard.press("Escape");

      const divider = page.locator(`[data-z20-gap-from="${t.rows[0].id}"][data-z20-gap-to="${t.rows[1].id}"]`);
      await divider.hover();
      await divider.getByRole("button", { name: /^Add transition between /u }).click();
      const dissolve = page.locator('[data-z74-transition-panel] [data-z74-choice="resolve/native/simple/cross-dissolve"]');
      await dissolve.waitFor();
      expect(await dissolve.getAttribute("aria-disabled")).not.toBe("true");
      await dissolve.click();
      await expect.poll(async () => (await t.head()).rowTransitions, { timeout: 15_000 }).toMatchObject([{ effect: "Cross Dissolve",
        state: "active", fromRowId: t.rows[0].id, toRowId: t.rows[1].id }]);
    });
  } finally { await rm(t.root, { recursive: true, force: true }); }
}, 120_000);
