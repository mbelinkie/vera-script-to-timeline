import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createResearchClient, pageSource } from "../src/research-clip-client.js";
import { createPage, applyExactPageRevision, pinNewPlacement } from "../src/page-revision.js";
import { ids, buildBaseHistory } from "./page-revision-scenario.js";
const project = "00000000-0000-4000-8000-000000000999";
const bytes = Buffer.from("fixture bytes (decoder is tested at the capture adapter)");
const history = createPage({ pageId: ids.page, sourceId: ids.source,
  capture: { captureId: ids.cap1, rasterDigest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
    width: 2, height: 2 }, savedAt: "2026-12-01T10:00:00.000Z" });
const revision = history.revisions[0]!;
const source = pageSource(project, revision);
const base = "/api/projects/" + project + "/pages/" + ids.page + "/revisions/1";
const response = () => Response.json(revision);
const png = (body: Buffer = bytes) => new Response(new Uint8Array(body), { headers: { "content-type": "image/png" } });
function client(handler: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
  const request = vi.fn(async (url: URL | RequestInfo, init?: RequestInit) => handler(new URL(url instanceof Request ? url.url : url), init));
  return { api: createResearchClient({ bearer: "synthetic", request }), request };
}
it("reads only exact revision and raster paths with hashes; independently checks bytes", async () => {
  const { api, request } = client((url, init) => {
    expect(url.searchParams.get("revisionHash")).toBe(source.revisionHash);
    expect(init?.redirect).toBe("manual");
    return url.pathname === base ? response() : png();
  });
  expect(await api.exactPageRaster(source)).toEqual({ revision, bytes });
  expect(request.mock.calls.map(([url]) => new URL(url instanceof Request ? url.url : url).pathname)).toEqual([base, base + "/raster"]);
  const changed = client(url => url.pathname === base ? response() : png(Buffer.from("changed")));
  await expect(changed.api.exactPageRaster(source)).rejects.toThrow("changed");
});
it("refuses foreign source, wrong hash, 403/404 and redirects without a latest fallback", async () => {
  for (const status of [401, 403, 404, 302]) {
    const { api, request } = client(() => new Response(null, { status }));
    await expect(api.exactPageRaster(source)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  }
  const wrong = client(() => response());
  await expect(wrong.api.exactPageRaster({ ...source, sourceId: ids.cap2 })).rejects.toThrow("different");
  await expect(wrong.api.exactPageRaster({ ...source, revisionHash: "sha256:" + "a".repeat(64) })).rejects.toThrow("different");
  expect(wrong.request).toHaveBeenCalledTimes(2);
  const controller = new AbortController(); controller.abort();
  await expect(wrong.api.exactPageRaster(source, controller.signal)).rejects.toThrow();
  expect(wrong.request).toHaveBeenCalledTimes(2);
});
it("validates the latest item envelope including project and source", async () => {
  const item = { kind: "page", id: ids.page, sourceId: ids.source, projectId: project,
    head: { revision: 1, revisionHash: revision.revisionHash }, revision };
  expect(await client(() => Response.json(item)).api.latestPage(project, ids.source)).toEqual(revision);
  await expect(client(() => Response.json({ ...item, projectId: ids.cap3 })).api.latestPage(project, ids.source)).rejects.toThrow("identity");
});
it("applies independent exact reads without loading a sparse history", () => {
  const history = buildBaseHistory();
  const current = history.revisions.at(-1)!;
  const target = history.revisions[5]!;
  const pin = pinNewPlacement(history, { placementId: ids.placementA });
  const command = { kind: "explicit_apply" as const, authorized: true, placementId: pin.placementId,
    expectedPin: pin, toRevision: target.revision, toRevisionHash: target.revisionHash };
  expect(applyExactPageRevision(current, target, pin, command)).toMatchObject({ ok: true, pin: { revisionHash: target.revisionHash } });
  expect(applyExactPageRevision(undefined, target, pin, command)).toEqual({ ok: false, reason: "pinned_revision_missing" });
  expect(applyExactPageRevision(current, history.revisions[0], pin, command)).toEqual({ ok: false, reason: "unknown_revision" });
});
