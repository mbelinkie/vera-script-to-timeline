import { randomUUID } from "node:crypto";
import { ContributionEvidenceReader, type ContributionPage } from "@vera/project-collaboration";
import { applyProjectContributionReviewMigration, createProjectApiHandler, ProjectCommentService } from "@vera/project-documents";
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


it("keeps the next page valid after the same person marks all reviewed elsewhere", async () => {
  const h = await harness();
  await applyProjectContributionReviewMigration(h.db);
  const api = createContributionApi(h.auth, new Uint8Array(32).fill(7));
  const comments = new ProjectCommentService(h.pool, h.auth);
  type View = Record<"viewToken" | "boundaryToken", string> & { pendingCount: number; nextReferenceId: string | null;
    visibleReferences: { semanticId: string }[] };
  const read = async (query: Record<string, string>) => await api.read(h.projectId, h.editor, query) as View;
  try {
    await read({});
    for (const revision of [0, 1]) await comments.applyOperation(h.projectId, h.owner, {
      expectedCommentRevision: revision, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId: randomUUID(), messageId: randomUUID(), body: "Generated comment",
        mentionActorIds: [], anchor: { kind: "block", blockId: h.rowIds[0] } },
    });
    const { viewToken } = await read({});
    const first = await read({ viewToken, range: "rev", limit: "1" });
    expect(first.pendingCount).toBe(2);
    expect(first.nextReferenceId).not.toBeNull();
    await api.review(h.projectId, h.editor, { boundaryToken: first.boundaryToken, clientMutationId: randomUUID() });
    const next = await read({ viewToken: first.viewToken, range: "rev", limit: "1", afterReferenceId: first.nextReferenceId! });
    expect(next.visibleReferences).toHaveLength(1);
    expect(next.visibleReferences[0]!.semanticId).not.toBe(first.visibleReferences[0]!.semanticId);
    // Starting over still sees the new reviewed position.
    expect((await read({ viewToken: first.viewToken, range: "rev", limit: "1" })).pendingCount).toBe(0);
  } finally { await h.collaboration.close(); }
}, 90_000);


it("does not lose recent or pending edits after the first 64 evidence pages", async () => {
  const h = await harness();
  await applyProjectContributionReviewMigration(h.db);
  const api = createContributionApi(h.auth, new Uint8Array(32).fill(7));
  try {
    await api.read(h.projectId, h.editor, {});
    await h.documents.putDocument(h.projectId, h.owner, { expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...h.document, title: "Today's edit" } });
    const view = await api.read(h.projectId, h.editor, {}) as { viewToken: string; pendingCount: number };
    expect(view.pendingCount).toBeGreaterThan(0);
    // Model a long evidence prefix at the reader boundary; the final page is
    // the real authorized, cutoff-pinned edit from the disposable project.
    const original = Reflect.get(ContributionEvidenceReader.prototype, "readPage");
    let real: ContributionPage;
    const spy = vi.spyOn(ContributionEvidenceReader.prototype, "readPage").mockImplementation(async function (this: ContributionEvidenceReader, projectId, principal, request) {
      const index = Number(request.pageToken ?? 0);
      if (index === 0) real = await original.call(this, projectId, principal, request);
      return index < 64 ? { ...real, records: [], nextPageToken: String(index + 1) } : real;
    });
    try {
      for (const range of ["d1", "d7", "all"]) {
        const filtered = await api.read(h.projectId, h.editor, { viewToken: view.viewToken, range }) as {
          pendingCount: number; rangeCount: number; coverage: string;
        };
        expect(filtered.pendingCount, range).toBe(view.pendingCount);
        expect(filtered.rangeCount, range).toBeGreaterThan(0);
        expect(filtered.coverage, range).toBe("complete");
      }
    } finally { spy.mockRestore(); }
  } finally { await h.collaboration.close(); }
}, 90_000);


it("retains pending contributions and reports partial coverage when nonempty evidence pages exceed the budget", async () => {
  const h = await harness();
  await applyProjectContributionReviewMigration(h.db);
  const api = createContributionApi(h.auth, new Uint8Array(32).fill(7));
  const comments = new ProjectCommentService(h.pool, h.auth);
  const create = (revision: number, threadId: string) => comments.applyOperation(h.projectId, h.owner, {
    expectedCommentRevision: revision, clientMutationId: randomUUID(),
    operation: { kind: "create", threadId, messageId: randomUUID(), body: "Generated comment",
      mentionActorIds: [], anchor: { kind: "block", blockId: h.rowIds[0] } },
  });
  try {
    for (let i = 0; i < 65; i++) await create(i, randomUUID());
    await api.read(h.projectId, h.editor, {}); // initial reviewed position
    const latest = randomUUID();
    await create(65, latest);
    const view = await api.read(h.projectId, h.editor, {}) as { viewToken: string; pendingCount: number };
    expect(view.pendingCount).toBe(1);
    // Use the actual reader and signed continuations, at one row per page.
    const original = Reflect.get(ContributionEvidenceReader.prototype, "readPage");
    const spy = vi.spyOn(ContributionEvidenceReader.prototype, "readPage").mockImplementation(function (this: ContributionEvidenceReader, projectId, principal, request) {
      return original.call(this, projectId, principal, { ...request, limit: 1 });
    });
    try {
      const filtered = await api.read(h.projectId, h.editor, { viewToken: view.viewToken, range: "all" }) as {
        pendingCount: number; coverage: string; visibleReferences: { semanticId: string }[];
      };
      expect(filtered.pendingCount).toBe(1);
      expect(filtered.coverage).toBe("partial");
      expect(filtered.visibleReferences.some(ref => ref.semanticId === latest)).toBe(true);
    } finally { spy.mockRestore(); }
  } finally { await h.collaboration.close(); }
}, 90_000);

it("lets an Editor read contributions and mark them reviewed while the script is locked (#2046)", async () => {
  const h = await harness();
  await applyProjectContributionReviewMigration(h.db);
  const api = createContributionApi(h.auth, new Uint8Array(32).fill(7));
  type View = { boundaryToken: string; viewToken: string; pendingCount: number };
  try {
    await api.read(h.projectId, h.editor, {});
    const save = (principal: typeof h.owner, expectedRevision: number, title: string) => h.documents.putDocument(h.projectId, principal,
      { expectedRevision, clientMutationId: randomUUID(), document: { ...h.document, title } });
    await save(h.owner, 0, "Second draft");
    await h.collaboration.setScriptLock(h.projectId, h.owner, true);
    const view = await api.read(h.projectId, h.editor, {}) as View;
    expect(view.pendingCount).toBeGreaterThan(0);
    await api.review(h.projectId, h.editor, { boundaryToken: view.boundaryToken, clientMutationId: randomUUID() });
    expect((await api.read(h.projectId, h.editor, { viewToken: view.viewToken, range: "rev" }) as View).pendingCount).toBe(0);
    await expect(save(h.editor, 1, "Refused")).rejects.toMatchObject({ code: "script_locked" });
  } finally { await h.collaboration.close(); }
}, 90_000);
