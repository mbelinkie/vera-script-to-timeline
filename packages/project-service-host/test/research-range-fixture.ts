import { execFile as execFileCallback } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { createResearchClipOccurrenceV2, validateScriptDocumentV2, type ResearchLoggedCandidateInputV2 } from "@vera/contracts/authoring-v2";
import { ResearchReadError } from "@vera/contracts/research-clip-client";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { ResearchReadDeniedError, type ResearchAuthorizedReadPort } from "@vera/project-documents";
import type { Page } from "playwright";

import { researchCandidate, researchId } from "../../contracts/test/issue-367-fixture.js";
import { toNarratedPlacementV2, wordlessPlacementsV2 } from "../../contracts/src/authoring-v2-wordless.js";
import type { AuthoringResearchCatalog } from "../src/authoring.js";
import { accountFixture } from "./account-fixture.js";

const execFile = promisify(execFileCallback);
const frames = 192; // 8 s at 24 fps, for both ranges
const old = researchCandidate();
const range = (version: number, startMs: number, endMs: number): ResearchLoggedCandidateInputV2 => ({
  ...old, version, video: { ...old.video, title: "Pilot boat at the breakwater" },
  selection: { ...old.selection, transcriptStartMs: startMs, transcriptEndMs: endMs, exportStartMs: startMs, exportEndMs: endMs },
});
/** The F19 r3 design's own ranges: logged 00:24–00:32, then 02:14–02:22, which do not overlap. */
export const loggedRange = range(3, 24_000, 32_000);
export const changedRange = range(4, 134_000, 142_000);
/** The same words, now timed: a newer transcript, and edges that stay or move as given. */
export const timedRange = (startMs = 24_000, endMs = 32_000): ResearchLoggedCandidateInputV2 => {
  const { selection } = range(4, startMs, endMs);
  return { ...loggedRange, version: 4, updatedAt: "2026-12-30T09:00:00.000Z", selection: { ...selection, trackId: researchId(710205),
    transcriptVersion: selection.transcriptVersion + 1, firstTokenId: researchId(710206), lastTokenId: researchId(710207), timingPrecision: "word" } };
};
const mediaId = (version: number) => researchId(710100 + version);
const binding = (version: number) => ({ clipId: old.id, clipVersion: version, mediaReferenceId: mediaId(version),
  loggedStartFrame: 0, loggedEndFrame: frames });

// Stands in for the Python media worker: same protocol, no real cut package.
const worker = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const root = process.argv[4], request = JSON.parse(fs.readFileSync(0, "utf8"));
const mode = fs.readFileSync(path.join(root, "mode"), "utf8"), version = request.pin.clipVersion;
if (mode === "missing" && version > 3) process.exit(3);
if (request.action === "resolve") {
  const mediaReferenceId = ${JSON.stringify([3, 4, 5].map(mediaId))}[version - 3];
  const numerator = version > 3 ? (mode === "sound-first" ? -2000 : mode === "sound-too-early" ? -2001 : 0) : 0;
  console.log(JSON.stringify({ binding: { clipId: request.pin.clipId, clipVersion: version, mediaReferenceId,
    loggedStartFrame: 0, loggedEndFrame: ${frames} },
    descriptor: { sourceFrameMap: { loggedTimeAtPackageFrameZero: { numerator: 0, denominator: 1 },
      decodedPackageFrameRate: { numerator: 24, denominator: 1 },
      sourceAudioStreamMappings: [{ loggedTimeAtPackageOrigin: { numerator, denominator: 48000 } }] } } }));
} else if (request.action === "library_preview") {
  fs.appendFileSync(path.join(root, "previews"), JSON.stringify([version, request.startFrame, request.endFrame]) + "\\n");
  process.stdout.write(fs.readFileSync(path.join(root, "v" + version + ".mp4")));
} else process.exit(3);
`;

function narration(id: number, text: string): NarrationBlockV2 {
  const tokens = [...text.matchAll(/\S+/gu)].map((match, index) => ({ id: researchId(id + 100 + index), value: match[0],
    startOffset: match.index, endOffset: match.index + match[0].length, spoken: true }));
  return { type: "narration", id: researchId(id), orderKey: "row-" + id, text, tokens,
    primaryVisualSequence: { id: researchId(id + 1), version: 1, slots: [{ id: researchId(id + 2), kind: "content", version: 1,
      relation: { kind: "base" }, boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval" }] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1 };
}
const trimmed = (id: number, candidate = loggedRange) => createResearchClipOccurrenceV2({ rowId: researchId(id), payloadId: researchId(id + 1),
  orderKey: "clip-" + id, candidate, frameBinding: binding(3), selectedRange: { startFrame: 48, endFrame: 144 } });

/** A real host with a trimmed narrated use; behavior tests also have a second separate use. */
export async function researchRangeFixture(options: { rows?: string[]; signedIn?: boolean; singleUse?: boolean; playableStash?: boolean; noFootage?: boolean; confirmFootage?: boolean } = {}) {
  const logged = options.playableStash
    ? { ...loggedRange, video: { ...loggedRange.video, youtubeVideoId: "synthetic01", canonicalUrl: "https://youtu.be/synthetic01" } }
    : loggedRange;
  type ConfirmationReason = "rights_basis_changed" | "confirmation_missing";
  let current: ResearchLoggedCandidateInputV2 & {
    footageConfirmation?: { code: "fresh_confirmation_required"; reason: ConfirmationReason }
  } = logged;
  let allowed = true, reads = 0;
  const read = () => {
    reads++;
    return structuredClone(current);
  };
  const port: ResearchAuthorizedReadPort = {
    readCurrentClip: () => allowed ? Promise.resolve(read()) : Promise.reject(new ResearchReadDeniedError()),
  };
  const catalog: AuthoringResearchCatalog = {
    projects: () => Promise.resolve(allowed ? [{ id: old.projectId, name: "Synthetic Research" }] : []),
    clips: () => Promise.resolve(allowed ? [structuredClone(current)] : []),
    clip: () => allowed ? Promise.resolve(structuredClone(current)) : Promise.reject(new ResearchReadError(403, "Synthetic refusal")),
  };
  const root = await realpath(await mkdtemp(join(tmpdir(), "vera-range-")));
  const mediaRoot = join(root, "media"), python = join(root, "worker.cjs");
  await mkdir(mediaRoot);
  await Promise.all([
    writeFile(python, worker, { mode: 0o700 }), writeFile(join(mediaRoot, "mode"), "ok"), writeFile(join(mediaRoot, "previews"), ""),
    // VP9 in MP4, so the open-source Chromium the tests use can play it.
    ...[[3, 4], [4, 8]].map(([version, seconds]) => execFile("ffmpeg", ["-v", "error", "-nostdin", "-f", "lavfi", "-i",
      `testsrc2=size=320x180:rate=12:duration=${seconds}`, "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8",
      "-movflags", "+faststart", join(mediaRoot, `v${version}.mp4`)])),
  ]);
  const cutRequests: { path: string | undefined; authorization: string | undefined; body: unknown }[] = [];
  let cutStatus = 200;
  const cutServer = options.confirmFootage ? createServer((request, response) => {
    void (async () => {
      const body: Buffer[] = [];
      for await (const chunk of request) body.push(chunk as Buffer);
      cutRequests.push({ path: request.url, authorization: request.headers.authorization,
        body: JSON.parse(Buffer.concat(body).toString()) as unknown });
      if (cutStatus === 200) {
        await writeFile(join(mediaRoot, "mode"), "ok");
        delete current.footageConfirmation;
      }
      response.writeHead(cutStatus, { "content-type": "application/json" }).end("{}");
    })().catch(() => response.writeHead(500).end());
  }) : null;
  if (cutServer) {
    cutServer.listen(0, "127.0.0.1");
    await once(cutServer, "listening");
    const address = cutServer.address();
    if (!address || typeof address === "string") throw new Error("Expected a disposable loopback cut address");
    catalog.clipAudioCredentials = { origin: `http://127.0.0.1:${address.port}`, currentBearer: () => Promise.resolve("test-editor") };
  }
  const media = (projectId: string) => ({ projectId, mediaRoot, python, cwd: root,
    ...(cutServer && { exportRoot: mediaRoot }) });
  // #1979: signed-in people each read Research as themselves; the local writer uses the host's one enrolled browser.
  const seed = async () => {
    const { document } = JSON.parse(await readFile(new URL(
      "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
    return { ...document, projectId: randomUUID() };
  };
  const seeded = options.signedIn ? await seed() : undefined;
  const host = seeded ? await accountFixture(false, undefined, port, undefined, undefined, undefined, undefined, undefined, false,
    undefined, undefined, { accountResearchCatalog: () => allowed ? catalog : undefined, researchMedia: media(seeded.projectId) }, seeded)
    : await accountFixture(false, undefined, port, { catalog, media });
  const owner = host.actors.owner!;
  const document = structuredClone(host.document);
  const words = options.rows ?? ["Before the cargo ships wake, the pilot boat is already out, threading the gap in the breakwater.",
    "Crews call it the quiet hour. The radio does most of the talking.",
    "By six it is back at the same gap, leading the first freighter in."];
  const rows = words.map((text, index) => narration(860000 + index * 1000, text));
  const row = rows.at(-1)!, slot = row.primaryVisualSequence!.slots[0]!;
  const placed = toNarratedPlacementV2(wordlessPlacementsV2(trimmed(870000, logged))[0]!);
  if (!("value" in placed) || slot.kind !== "content") throw new Error("Expected a narrated clip");
  slot.payload = placed.value;
  // As the Library adds a clip: nothing fetched, so no cut and no trim.
  const other = options.noFootage ? createResearchClipOccurrenceV2({ rowId: researchId(880000), payloadId: researchId(880001),
    orderKey: "clip-880000", candidate: logged }) : trimmed(880000, logged);
  document.activeDraft.blocks = [...rows, ...(options.singleUse ? [] : [other])];
  const valid = validateScriptDocumentV2(document);
  if (!valid.valid) throw new Error(JSON.stringify(valid));
  await host.documents.putDocument(host.projectId, owner, { expectedRevision: 0, clientMutationId: randomUUID(), document });
  const occurrenceId = placed.value.payloadId;
  const browserHeaders = { "x-vera-authoring": "1", "sec-fetch-site": "same-origin", origin: host.origin, "content-type": "application/json" };
  let proof = "";
  return {
    host, rowId: row.id, otherId: other.id, occurrenceId, mediaRoot,
    path: `/authoring/projects/${host.projectId}/research-choices`,
    get reads() { return reads; },
    change(next: ResearchLoggedCandidateInputV2 = changedRange, reason?: ConfirmationReason) {
      current = { ...next, ...(reason && { footageConfirmation: { code: "fresh_confirmation_required", reason } }) };
    },
    cutRequests,
    replyToCut(status: number) { cutStatus = status; },
    allow(value: boolean) { allowed = value; },
    media: (mode: "ok" | "missing" | "sound-first" | "sound-too-early") => writeFile(join(mediaRoot, "mode"), mode),
    /** Changes the enrolled browser's own saved role, so every check sees the real membership. */
    setRole: (role: "editor" | "researcher" | "viewer") =>
      host.auth.changeMembership(host.projectId, owner, host.actors.editor!.principalId, role),
    head: () => host.documents.getDocument(host.projectId, owner),
    /** A request exactly as the enrolled local browser sends it. */
    async browser(path: string, body?: unknown) {
      if (!proof) {
        const enrolled = await fetch(host.origin + "/authoring/session", { method: "POST",
          headers: { ...browserHeaders, "x-vera-launch": host.host.authoringLaunchCode! } });
        proof = (await enrolled.json() as { sessionProof: string }).sessionProof;
      }
      return await fetch(host.origin + path, { method: body === undefined ? "GET" : "POST",
        headers: { ...browserHeaders, "x-vera-session": proof }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    },
    async open(page: Page) {
      await page.goto(`${host.origin}/#launch=${host.host.authoringLaunchCode!}`);
      await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64);
      await page.goto(`${host.origin}/next/?project=${host.projectId}`);
      await page.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
    },
    async stop() {
      try { await host.stop(); }
      finally {
        if (cutServer) {
          cutServer.close();
          await once(cutServer, "close");
        }
        await rm(root, { recursive: true, force: true });
      }
    },
  };
}
