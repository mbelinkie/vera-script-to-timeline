import { request as nodeRequest } from "node:http";

import type { PresenterAnalysisSubmissionV1, PresenterAnalysisV1, PresenterRecordingsV1 } from "@vera/contracts/v2";
import { MAX_PRESENTER_ANALYSIS_BODY_BYTES, MAX_PROJECT_API_BODY_BYTES } from "@vera/project-documents";
import { expect, it, vi } from "vitest";

import { accountFixture } from "./account-fixture.js";

vi.setConfig({ testTimeout: 60_000 });

it("is mounted on the real host: editors publish, members read in the page, and the page cannot publish", async () => {
  const h = await accountFixture();
  try {
    const { digest, revision } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const submission = {
      schemaVersion: "presenter-analysis-submission/v1", projectId: h.projectId,
      script: { documentId: h.document.id, revision, digest },
      recordings: [{ file: { name: "A001.mov", sha256: "sha256:" + "a".repeat(64), byteSize: 1000 },
        separateSound: null, hasPicture: true, pictureSize: { width: 1920, height: 1080 }, frameRate: "25/1",
        durationMs: 4000, shotOn: null, shotAt: null, sync: { state: "not_needed", offsetMs: null } }],
      sentences: [], takes: [],
    };
    const api = `${h.origin}/v1/projects/${h.projectId}/presenter-recordings`;
    const publish = (who: string) => fetch(api + "/analyses", { method: "POST", body: JSON.stringify(submission),
      headers: { authorization: h.bearers[who]!, "content-type": "application/json" } });
    expect((await publish("viewer")).status).toBe(403);
    const published = await publish("editor");
    expect(published.status, await published.clone().text()).toBe(201);
    const { analysis } = await published.json() as { analysis: PresenterAnalysisV1 };
    expect((await publish("editor")).status).toBe(200);

    const page = `/authoring/projects/${h.projectId}/presenter-recordings`;
    const list = await h.request(page, "viewer");
    expect(list.status).toBe(200);
    expect(await list.json() as PresenterRecordingsV1).toMatchObject({
      recordings: [{ file: { name: "A001.mov" }, latestAnalysisId: analysis.analysisId }], analyses: [{ sequence: 1 }] });
    expect(await (await h.request(`${page}/analyses/${analysis.analysisId}`, "viewer")).json()).toEqual(analysis);
    expect((await h.request(page, "outsider")).status).toBe(403);
    expect(await (await h.request(page + "/pace-samples", "viewer")).json()).toEqual({ projectId: h.projectId, samples: [] });
    expect((await h.request(page + "/pace-samples", "outsider")).status).toBe(403);
    const session = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    expect((await h.request(page + "/pace-samples", "editor", {
      method: "POST", body: "{}", headers: { "content-type": "application/json", "x-vera-write-session": session },
    })).status).toBe(404);
    expect((await h.request(page + "/analyses", "editor", { method: "POST", body: JSON.stringify(submission),
      headers: { "content-type": "application/json", "x-vera-write-session": session } })).status).toBe(404);
  } finally { await h.stop(); }
});

type Fixture = Awaited<ReturnType<typeof accountFixture>>;

/** Two hundred word-timed reads of one script row: well over an ordinary request. */
async function wholeShoot(h: Fixture): Promise<PresenterAnalysisSubmissionV1> {
  const { digest, revision, document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
  const row = document.activeDraft.blocks.find((block) => block.type === "narration")!;
  if (row.type !== "narration") throw new Error("Expected narration fixture");
  const words = row.tokens.filter(({ spoken }) => spoken !== false).map(({ id, value }) => ({ id, text: value }));
  const sha256 = "sha256:" + "b".repeat(64), reads = Math.ceil(5_000 / words.length);
  const frames = words.length * 5;
  return {
    schemaVersion: "presenter-analysis-submission/v1", projectId: h.projectId,
    script: { documentId: h.document.id, revision, digest },
    recordings: [{ file: { name: "A002.mov", sha256, byteSize: 1000 },
      separateSound: null, hasPicture: true, pictureSize: { width: 1920, height: 1080 }, frameRate: "25/1",
      durationMs: reads * frames * 40, shotOn: null, shotAt: null, sync: { state: "not_needed", offsetMs: null } }],
    sentences: [{ rowId: row.id, words }],
    takes: Array.from({ length: reads }, (_, read) => {
      const span = { startFrame: read * frames, endFrame: (read + 1) * frames };
      return { rowId: row.id, recordingSha256: sha256, order: read + 1, span, readings: [{
        sentenceIndex: 0, cut: span, noCutReason: null,
        said: { firstHeard: read * words.length, words: words.map(({ text }) => text) },
        words: words.map(({ id }, i) => ({ scriptWordId: id, camera: "on",
          heard: { first: read * words.length + i, last: read * words.length + i }, timing: "measured",
          startMs: (span.startFrame + i * 5) * 40, endMs: (span.startFrame + i * 5 + 4) * 40 })),
        differences: [], reachesStart: true, reachesEnd: true, quietGaps: [],
      }] };
    }),
  } as unknown as PresenterAnalysisSubmissionV1;
}

/** Announces a body and never sends it, so any answer came before the body was read. */
const announce = (h: Fixture, bytes: number, authorization?: string) =>
  new Promise<{ status: number; text: string }>((resolve, reject) => {
    const outgoing = nodeRequest(`${h.origin}/v1/projects/${h.projectId}/presenter-recordings/analyses`, {
      method: "POST", timeout: 10_000, headers: { "content-type": "application/json", "content-length": bytes,
        ...(authorization && { authorization }) } }, (reply) => {
      const parts: Buffer[] = [];
      reply.on("data", (part: Buffer) => { parts.push(part); });
      reply.on("end", () => {
        outgoing.destroy();
        resolve({ status: reply.statusCode!, text: Buffer.concat(parts).toString() });
      });
    });
    outgoing.on("timeout", () => { outgoing.destroy(new Error("the host waited for the body")); });
    outgoing.on("error", reject);
    outgoing.flushHeaders();
  });

it.each([["account", false], ["local", true]])(
  "takes a whole shoot from an editor's token on the %s host, and refuses anyone else before reading it",
  async (_, localIdentity) => {
    const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, localIdentity);
    try {
      const body = JSON.stringify(await wholeShoot(h)), bytes = Buffer.byteLength(body);
      expect(bytes).toBeGreaterThan(MAX_PROJECT_API_BODY_BYTES);
      const tooLarge = { status: 413, text: '{"error":"request_too_large"}' };
      for (const authorization of [undefined, "Bearer " + "0".repeat(64), h.bearers.outsider, h.bearers.viewer]) {
        expect(await announce(h, bytes, authorization)).toEqual(tooLarge);
      }
      expect(await announce(h, MAX_PRESENTER_ANALYSIS_BODY_BYTES + 1, h.bearers.editor)).toEqual(tooLarge);

      const api = `${h.origin}/v1/projects/${h.projectId}/presenter-recordings/analyses`;
      const headers = { authorization: h.bearers.editor!, "content-type": "application/json" };
      const published = await fetch(api, { method: "POST", headers, body });
      expect(published.status, await published.clone().text().then((text) => text.slice(0, 300))).toBe(201);
      // The same bytes without an announced length take the same route.
      const streamed = await fetch(api, { method: "POST", headers, body: new Blob([body]).stream(),
        duplex: "half" } as RequestInit);
      expect(streamed.status).toBe(200);
    } finally { await h.stop(); }
  });
