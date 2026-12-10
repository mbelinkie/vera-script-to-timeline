import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { ProjectCommentService } from "@vera/project-documents";
import { accountFixture } from "./account-fixture.js";
import { readProjectSession } from "../browser/next/read-project.js";
import { commentRanges, readCommentEvidence } from "../browser/next/z22-data.js";

function isCommentRequest([path]: Parameters<typeof fetch>): boolean {
  if (typeof path !== "string") throw new Error("Expected relative URL");
  return path.endsWith("/comments");
}

it("reads persisted text evidence through the authorized Viewer account, with no write lease or credential in the result", async () => {
  const h = await accountFixture();
  try {
    const row = h.document.activeDraft.blocks[0];
    if (row?.type !== "narration" || !row.tokens[0]) throw new Error("Expected saved narration");
    const token = row.tokens[0];
    const service = new ProjectCommentService(h.pool, h.auth);
    const before = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const threadId = randomUUID();
    const anchor = { kind: "text", blockId: row.id, startTokenId: token.id,
      endTokenId: token.id };
    await service.applyOperation(h.projectId, h.actors.owner!, {
      expectedCommentRevision: 0, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId, messageId: randomUUID(), body: "Private synthetic body",
        mentionActorIds: [], anchor },
    });
    const requestFor = (who: string) => vi.fn<typeof fetch>(async (path, init) => {
      if (typeof path !== "string") throw new Error("Expected relative URL");
      expect(path.startsWith("/authoring/")).toBe(true);
      expect(init?.method).toBe("GET");
      expect(init?.credentials).toBe("same-origin");
      const headers = new Headers(init?.headers);
      expect(headers.has("Authorization")).toBe(false);
      expect(headers.has("X-VERA-Session")).toBe(false);
      if (path.endsWith("/comments")) expect(headers.get("X-VERA-CSRF")).toBeTruthy();
      headers.set("Sec-Fetch-Site", "same-origin");
      headers.set("Cookie", h.cookies[who]!);
      return fetch(h.origin + path, { ...init, headers });
    });
    const viewer = requestFor("viewer");
    const { savedProject, get } = await readProjectSession(h.projectId, "", viewer, { includeHeaderContext: true });
    const result = { ...savedProject, commentView: await readCommentEvidence(get, savedProject.head, savedProject.headerContext.mode, new Map()) };
    expect(result.headerContext.role).toBe("viewer");
    expect(result.head).toEqual(before);
    expect(result.commentView).toMatchObject({ projectId: h.projectId, documentRevision: before.revision,
      commentRevision: 1, threads: [{ id: threadId, attachment: { anchor, status: "attached" } }] });
    expect(commentRanges(row, result.commentView, result.head)).toEqual([{
      threadId, start: token.startOffset, end: token.endOffset, tokenIds: [token.id],
    }]);
    expect(JSON.stringify(result)).not.toContain("Private synthetic body");
    expect(viewer.mock.calls.map(([path]) => path)).toEqual([
      "/authoring/account", "/authoring/projects/" + h.projectId,
      "/authoring/projects/" + h.projectId + "/document",
      "/authoring/projects/" + h.projectId + "/access",
      "/authoring/projects/" + h.projectId + "/comments",
    ]);
    const outsider = requestFor("outsider");
    await expect(readProjectSession(h.projectId, "", outsider)).rejects.toThrow();
    expect(outsider.mock.calls.some(isCommentRequest)).toBe(false);
    expect((await h.db.query("SELECT id FROM vera_project_write_sessions WHERE project_id=$1", [h.projectId])).rows).toEqual([]);
    expect(await h.documents.getDocument(h.projectId, h.actors.owner!)).toEqual(before);
  } finally { await h.stop(); }
}, 90_000);

it("fails closed on denied, malformed, foreign, or nonmatching comment revisions without losing the saved read", async () => {
  const projectId = randomUUID();
  const project = { projectId, title: "Synthetic" };
  const head = { projectId, revision: 4, digest: "sha256:" + "a".repeat(64),
    document: { projectId, schemaVersion: "script-document/v2", activeDraft: { blocks: [], supportingItems: [] } } };
  const view = { projectId, documentRevision: 4, commentRevision: 12, threads: [] };
  for (const mode of ["local", "account"]) {
    for (const [index, reply] of [
      Response.json(view), Response.json({ ...view, projectId: randomUUID() }),
      Response.json({ ...view, documentRevision: 3 }), Response.json({ ...view, documentRevision: 5 }),
      Response.json({ ...view, threads: [null] }), new Response("invalid json"),
      ...[401, 403, 404, 503].map(status => Response.json(view, { status })),
    ].entries()) {
      const request = vi.fn<typeof fetch>((path) => {
        if (typeof path !== "string") throw new Error("Expected relative URL");
        if (path === "/authoring/account") return Promise.resolve(mode === "local"
          ? Response.json({ mode }, { status: 404 }) : Response.json({ mode, csrfToken: "synthetic" }));
        if (path.endsWith("/comments")) {
          if (mode === "local") throw new Error("Local mode must not request comments");
          return Promise.resolve(reply);
        }
        return Promise.resolve(path.endsWith("/document") ? Response.json(head) : Response.json({ project }));
      });
      const { savedProject, get } = await readProjectSession(projectId, "a".repeat(64), request, { includeHeaderContext: true });
      const result = { ...savedProject, commentView: await readCommentEvidence(get, savedProject.head, savedProject.headerContext.mode, new Map()) };
      expect(result.head).toEqual(head);
      // The matching authorized reply is the first reply in each mode.
      if (mode === "account" && index === 0) expect(result.commentView).toEqual(view);
      else expect(result.commentView).toBeNull();
      expect(request.mock.calls.filter(isCommentRequest)).toHaveLength(mode === "local" ? 0 : 1);
    }
  }
});
