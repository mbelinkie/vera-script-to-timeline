import { randomUUID } from "node:crypto";

import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import type { PresenterStatusView } from "@vera/project-documents";
import { expect, it, vi } from "vitest";

import { accountFixture } from "./account-fixture.js";
import { createProjectApiWiring } from "../src/serve.js";

vi.setConfig({ testTimeout: 60_000 });

const MEMBERS = ["owner", "editor", "researcher", "viewer"];

it("gives every member the same recording status, refuses everyone else, and nobody can write through it", async () => {
  const h = await accountFixture();
  try {
    await h.addResearcher();
    const page = `/authoring/projects/${h.projectId}/presenter-recordings/status`;
    const { digest, revision, document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const row = document.activeDraft.blocks.find((block): block is NarrationBlockV2 => block.type === "narration")!;

    // Never recorded.
    const empty = await (await h.request(page, "viewer")).json() as PresenterStatusView;
    expect(empty).toMatchObject({ projectId: h.projectId, script: { revision, digest }, nothingRecorded: true, removed: [] });
    expect(empty.sentences.length).toBeGreaterThan(0);
    expect(empty.sentences.every(({ state }) => state === "never_recorded")).toBe(true);

    // One take of the row's first sentence, published by an editor.
    const first = empty.sentences.find(({ rowId }) => rowId === row.id)!;
    const spoken = row.tokens.filter(({ spoken: said }) => said !== false);
    const words = spoken.slice(spoken.findIndex(({ id }) => id === first.startTokenId), spoken.findIndex(({ id }) => id === first.endTokenId) + 1);
    const sha256 = `sha256:${"c".repeat(64)}`, span = { startFrame: 0, endFrame: words.length * 5 };
    const published = await fetch(`${h.origin}/v1/projects/${h.projectId}/presenter-recordings/analyses`, {
      method: "POST", headers: { authorization: h.bearers.editor!, "content-type": "application/json" },
      body: JSON.stringify({
        schemaVersion: "presenter-analysis-submission/v1", projectId: h.projectId, script: { documentId: h.document.id, revision, digest },
        recordings: [{ file: { name: "A003.mov", sha256, byteSize: 1000 }, separateSound: null, hasPicture: true,
          pictureSize: { width: 1920, height: 1080 }, frameRate: "25/1", durationMs: words.length * 200, shotOn: "2026-12-14", shotAt: null,
          sync: { state: "not_needed", offsetMs: null } }],
        sentences: [{ rowId: row.id, words: words.map(({ id, value }) => ({ id, text: value })) }],
        takes: [{ rowId: row.id, recordingSha256: sha256, order: 1, span, readings: [{ sentenceIndex: 0, cut: span, noCutReason: null,
          said: { firstHeard: 0, words: words.map(({ value }) => value) },
          words: words.map(({ id }, i) => ({ scriptWordId: id, camera: "on", heard: { first: i, last: i }, timing: "measured", startMs: i * 200, endMs: i * 200 + 160 })),
          differences: [], reachesStart: true, reachesEnd: true, quietGaps: [] }] }],
      }) });
    expect(published.status, await published.clone().text()).toBe(201);

    const answers = await Promise.all(MEMBERS.map(async (who) => {
      const reply = await h.request(page, who);
      expect(reply.status, who).toBe(200);
      return await reply.text();
    }));
    expect(new Set(answers).size).toBe(1);
    const status = JSON.parse(answers[0]!) as PresenterStatusView;
    expect(status.nothingRecorded).toBe(false);
    const recorded = status.sentences.find(({ startTokenId }) => startTokenId === first.startTokenId)!;
    expect(recorded).toMatchObject({ state: "recorded", choice: "none", availability: "unknown", shotOn: "2026-12-14" });
    // The same answer with a token instead of the page's session.
    expect(await (await fetch(`${h.origin}/v1/projects/${h.projectId}/presenter-recordings/status`,
      { headers: { authorization: h.bearers.viewer! } })).text()).toBe(answers[0]);

    // The prospective edit is authorized and has no save or materialization side effect.
    const previewPage = page.replace(/status$/u, "edit-preview");
    const lease = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    const endOffset = words.at(-1)!.endOffset;
    const body = JSON.stringify({ script: status.script, commands: [{ kind: "edit_narration_text", rowId: row.id,
      startOffset: words[0]!.startOffset, endOffset, insertedText: "", editId: randomUUID() }] });
    const request = { method: "POST", body, headers: { "content-type": "application/json", "x-vera-write-session": lease } };
    const preview = await h.request(previewPage, "editor", request);
    expect(preview.status, await preview.clone().text()).toBe(200);
    expect(await preview.json()).toMatchObject({ script: status.script, touched: [{ effect: "removed" }],
      retainedRemovals: [{ entry: { readings: [], recordedEvidence: { readings: [{ readingId: recorded.readings[0]!.readingId }] } } }] });
    for (const who of ["viewer", "researcher", "outsider"]) expect((await h.request(previewPage, who, request)).status, who).toBe(403);
    expect((await h.request(previewPage, "editor", { ...request, headers: { "content-type": "application/json" } })).status).toBe(403);
    expect((await h.request(previewPage, "editor")).status).toBe(404);
    expect((await h.request(previewPage, "editor", { ...request, body: JSON.stringify({ ...JSON.parse(body),
      script: { ...status.script, revision: revision + 1 } }) })).status).toBe(409);
    expect(await (await h.request(page, "viewer")).text()).toBe(answers[0]);

    // Someone in no project, and a member asking for a project they are not in.
    expect((await h.request(page, "outsider")).status).toBe(403);
    const otherId = randomUUID();
    const other: ScriptDocumentV2 = { ...structuredClone(h.document), id: randomUUID(), projectId: otherId, title: "Another project" };
    await h.documents.createProject(h.actors.outsider!, { projectId: otherId, title: other.title, clientRequestId: randomUUID(), document: other });
    for (const who of MEMBERS) expect((await h.request(page.replace(h.projectId, otherId), who)).status, who).toBe(403);
    // The same script in the other project shows none of this project's recordings.
    expect(await (await h.request(page.replace(h.projectId, otherId), "outsider")).json()).toMatchObject({ nothingRecorded: true });

    // There is nothing to write to, even for an editor; the others are refused before that.
    for (const who of MEMBERS) {
      const edits = who === "owner" || who === "editor";
      const session = edits ? await h.auth.openWriteSession(h.projectId, h.actors[who]!) : undefined;
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        expect((await h.request(page, who, { method, body: "{}", headers: { "content-type": "application/json",
          ...(session && { "x-vera-write-session": session }) } })).status, `${who} ${method}`).toBe(edits ? 404 : 403);
      }
    }
    // Availability is never taken from the caller: the page's gate refuses any query.
    expect((await h.request(`${page}?availability=offline`, "viewer")).status).toBe(403);
    const saved = await h.documents.getDocument(h.projectId, h.actors.owner!);
    expect([saved.revision, saved.digest]).toEqual([revision, digest]);
  } finally { await h.stop(); }
});

it("does not flush or revalidate live script changes for a prospective recording edit", async () => {
  const route = vi.fn<(request: Request) => Promise<Response>>(() => Promise.resolve(Response.json({ accepted: true })));
  const hasPending = vi.fn(() => true), isActive = vi.fn(() => true);
  const flush = vi.fn(() => Promise.resolve(null)), revalidate = vi.fn(() => Promise.resolve());
  const { handleApi } = createProjectApiWiring(route, { hasPending, isActive, flush }, { revalidate });
  const request = new Request(`http://127.0.0.1/v1/projects/${randomUUID()}/presenter-recordings/edit-preview`, { method: "POST" });
  expect((await handleApi(request)).status).toBe(200);
  expect(route).toHaveBeenCalledExactlyOnceWith(request);
  expect(hasPending).not.toHaveBeenCalled();
  expect(isActive).not.toHaveBeenCalled();
  expect(flush).not.toHaveBeenCalled();
  expect(revalidate).not.toHaveBeenCalled();
});
