import type { CommentAnchorCaptureV2 } from "@vera/contracts/authoring-v2";
import { expect, it } from "vitest";

type Anchor = { kind: "text"; blockId: string; startTokenId: string; endTokenId: string };
type Draft = { kind: string; threadId: string; body?: string; mentionActorIds?: string[]; selected?: { anchor: Anchor } };
type View = { projectId: string; documentRevision: number; commentRevision: number; threads: { id: string; resolved: boolean; attachment: { status: string } }[] };
type Input = { expectedCommentRevision: number; clientMutationId: string; operation: { kind: string; threadId: string; body?: string; messageId?: string; mentionActorIds?: string[]; anchor?: Anchor; anchorCapture?: CommentAnchorCaptureV2 } };
type Context = { projectId: string; canComment: boolean; canEdit: boolean; view: View; liveSequence?: number };
type Client = { read(projectId: string, signal?: AbortSignal): Promise<View>; submit(projectId: string, input: Input, signal?: AbortSignal): Promise<unknown> };
type Composer = {
  snapshot(): { draft: Draft | null; status: string; view: View; choices: { actorId: string; label: string }[] };
  setContext(context: Context): void;
  begin(intent: { kind: string; threadId?: string; body?: string; anchor?: Anchor }): boolean;
  edit(body: string): boolean;
  mention(id: string, included?: boolean): boolean;
  chooseReattachment(): boolean;
  recapture(): boolean;
  submit(): Promise<void>;
  retry(): Promise<void>;
};
const { createCommentsClient } = await import(new URL("../browser/comments-client.js", import.meta.url).href) as {
  createCommentsClient(this: void, request: (path: string, options: RequestInit) => Promise<Response>): Client;
};
const { createCommentComposer, commentSelectionActions } = await import(new URL("../browser/comments-composer.js", import.meta.url).href) as {
  createCommentComposer(this: void, options: {
    client: Client; selection: () => unknown; directory: (projectId: string) => { actorId: string; label: string; active?: boolean }[];
    makeId: () => string; onAccepted?: (draft: Draft, receipt: unknown) => void;
  }): Composer;
  commentSelectionActions(this: void, context: { canComment: boolean; canEdit: boolean }, editorActions: string[]): string[];
};
const id = (n: number) => "00000000-0000-4000-8000-" + n.toString(16).padStart(12, "0");
const project = id(1), editor = id(2), viewer = id(3), inactive = id(4);
const anchor: Anchor = { kind: "text", blockId: id(5), startTokenId: id(6), endTokenId: id(7) };
const newAnchor = { ...anchor, startTokenId: id(8) };
function fixture() {
  let sequence = 100, actor = viewer, canWrite = true, role = false;
  let fail: "lost" | "503" | "409" | "403" | "selection_changed" | "access_changed" | null = null;
  let capture = { projectId: project, documentRevision: 1, liveSequence: 5, anchor,
    liveText: { quote: "selected words", startRelative: "AQ==", endRelative: "Ag==", characterDigest: "1".repeat(64) } } satisfies CommentAnchorCaptureV2;
  let targets = [{ actorId: editor, label: "Alex" }, { actorId: viewer, label: "Alex" }, { actorId: inactive, label: "Inactive", active: false }];
  const view: View = { projectId: project, documentRevision: 1, commentRevision: 0, threads: [] };
  const requests: Input[] = [], events: { actor: string; input: Input }[] = [];
  const receipts = new Map<string, { input: Input; commentRevision: number }>();
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
  const route = (path: string, options: RequestInit) => {
    expect(path).toBe("/v1/projects/" + project + "/comments" + (options.method === "POST" ? "/operations" : ""));
    if (options.method === "GET") return json(view);
    if (typeof options.body !== "string") throw new Error("Expected JSON body");
    const input = JSON.parse(options.body) as Input;
    requests.push(input);
    expect(Object.keys(input).sort()).toEqual(["clientMutationId", "expectedCommentRevision", "operation"]);
    expect(input.operation).not.toHaveProperty("actorId");
    expect(input.operation).not.toHaveProperty("id");
    if (!canWrite || fail === "403") { fail = null; return json({}, 403); }
    if (fail === "503") { fail = null; return json({}, 503); }
    if (fail === "409") { fail = null; view.commentRevision++; return json({}, 409); }
    if (fail === "selection_changed") { fail = null; return json({ commentAnchor: "selection_changed" }, 409); }
    const key = actor + input.clientMutationId;
    const prior = receipts.get(key);
    if (prior) {
      expect(input).toEqual(prior.input);
      return json({ projectId: project, clientMutationId: input.clientMutationId, commentRevision: prior.commentRevision, duplicateDelivery: true });
    }
    if (input.expectedCommentRevision !== view.commentRevision) return json({}, 409);
    const op = input.operation;
    if (!["create", "reply"].includes(op.kind) && !role) return json({}, 403);
    if (op.kind === "create") view.threads.push({ id: op.threadId, resolved: false, attachment: { status: "attached" } });
    const thread = view.threads.find(t => t.id === op.threadId)!;
    if (op.kind === "resolve" || op.kind === "reopen") thread.resolved = op.kind === "resolve";
    if (op.kind === "reattach") thread.attachment.status = "attached";
    view.commentRevision++;
    events.push({ actor, input });
    receipts.set(key, { input, commentRevision: view.commentRevision });
    if (fail === "lost") { fail = null; throw new Error("response lost"); }
    if (fail === "access_changed") { fail = null; return json({ error: "access_changed" }, 409); }
    return json({ projectId: project, clientMutationId: input.clientMutationId, commentRevision: view.commentRevision, duplicateDelivery: false });
  };
  const client = createCommentsClient((path, options) => Promise.resolve().then(() => route(path, options)));
  const accepted: Draft[] = [];
  const composer = createCommentComposer({ client, selection: () => capture, directory: () => targets,
    makeId: () => id(sequence++), onAccepted: draft => accepted.push(draft) });
  const context = () => ({ projectId: project, canComment: canWrite, canEdit: role, view: structuredClone(view), liveSequence: capture.liveSequence });
  composer.setContext(context());
  return { composer, requests, events, accepted, view, context, setActor: (next: string, edit: boolean) => { actor = next; role = edit; composer.setContext(context()); },
    capture: () => capture, fail: (next: typeof fail) => { fail = next; }, select: (next: Anchor) => { capture = { ...capture, anchor: next }; },
    revoke: () => { canWrite = false; }, retire: () => { targets = targets.filter(t => t.actorId !== editor); } };
}

it("allows Viewer Add comment only, sends verified stable mention IDs and retries identical duplicate delivery", async () => {
  const f = fixture(), c = f.composer;
  expect(commentSelectionActions(f.context(), ["Split", "Add visual"])).toEqual(["Add comment"]);
  expect(c.begin({ kind: "create", anchor, body: "draft" })).toBe(true);
  expect(c.snapshot().choices).toEqual([{ actorId: editor, label: "Alex" }, { actorId: viewer, label: "Alex" }]);
  expect(c.mention("Alex")).toBe(false);
  expect(c.mention(inactive)).toBe(false);
  expect(c.mention(editor)).toBe(true);
  f.fail("lost");
  await Promise.all([c.submit(), c.submit()]);
  expect(f.requests).toHaveLength(1);
  expect(c.snapshot()).toMatchObject({ status: "retry", draft: { body: "draft" } });
  await c.retry();
  expect(f.requests[1]).toEqual(f.requests[0]);
  expect(f.events).toHaveLength(1);
  expect(f.events[0]).toMatchObject({ actor: viewer, input: { operation: { kind: "create", anchor, mentionActorIds: [editor] } } });
  expect(f.accepted).toHaveLength(1);
  expect(c.snapshot().draft).toBeNull();
  const threadId = f.events[0]!.input.operation.threadId;
  f.setActor(editor, true);
  expect(c.begin({ kind: "reply", threadId, body: "reply" })).toBe(true);
  await c.submit();
  expect(f.events[1]).toMatchObject({ actor: editor, input: { operation: { kind: "reply", threadId, body: "reply", mentionActorIds: [] } } });
});

it("retains the draft after stale CAS and requires explicit confirmation on the refreshed basis", async () => {
  const f = fixture(), c = f.composer;
  c.begin({ kind: "create", body: "keep me" });
  f.fail("409");
  await c.submit();
  expect(c.snapshot()).toMatchObject({ status: "confirm", draft: { body: "keep me" }, view: { commentRevision: 1 } });
  expect(f.requests).toHaveLength(1);
  await c.retry();
  expect(f.requests).toHaveLength(1);
  await c.submit();
  expect(f.requests[1]).toMatchObject({ expectedCommentRevision: 1, operation: f.requests[0]!.operation });
  expect(f.requests[1]!.clientMutationId).not.toBe(f.requests[0]!.clientMutationId);
  expect(f.events).toHaveLength(1);
});

it("replays a committed request when the account generation changes before its receipt arrives", async () => {
  const f = fixture(), c = f.composer;
  expect(c.begin({ kind: "create", body: "keep the original submission" })).toBe(true);
  f.fail("access_changed");
  await c.submit();
  expect(f.events).toHaveLength(1);
  expect(c.snapshot()).toMatchObject({ status: "retry", draft: { body: "keep the original submission" } });
  await c.retry();
  expect(f.requests[1]).toEqual(f.requests[0]);
  expect(f.events).toHaveLength(1);
  expect(c.snapshot().draft).toBeNull();
});

it("requires a fresh selection after an anchor conflict even when the saved revision has not changed", async () => {
  const f = fixture(), c = f.composer;
  c.begin({ kind: "create", body: "keep this draft" });
  f.fail("selection_changed");
  await c.submit();
  expect(c.snapshot()).toMatchObject({ status: "confirm", draft: { body: "keep this draft", selected: null } });
  await c.submit();
  expect(f.requests).toHaveLength(1);
  f.select(newAnchor);
  expect(c.recapture()).toBe(true);
  await c.submit();
  expect(f.requests[1]!.clientMutationId).not.toBe(f.requests[0]!.clientMutationId);
  expect(f.requests[1]!.operation).toMatchObject({ body: "keep this draft", anchor: newAnchor, anchorCapture: f.capture() });
});

it.each([0, 1, 2])("recaptures a row after an older document read at comment revision %i", async readRevision => {
  let sequence = 400;
  const initial: View = { projectId: project, documentRevision: 1, commentRevision: 0, threads: [] };
  const newer: View = { ...initial, documentRevision: 2, commentRevision: 1 };
  let capture = { projectId: project, documentRevision: 1, liveSequence: 5,
    anchor: { kind: "block", blockId: id(5) } };
  let releaseRead!: (view: View) => void;
  let startRead!: () => void;
  const reading = new Promise<void>(resolve => { startRead = resolve; });
  const heldRead = new Promise<View>(resolve => { releaseRead = resolve; });
  let current = newer, reads = 0;
  const requests: Input[] = [];
  const c = createCommentComposer({
    client: {
      read: () => {
        if (++reads === 1) { startRead(); return heldRead; }
        return Promise.resolve(current);
      },
      submit: (projectId, input) => {
        requests.push(input);
        if (requests.length === 1) return Promise.reject(Object.assign(new Error("Selection changed"), {
          status: 409, body: { commentAnchor: "selection_changed" },
        }));
        current = { ...current, commentRevision: input.expectedCommentRevision + 1 };
        return Promise.resolve({ projectId, clientMutationId: input.clientMutationId, commentRevision: current.commentRevision });
      },
    },
    selection: () => capture, directory: () => [], makeId: () => id(sequence++),
  });
  const context = (view: View) => ({ projectId: project, canComment: true, canEdit: false, view, liveSequence: capture.liveSequence });
  c.setContext(context(initial));
  expect(c.begin({ kind: "create", body: "Keep this row draft" })).toBe(true);
  const submitting = c.submit();
  await reading;
  expect(c.snapshot().status).toBe("refreshing");
  capture = { ...capture, documentRevision: 2, liveSequence: 6 };
  c.setContext(context(newer));
  releaseRead({ ...initial, commentRevision: readRevision });
  await submitting;
  expect(c.snapshot()).toMatchObject({ view: newer, draft: { body: "Keep this row draft", selected: null },
    status: readRevision > newer.commentRevision ? "refresh-required" : "confirm" });
  if (readRevision > newer.commentRevision) {
    expect(c.recapture()).toBe(false);
    current = { ...newer, commentRevision: readRevision };
    await c.retry();
    expect(c.snapshot()).toMatchObject({ view: current, status: "confirm" });
  }
  expect(c.recapture()).toBe(true);
  expect(c.snapshot()).toMatchObject({ status: "confirm", draft: { body: "Keep this row draft", selected: capture } });
  expect(requests).toHaveLength(1);
  await c.submit();
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({ expectedCommentRevision: Math.max(1, readRevision),
    operation: { kind: "create", body: "Keep this row draft", anchor: capture.anchor, anchorCapture: capture } });
  expect(requests[1]!.clientMutationId).not.toBe(requests[0]!.clientMutationId);
  expect(c.snapshot()).toMatchObject({ draft: null, status: "idle", view: current });
});

it("keeps both view revisions monotone for contexts within a project", () => {
  const f = fixture(), c = f.composer;
  const newer = { ...f.view, documentRevision: 2, commentRevision: 2 };
  c.setContext({ ...f.context(), view: newer });
  for (const view of [{ ...newer, documentRevision: 1, commentRevision: 3 },
    { ...newer, documentRevision: 3, commentRevision: 1 }]) {
    c.setContext({ ...f.context(), view });
    expect(c.snapshot().view).toEqual(newer);
  }
  const current = { ...newer, documentRevision: 3, commentRevision: 3 };
  c.setContext({ ...f.context(), view: current });
  expect(c.snapshot().view).toEqual(current);
  const other = id(999);
  const otherView = { ...f.view, projectId: other };
  c.setContext({ ...f.context(), projectId: other, view: otherView });
  expect(c.snapshot().view).toEqual(otherView);
});

it("retains failed service drafts, refuses inactive mentions and stops on authorization loss", async () => {
  const f = fixture(), c = f.composer;
  c.begin({ kind: "create", body: "keep" });
  c.mention(editor);
  f.retire();
  await c.submit();
  expect(f.requests).toHaveLength(0);
  expect(c.mention(editor, false)).toBe(true);
  f.fail("503");
  await c.submit();
  expect(c.snapshot()).toMatchObject({ status: "retry", draft: { body: "keep" } });
  f.revoke();
  await c.retry();
  expect(c.snapshot()).toMatchObject({ status: "unauthorized", draft: { body: "keep" } });
  await c.retry();
  expect(f.requests).toHaveLength(2);
  expect(f.requests[1]).toEqual(f.requests[0]);
  expect(f.events).toHaveLength(0);
});

it("requires explicit editor reattachment confirmation and preserves its exact selection through retry", async () => {
  const f = fixture(), c = f.composer;
  const threadId = id(90);
  f.view.threads.push({ id: threadId, resolved: false, attachment: { status: "stale" } });
  c.setContext(f.context());
  expect(c.begin({ kind: "reattach", threadId })).toBe(false);
  f.setActor(editor, true);
  expect(c.begin({ kind: "reattach", threadId })).toBe(true);
  await c.submit();
  expect(f.requests).toHaveLength(0);
  expect(c.chooseReattachment()).toBe(true);
  f.select(newAnchor);
  f.fail("503");
  await c.submit();
  await c.retry();
  expect(f.requests[0]!.operation).toEqual({ kind: "reattach", threadId, anchor,
    anchorCapture: { ...f.capture(), anchor } });
  expect(f.requests[1]).toEqual(f.requests[0]);
  expect(c.begin({ kind: "resolve", threadId })).toBe(true);
  await c.submit();
  expect(c.begin({ kind: "reopen", threadId })).toBe(true);
  await c.submit();
  expect(f.events.map(e => e.input.operation.kind)).toEqual(["reattach", "resolve", "reopen"]);
});

it("ignores a late receipt after switching projects even if the request ignores abort", async () => {
  const f = fixture();
  let finish!: (value: unknown) => void;
  let sent!: Input;
  let signal: AbortSignal | undefined;
  const accepted: Draft[] = [];
  const c = createCommentComposer({ client: { read: () => Promise.resolve(f.view), submit: (_project, input, s) => {
    sent = input; signal = s; return new Promise(resolve => { finish = resolve; });
  } }, directory: () => [], selection: () => ({ projectId: project, documentRevision: 1, liveSequence: 5, anchor }),
    makeId: () => id(300), onAccepted: draft => accepted.push(draft) });
  c.setContext(f.context());
  c.begin({ kind: "create", body: "old" });
  const work = c.submit();
  const other = id(999);
  c.setContext({ ...f.context(), projectId: other, view: { ...f.view, projectId: other } });
  expect(signal?.aborted).toBe(true);
  finish({ projectId: project, clientMutationId: sent.clientMutationId, commentRevision: 1 });
  await work;
  expect(accepted).toEqual([]);
  expect(c.snapshot()).toMatchObject({ draft: null, view: { projectId: other } });
});
