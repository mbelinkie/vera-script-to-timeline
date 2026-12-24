import { randomUUID } from "node:crypto";
import { applyProjectContributionReviewMigration, createProjectApiHandler } from "@vera/project-documents";
import { expect, it, vi } from "vitest";
import { harness } from "../../project-collaboration/test/helpers.js";
import { createContributionApi } from "../src/contribution-api.js";
import { createProjectApiWiring } from "../src/serve.js";

it("keeps the view cutoff and prior visit frozen, rechecks review and isolates actors", async () => {
  const h = await harness();
  await applyProjectContributionReviewMigration(h.db);
  let subject = "editor";
  const deps = { authorization: h.auth, documents: h.documents,
    identity: { authenticate: () => Promise.resolve({ issuer: "https://trusted.suite.test", subject }) } };
  const path = `http://localhost/v1/projects/${h.projectId}/contributions`;
  const request = (suffix = "", body?: object) => new Request(path + suffix, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const disabled = createProjectApiHandler(deps);
  expect((await disabled(request())).status).toBe(404);
  expect((await disabled(request("/review", {}))).status).toBe(404);
  const route = createProjectApiHandler({ ...deps, contributions: createContributionApi(h.auth, new Uint8Array(32).fill(7)) });
  const flush = vi.fn(() => Promise.resolve(null));
  const revalidate = vi.fn(() => Promise.resolve());
  const { handleApi } = createProjectApiWiring(route, { hasPending: () => true, isActive: () => true, flush }, { revalidate });
  type View = { boundaryToken: string; viewToken: string; pendingCount: number; rangeCount: number; cutoff: { documentRevision: number } };
  const read = async (suffix = ""): Promise<View> => {
    const result = await handleApi(request(suffix));
    expect(result.status, await result.clone().text()).toBe(200);
    return await result.json() as View;
  };
  const filter = (view: View, range: string) => `?${new URLSearchParams({ viewToken: view.viewToken, range })}`;
  try {
    expect((await read()).pendingCount).toBe(0);
    await h.documents.putDocument(h.projectId, h.owner, { expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...h.document, title: "Second draft" } });
    const first = await read();
    expect(first.pendingCount).toBeGreaterThan(0);
    const priorRange = await read(filter(first, "visit"));
    expect(priorRange.rangeCount).toBeGreaterThan(0);
    await h.documents.putDocument(h.projectId, h.owner, { expectedRevision: 1, clientMutationId: randomUUID(),
      document: { ...h.document, title: "Third draft" } });
    const latest = await read();
    expect(latest.cutoff.documentRevision).toBe(2);
    const repeated = await read(filter(first, "visit"));
    expect(repeated.cutoff).toEqual(first.cutoff);
    expect(repeated.rangeCount).toBe(priorRange.rangeCount);
    expect(repeated.viewToken).toBe(first.viewToken);
    expect((await handleApi(request("/review", { boundaryToken: first.boundaryToken, clientMutationId: randomUUID() }))).status).toBe(200);
    expect((await read(filter(first, "rev"))).pendingCount).toBe(0);
    expect((await read(filter(latest, "rev"))).pendingCount).toBeGreaterThan(0);
    expect((await handleApi(request(filter({ ...first, viewToken: first.viewToken + "x" }, "rev")))).status).toBe(400);
    subject = "viewer";
    expect((await handleApi(request(filter(first, "rev")))).status).toBe(400);
    expect((await read()).pendingCount).toBe(0);
    expect(flush).not.toHaveBeenCalled();
    expect(revalidate).not.toHaveBeenCalled();
  } finally { await h.collaboration.close(); }
}, 90_000);
