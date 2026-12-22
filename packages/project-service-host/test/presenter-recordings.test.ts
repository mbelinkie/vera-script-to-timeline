import type { PresenterAnalysisV1, PresenterRecordingsV1 } from "@vera/contracts/v2";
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
    const session = await h.auth.openWriteSession(h.projectId, h.actors.editor!);
    expect((await h.request(page + "/analyses", "editor", { method: "POST", body: JSON.stringify(submission),
      headers: { "content-type": "application/json", "x-vera-write-session": session } })).status).toBe(404);
  } finally { await h.stop(); }
});
