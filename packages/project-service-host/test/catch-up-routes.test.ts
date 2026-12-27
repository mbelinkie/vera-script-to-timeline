import { randomBytes, randomUUID } from "node:crypto";
import { ProjectCommentService } from "@vera/project-documents";
import { ContributionEvidenceReader } from "@vera/project-collaboration";
import { expect, it, vi } from "vitest";
import { accountFixture } from "./account-fixture.js";

// #793: the signed-in gateway to Show contributions. Whoever asks is the session's person, whatever the request says.
const fixture = (on = true) => accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  undefined, undefined, undefined, undefined, undefined, undefined, undefined, on ? new Uint8Array(randomBytes(32)) : undefined);
type Host = Awaited<ReturnType<typeof fixture>>;
interface View { selfActorId: string; boundaryToken: string; viewToken: string; pendingCount: number; rangeCount: number }
const at = (h: Host) => `/authoring/projects/${h.projectId}/contributions`;
const read = async (h: Host, who: string, query: Record<string, string> = {}) => {
  const response = await h.request(at(h) + (Object.keys(query).length ? "?" + new URLSearchParams(query).toString() : ""), who);
  return { status: response.status, view: await response.json() as View, cache: response.headers.get("cache-control") };
};
const review = async (h: Host, who: string, boundaryToken: string, headers: Record<string, string> = {}, more: object = {}) =>
  (await h.request(at(h) + "/review", who, { method: "POST", headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ boundaryToken, clientMutationId: randomUUID(), ...more }) })).status;
const retitle = async (h: Host, title: string) => {
  const { document, revision } = await h.documents.getDocument(h.projectId, h.actors.owner!);
  await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: revision, clientMutationId: randomUUID(), document: { ...document, title } });
};
const stored = async (h: Host) => (await h.db.query("SELECT * FROM stt_contribution_review ORDER BY actor_id")).rows;

it("says nothing about contributions, and has no route, until the host turns them on", async () => {
  const h = await fixture(false);
  try {
    expect(await (await h.request("/authoring/account")).json()).not.toHaveProperty("contributions");
    expect((await read(h, "owner")).status).toBe(404);
    expect(await review(h, "owner", "x")).not.toBe(200);
  } finally { await h.stop(); }
}, 90_000);

it("reads and acknowledges only as the signed-in member, and only with their own boundary", async () => {
  const h = await fixture();
  try {
    expect(await (await h.request("/authoring/account", "editor")).json()).toMatchObject({ contributions: true });
    await h.addResearcher();
    for (const who of ["owner", "editor", "researcher", "viewer"]) {
      const first = await read(h, who);
      expect([first.status, first.view.selfActorId, first.view.pendingCount, first.cache], who).toEqual([200, h.actors[who]!.principalId, 0, "no-store"]);
    }
    await retitle(h, "Second title");
    const mine = (await read(h, "editor")).view, theirs = (await read(h, "viewer")).view;
    expect(mine.pendingCount).toBeGreaterThan(0);
    const before = await stored(h);

    // Not a member, no session, another site, no CSRF proof, or somebody else's proof.
    expect((await read(h, "outsider")).status).toBe(403);
    expect(await review(h, "outsider", mine.boundaryToken)).toBe(403);
    expect(await review(h, "editor", mine.boundaryToken, { cookie: "qa_account=unknown" })).toBe(401);
    expect(await review(h, "editor", mine.boundaryToken, { origin: "https://elsewhere.test" })).toBe(403);
    expect(await review(h, "editor", mine.boundaryToken, { "sec-fetch-site": "cross-site" })).toBe(403);
    expect(await review(h, "editor", mine.boundaryToken, { "x-vera-csrf": "" })).toBe(403);
    expect(await review(h, "editor", mine.boundaryToken, { "x-vera-csrf": h.sessions.get(h.cookies.owner!)!.csrfToken })).toBe(403);
    // Another member's boundary or view, a changed one, a named actor, and roles that may only look.
    expect(await review(h, "owner", mine.boundaryToken)).toBe(400);
    expect(await review(h, "editor", theirs.boundaryToken)).toBe(400);
    expect(await review(h, "editor", mine.boundaryToken + "x")).toBe(400);
    expect(await review(h, "editor", mine.boundaryToken, {}, { actorId: h.actors.owner!.principalId })).toBe(400);
    expect(await review(h, "viewer", theirs.boundaryToken)).toBe(403);
    expect(await review(h, "researcher", (await read(h, "researcher")).view.boundaryToken)).toBe(403);
    for (const query of [{ range: "rev" }, { refresh: "true" }]) {
      expect((await read(h, "owner", { viewToken: mine.viewToken, ...query })).status).toBe(400);
      expect((await read(h, "outsider", { viewToken: mine.viewToken, ...query })).status).toBe(403);
    }
    expect((await stored(h)).map(row => ({ ...row as object, visit_document: undefined })))
      .toEqual(before.map(row => ({ ...row as object, visit_document: undefined })));

    // The gateway forwards only the session's own bearer.
    expect(await review(h, "editor", mine.boundaryToken, { authorization: h.bearers.owner! })).toBe(200);
    expect((await read(h, "editor")).view.pendingCount).toBe(0);
    expect((await read(h, "owner", {})).view.selfActorId).toBe(h.actors.owner!.principalId);

    // A changed role ends the old view. Someone removed can't read, look again or acknowledge.
    await retitle(h, "Third title");
    const late = (await read(h, "editor")).view;
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, "producer");
    expect((await read(h, "editor", { viewToken: late.viewToken, refresh: "true" })).status).toBe(400);
    expect(await review(h, "editor", late.boundaryToken)).toBe(400);
    expect((await read(h, "editor")).view.pendingCount).toBe(late.pendingCount);
    const current = (await read(h, "editor")).view;
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.editor!.principalId, null);
    expect((await read(h, "editor")).status).toBe(403);
    expect((await read(h, "editor", { viewToken: current.viewToken, refresh: "true" })).status).toBe(403);
    expect(await review(h, "editor", current.boundaryToken)).toBe(403);
  } finally { await h.stop(); }
}, 90_000);

it("counts one opening of the page as one visit, however often it has to ask", async () => {
  const h = await fixture();
  try {
    await read(h, "editor");
    await retitle(h, "Second title");
    const visit = randomUUID();
    const waiting = async (who: string, query: Record<string, string>) =>
      (await read(h, who, { viewToken: (await read(h, who, query)).view.viewToken, range: "visit" })).view.rangeCount;
    await read(h, "editor", { visit });
    // The answer to that was lost. Asked again it is the same visit; a new page is another.
    expect(await waiting("editor", { visit })).toBeGreaterThan(0);
    expect(await waiting("editor", { visit: randomUUID() })).toBe(0);
    // Someone else can't take it over, and it doesn't go with a view.
    expect(await waiting("viewer", { visit })).toBe(0);
    const { viewToken } = (await read(h, "editor")).view;
    for (const query of [{ visit: "one" }, { visit, viewToken }, { visit, range: "all" }] as Record<string, string>[]) {
      expect((await read(h, "editor", query)).status, JSON.stringify(query)).toBe(400);
    }
  } finally { await h.stop(); }
}, 90_000);

it("keeps an edit in the next page's last visit when a changed role made this page open again", async () => {
  const h = await fixture();
  try {
    await read(h, "viewer");
    const visit = randomUUID();
    const opened = (await read(h, "viewer", { visit })).view, visits = await stored(h);
    await retitle(h, "While the page was open");
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.viewer!.principalId, "editor");
    expect((await read(h, "viewer", { viewToken: opened.viewToken, refresh: "true" })).status).toBe(400);
    // The page opens again by itself, twice at once: it sees the edit, and neither is another visit.
    for (const { view } of await Promise.all([read(h, "viewer", { visit }), read(h, "viewer", { visit })])) expect(view.pendingCount).toBe(1);
    expect(await stored(h)).toEqual(visits);
    // Reloaded, the edit arrived since the last visit, as well as being unreviewed.
    const { view } = await read(h, "viewer", { visit: randomUUID() });
    expect((await read(h, "viewer", { viewToken: view.viewToken, range: "visit" })).view).toMatchObject({ pendingCount: 1, rangeCount: 1 });
    // What was marked reviewed meanwhile is read afresh, not remembered with the visit.
    expect(await review(h, "viewer", view.boundaryToken)).toBe(200);
    expect((await read(h, "viewer", { visit })).view.pendingCount).toBe(0);
  } finally { await h.stop(); }
}, 90_000);

it("does not read everything again when nothing has changed, or when only this person writes", async () => {
  const h = await fixture();
  const from: (number | undefined)[] = [];
  const spy = vi.spyOn(ContributionEvidenceReader.prototype, "readPage");
  const look = async (viewToken: string) => {
    spy.mockClear();
    const { view } = await read(h, "owner", { viewToken, refresh: "true", range: "rev" });
    from.push(spy.mock.calls[0]?.[2].after?.documentRevision);
    return view as View & { unchanged?: true };
  };
  try {
    await read(h, "owner");
    await retitle(h, "Second title");
    let view: View & { unchanged?: true } = (await read(h, "owner")).view;
    expect(view.pendingCount).toBe(0);
    view = await look(view.viewToken);
    expect(view.unchanged).toBe(true);
    await retitle(h, "Third title");
    view = await look(view.viewToken);
    // Then someone else writes, and that is still found.
    const { document, revision } = await h.documents.getDocument(h.projectId, h.actors.editor!);
    await h.documents.putDocument(h.projectId, h.actors.editor!, { expectedRevision: revision, clientMutationId: randomUUID(), document: { ...document, title: "Fourth title" } });
    view = await look(view.viewToken);
    expect(view.pendingCount).toBe(1);
    // Pending work is not skipped by the look after it.
    await retitle(h, "Fifth title");
    view = await look(view.viewToken);
    expect(view.pendingCount).toBe(1);
    expect(from).toEqual([undefined, 1, 2, 2]);
  } finally { spy.mockRestore(); await h.stop(); }
}, 90_000);

it("looks again without another visit, so what arrived since the last visit stays listed", async () => {
  const h = await fixture();
  try {
    await read(h, "editor");
    await retitle(h, "Second title");
    const opened = (await read(h, "editor")).view, visits = await stored(h);
    const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const comments = new ProjectCommentService(h.pool, h.auth);
    const { commentRevision } = await comments.getComments(h.projectId, h.actors.owner!);
    await comments.applyOperation(h.projectId, h.actors.owner!, { expectedCommentRevision: commentRevision,
      clientMutationId: randomUUID(), operation: { kind: "create", threadId: randomUUID(), messageId: randomUUID(), body: "Later",
        mentionActorIds: [], anchor: { kind: "block", blockId: document.activeDraft.blocks[0]!.id } } });
    const again = await read(h, "editor", { viewToken: opened.viewToken, refresh: "true", range: "visit" });
    expect(again.status).toBe(200);
    expect(again.view.boundaryToken).not.toBe(opened.boundaryToken);
    // From before this page opened up to now: a second visit would have left only the comment.
    expect(again.view.pendingCount).toBe(opened.pendingCount + 1);
    expect(again.view.rangeCount).toBe(opened.pendingCount + 1);
    expect(await stored(h)).toEqual(visits);
    // The captured boundary still ends where it did.
    expect(await review(h, "editor", opened.boundaryToken)).toBe(200);
    expect((await read(h, "editor", { viewToken: again.view.viewToken, refresh: "true" })).view.pendingCount).toBe(1);
    for (const query of [{ refresh: "true" }, { viewToken: again.view.viewToken, refresh: "yes" },
      { viewToken: again.view.viewToken, refresh: "true", afterReferenceId: "x" }] as Record<string, string>[]) {
      expect((await read(h, "editor", query)).status, JSON.stringify(query)).toBe(400);
    }
  } finally { await h.stop(); }
}, 90_000);
