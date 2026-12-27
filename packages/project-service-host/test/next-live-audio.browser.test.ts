import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { snapshotResearchCandidateV2 } from "@vera/contracts/authoring-v2";
import { sourceDurationV2 } from "@vera/contracts/compiler-core-v2";
import type { CompilerDependenciesV2, NarrationBlockV2, RowAudioSourceV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { expect, it } from "vitest";
import { researchCandidate } from "../../contracts/test/issue-367-fixture.js";
import { accountFixture } from "./account-fixture.js";
import { caret, opened, savedTexts, shows } from "./next-live-studio.js";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const fixture = new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url);
const sha = (value: string) => "sha256:" + createHash("sha256").update(value).digest("hex");

// Supply project-local PCM and a catalog pin, without acquiring a YouTube cut.
const seedPcm = `
import hashlib, json, sys, wave
from pathlib import Path
from vera_timeline_agent.research_music import _artifact_path, _logged_clip_source_pin

def silent_wav(path, samples):
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wav:
        wav.setparams((1, 2, 48000, 0, "NONE", ""))
        wav.writeframes(bytes(2 * samples))
    return "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()

root, project_id, pin = Path(sys.argv[1]), sys.argv[2], json.loads(sys.argv[3])
window = pin["loggedSelection"]
samples = (window["exportEndMs"] - window["exportStartMs"]) * 48
temporary = root / "clip.wav"
digest = silent_wav(temporary, samples)
source = _logged_clip_source_pin(project_id, dict(snapshot=pin, cutHash=digest,
    probeHash=digest, sourceAudioHash=digest, streamIndex=0, firstSample=0, endSample=samples), digest)
path = _artifact_path(root, project_id, source["artifactId"])
path.parent.mkdir(parents=True, exist_ok=True)
temporary.rename(path)
print(json.dumps(dict(source=source, audioHash=silent_wav(root / "narration.wav", 48000))))
`;

it("#2303 edits and previews a logged clip after a shared script edit and keeps the timing after reload", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "vera-live-audio-")));
  try {
    const { document, dependencies } = JSON.parse(await readFile(fixture, "utf8")) as {
      document: ScriptDocumentV2; dependencies: CompilerDependenciesV2;
    };
    const candidate = researchCandidate(), pin = snapshotResearchCandidateV2(candidate);
    const projectId = document.projectId;
    const python = process.env.VERA_PROOF_PYTHON ?? join(repository, ".venv", "bin", "python");
    const { stdout } = await promisify(execFile)(python, ["-c", seedPcm, root, projectId, JSON.stringify(pin)],
      { cwd: repository, env: { ...process.env, PYTHONPATH: join(repository, "python") } });
    const { source, audioHash } = JSON.parse(stdout) as { source: RowAudioSourceV2; audioHash: string };
    const row = document.activeDraft.blocks[0] as NarrationBlockV2;
    const word = row.tokens[0]!;
    const cueId = randomUUID();
    document.rowAudioSpans = [{
      id: cueId, role: "dialogue", startRowId: row.id, endRowId: row.id, source,
      settings: { gainDb: -6, fadeInMs: 0, fadeOutMs: 0, overlapPolicy: "allow_overlap" },
      timing: { sourceInFrame: 0, sourceOutFrame: 12, timelineIn: { kind: "word",
        anchor: { blockId: row.id, tokenId: word.id, quotedWord: word.value, anchorVersion: row.version, affinity: "before" } } },
    }];
    const catalog = {
      projects: () => Promise.resolve([{ id: candidate.projectId, name: "Synthetic Research" }]),
      clips: () => Promise.resolve([candidate]),
      clip: () => Promise.resolve(candidate),
    };
    const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      false, undefined, undefined, {
        accountResearchCatalog: () => catalog,
        researchMedia: { projectId, mediaRoot: root, preparedInputs: root, cwd: repository, python },
      }, document);
    await opened(h, async ({ open }) => {
      const page = await open("owner");
      const peer = await open("editor");
      await caret(peer, row.id, row.text.length);
      await peer.keyboard.type(" again");
      await shows(page, ["hello again"]);
      await expect.poll(() => savedTexts(h)).toEqual(["hello again"]);
      const readSaved = async () => (await h.documents.getDocument(projectId, h.actors.owner!)).document;
      const edited = await readSaved();
      const narration = edited.activeDraft.blocks[0] as NarrationBlockV2;
      const map = dependencies.narrationTimingMaps[0]!;
      const wordRate = { numerator: 2, denominator: 1 };
      const [first, ...remaining] = narration.tokens.map((token, index) => ({
        tokenId: token.id, quotedText: token.value, startOffset: token.startOffset, endOffset: token.endOffset,
        startTime: index ? { ...sourceDurationV2(index, wordRate) } : { numerator: 0, denominator: 1 },
        audibleEnd: { ...sourceDurationV2(index + 1, wordRate) },
        endBasis: "evidenced_audible_end" as const,
      }));
      if (!first) throw new Error("Missing spoken tokens");
      dependencies.narrationTimingMaps = [{ ...map, blockRevision: narration.version, textHash: sha(narration.text), audioHash,
        audio: { ...map.audio!, audioHash, durationSamples: 48000 }, tokens: [first, ...remaining],
      }];
      // Give the worker freshly prepared evidence for the edited narration.
      await writeFile(join(root, "script.json"), JSON.stringify(edited));
      await writeFile(join(root, "compiler-dependencies.json"), JSON.stringify(dependencies));
      await writeFile(join(root, "media-paths.json"), JSON.stringify({ [`source:${map.narrationAssetId}`]: join(root, "narration.wav") }));

      const face = page.locator(`[data-bed-face="${cueId}"]`);
      const field = (name: string) => page.locator(`[data-z70-dark-panel="${cueId}"] [data-f="${name}"]`);
      const cue = async () => (await readSaved()).rowAudioSpans?.find(item => item.id === cueId);
      const geometry = page.waitForResponse(response => response.url().endsWith("/authoring/command") &&
        response.request().postData()?.includes('"kind":"get_row_audio_settings"') === true, { timeout: 8_000 });
      await face.click();
      const resolved = await geometry;
      expect(resolved.status()).toBe(200);
      await expect.poll(() => field("hIn").isEnabled(), { timeout: 8_000 }).toBe(true);
      await field("hIn").press("ArrowRight");
      await expect.poll(async () => (await cue())?.timing).toMatchObject({ sourceInFrame: 1, sourceOutFrame: 12 });
      await expect.poll(() => field("fd-fade").isEnabled()).toBe(true);
      await field("fd-fade").fill("2");
      await field("fd-fade").press("Tab");
      await expect.poll(async () => (await cue())?.settings.fadeOutMs).toBe(83);
      await expect.poll(() => field("prange").isEnabled()).toBe(true);
      await field("loop").click();
      const heard = page.waitForResponse(response => response.url().endsWith("/authoring/command") &&
        response.request().postData()?.includes('"kind":"preview_row_audio_range"') === true, { timeout: 8_000 });
      await field("prange").click();
      const wav = await heard;
      expect(wav.status()).toBe(200);
      expect(wav.headers()["content-type"]).toBe("audio/wav");
      await expect.poll(() => field("phlabel").innerText()).toMatch(/^0:00:(?!0[01])\d\d$/u);
      await field("prange").click();

      const savedCue = await cue();
      await page.reload();
      await face.click();
      await expect.poll(() => field("hIn").isEnabled()).toBe(true);
      expect(await cue()).toEqual(savedCue);
      await field("goto-sIn").click();
      expect(await field("phlabel").innerText()).toBe("0:00:01");
      await field("goto-sOut").click();
      expect(await field("phlabel").innerText()).toBe("0:00:12");
      expect(await field("fd-fade").inputValue()).toBe("2 f");
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 90_000);
