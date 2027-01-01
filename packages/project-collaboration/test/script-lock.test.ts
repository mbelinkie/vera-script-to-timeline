import { randomUUID } from "node:crypto";
import { ProjectAuthError } from "@vera/project-authorization";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { CollaborationClient, type RetainedRestoreDraft } from "../src/client.js";
import { LOCK_WAIT_MS } from "../src/hub.js";
import { decodeMessage, encodeMessage } from "../src/protocol.js";
import { database, editRow, harness, link, rowText, server, settle } from "./helpers.js";

const clients: CollaborationClient[] = [];
function client(options: ConstructorParameters<typeof CollaborationClient>[0] = {}): CollaborationClient {
  const created = new CollaborationClient({ undoCaptureMs: 0, ...options });
  clients.push(created);
  return created;
}
afterEach(() => { for (const item of clients.splice(0)) item.destroy(); });

const savedText = async (h: Awaited<ReturnType<typeof harness>>, row = h.rowIds[0]!) => {
  const { document } = await h.documents.getDocument(h.projectId, h.owner);
  const block = document.activeDraft.blocks.find(({ id }) => id === row);
  return block?.type === "narration" ? block.text : undefined;
};
const draftText = (draft: RetainedRestoreDraft | undefined, row: string) =>
  (draft?.root as unknown as { document: ScriptDocumentV2 } | undefined)?.document.activeDraft.blocks
    .find((block) => block.id === row && block.type === "narration");
const refusal = { name: "ProjectAuthError", code: "script_locked", status: 403 };

describe("a script locked for Editors (#2046)", () => {
  beforeAll(async () => { await database(); }, 30_000);

  it("only a Producer can lock or unlock it", async () => {
    const h = await harness();
    for (const person of [h.editor, h.viewer]) {
      for (const locked of [true, false]) {
        await expect(h.hub.setScriptLock(h.projectId, person, locked)).rejects.toMatchObject({ code: "action_not_allowed" });
      }
    }
    const lock = await h.hub.setScriptLock(h.projectId, h.owner, true);
    expect(lock).toMatchObject({ lockedBy: h.owner.principalId });
    // Locking again changes nothing, so it still says who locked it first.
    expect(await h.hub.setScriptLock(h.projectId, h.owner, true)).toEqual(lock);
    await expect(h.hub.setScriptLock(h.projectId, h.editor, false)).rejects.toMatchObject({ code: "action_not_allowed" });
    expect(await h.hub.setScriptLock(h.projectId, h.owner, false)).toBeUndefined();
  });

  it("everyone with the script open sees it go on and off, and only a Producer can still edit", async () => {
    const h = await harness();
    const owner = client(), editor = client(), viewer = client();
    const links = [await link(h.hub, h.projectId, h.owner, owner), await link(h.hub, h.projectId, h.editor, editor),
      await link(h.hub, h.projectId, h.viewer, viewer)];
    await settle(...links);
    expect([owner, editor, viewer].map(({ lockedOut }) => lockedOut)).toEqual([false, false, false]);

    await h.hub.setScriptLock(h.projectId, h.owner, true);
    await settle(...links);
    for (const item of [owner, editor, viewer]) expect(item.status?.scriptLock).toMatchObject({ lockedBy: h.owner.principalId });
    expect([owner, editor, viewer].map(({ lockedOut }) => lockedOut)).toEqual([false, true, true]);
    expect([owner, editor].map(({ canEdit }) => canEdit)).toEqual([true, false]);

    editRow(owner, h.rowIds[0]!, (text) => text + " by the Producer");
    await settle(...links);
    expect(rowText(editor, h.rowIds[0]!)).toBe("hello world by the Producer");

    // Past the page: an edit sent straight to the server.
    editRow(editor, h.rowIds[0]!, (text) => text + " REFUSED");
    await settle(...links);
    expect(rowText(owner, h.rowIds[0]!)).toBe("hello world by the Producer");
    await h.collaboration.flush(h.projectId);
    expect(await savedText(h)).toBe("hello world by the Producer");

    await h.hub.setScriptLock(h.projectId, h.owner, false);
    await settle(...links);
    expect(owner.status?.scriptLock).toBeUndefined();
    const again = client(), reopened = await link(h.hub, h.projectId, h.editor, again);
    await settle(...links, reopened);
    expect([again.lockedOut, again.canEdit]).toEqual([false, true]);
    editRow(again, h.rowIds[0]!, (text) => text + " and the Editor");
    await settle(...links, reopened);
    expect(rowText(owner, h.rowIds[0]!)).toBe("hello world by the Producer and the Editor");
  });

  it("an Editor who stays connected can edit again as soon as it is unlocked", async () => {
    const h = await harness();
    const editor = client(), joined = await link(h.hub, h.projectId, h.editor, editor);
    await settle(joined);
    await h.hub.setScriptLock(h.projectId, h.owner, true);
    // The regular recheck of everyone's permission must not mistake a lock for a lost role.
    await h.hub.revalidate(h.projectId);
    await settle(joined);
    expect(h.hub.presence(h.projectId)).toMatchObject([{ canEdit: true }]);
    await h.hub.setScriptLock(h.projectId, h.owner, false);
    await settle(joined);
    expect([editor.lockedOut, editor.canEdit]).toEqual([false, true]);
    editRow(editor, h.rowIds[0]!, (text) => text + "!");
    await settle(joined);
    expect([editor.state, editor.failure]).toEqual(["synced", undefined]);
    await h.collaboration.flush(h.projectId);
    expect(await savedText(h)).toBe("hello world!");
  });

  it("saves what is still being typed before the lock takes hold", async () => {
    // Saves wait far longer than this test: only the lock itself can write this revision.
    const h = await harness(["hello world"], { materializeDelayMs: 60_000 });
    let finish!: () => void;
    const editor: CollaborationClient = client({ beforeLock: () => new Promise<void>((resolve) => { finish = () => {
      editRow(editor, h.rowIds[0]!, (text) => text + " last words");
      resolve();
    }; }) });
    const joined = await link(h.hub, h.projectId, h.editor, editor);
    await settle(joined);
    editRow(editor, h.rowIds[0]!, (text) => text + ", then");
    const locking = h.hub.setScriptLock(h.projectId, h.owner, true);
    await vi.waitFor(() => { expect(finish).toBeTypeOf("function"); });
    finish();
    await locking;
    // Saved by the time the Producer's request is answered, not some time afterwards.
    expect(await savedText(h)).toBe("hello world, then last words");
    await settle(joined);
    expect([editor.lockedOut, editor.hasUnsyncedChanges, editor.retainedRestoreDrafts.length]).toEqual([true, false, 0]);
    await h.collaboration.close();
  });

  it("never waits long for a page that does not answer, and that page keeps its late words", async () => {
    const h = await harness();
    const drafts: RetainedRestoreDraft[] = [];
    let release!: () => void;
    const editor = client({ beforeLock: () => new Promise<void>((resolve) => { release = resolve; }),
      restoreDraftStore: { load: () => [], save: (draft) => { drafts.push(draft); } } });
    const joined = await link(h.hub, h.projectId, h.editor, editor);
    await settle(joined);
    const started = Date.now();
    await h.hub.setScriptLock(h.projectId, h.owner, true);
    expect(Date.now() - started).toBeLessThan(LOCK_WAIT_MS + 1_500);
    editRow(editor, h.rowIds[0]!, (text) => text + " too late");
    release();
    await vi.waitFor(() => { expect(drafts).toHaveLength(1); });
    expect(drafts[0]!.reason).toBe("script_locked");
    expect(draftText(drafts[0], h.rowIds[0]!)).toMatchObject({ text: "hello world too late" });
    expect(await savedText(h)).toBe("hello world");
  });

  it("an Editor who was offline when it was locked keeps the words, is never told they were saved, and an unlock does not send them", async () => {
    const h = await harness();
    const drafts: RetainedRestoreDraft[] = [];
    const editor = client({ restoreDraftStore: { load: () => [], save: (draft) => { drafts.push(draft); } } });
    const first = await link(h.hub, h.projectId, h.editor, editor);
    await settle(first);
    first.drop();
    editRow(editor, h.rowIds[0]!, (text) => text + " typed offline");
    await h.hub.setScriptLock(h.projectId, h.owner, true);

    const states: string[] = [];
    editor.onChange(() => { if (!drafts.length) states.push(editor.state); });
    await link(h.hub, h.projectId, h.editor, editor);
    await vi.waitFor(() => { expect(drafts).toHaveLength(1); });
    expect(states).not.toContain("synced");
    expect(drafts[0]!.reason).toBe("script_locked");
    expect(draftText(drafts[0], h.rowIds[0]!)).toMatchObject({ text: "hello world typed offline" });
    // The Restore message must not appear for a lock.
    expect(editor.hasKeptOfflineRestoreDraft).toBe(false);

    await h.hub.setScriptLock(h.projectId, h.owner, false);
    await vi.waitFor(() => { expect(editor.state).toBe("offline"); });
    const back = await link(h.hub, h.projectId, h.editor, editor);
    await settle(back);
    expect([rowText(editor, h.rowIds[0]!), editor.state]).toEqual(["hello world", "synced"]);
    expect(await savedText(h)).toBe("hello world");
  });

  it("an Editor who was offline only while it was locked loses nothing", async () => {
    const h = await harness();
    const editor = client(), first = await link(h.hub, h.projectId, h.editor, editor);
    await settle(first);
    first.drop();
    editRow(editor, h.rowIds[0]!, (text) => text + " typed offline");
    await h.hub.setScriptLock(h.projectId, h.owner, true);
    await h.hub.setScriptLock(h.projectId, h.owner, false);
    const back = await link(h.hub, h.projectId, h.editor, editor);
    await settle(back);
    await h.collaboration.flush(h.projectId);
    expect(await savedText(h)).toBe("hello world typed offline");
  });

  it("stores everything it had already received first, however slow the database is", async () => {
    const h = await harness(["go:"]);
    const editor = client(), joined = await link(h.hub, h.projectId, h.editor, editor);
    await settle(joined);
    const apply = h.collaboration.applyUpdate.bind(h.collaboration);
    const slow = vi.spyOn(h.collaboration, "applyUpdate").mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 120));
      return await apply(...args);
    });
    try {
      // Thirty separate keys: well over the two seconds a silent page is given.
      for (let key = 0; key < 30; key += 1) { editRow(editor, h.rowIds[0]!, (text) => text + "x"); await Promise.resolve(); }
      await h.hub.setScriptLock(h.projectId, h.owner, true);
      expect(await savedText(h)).toBe("go:" + "x".repeat(30));
      await settle(joined);
      expect(editor.retainedRestoreDrafts).toHaveLength(0);
    } finally { slow.mockRestore(); }
  }, 20_000);

  it("keeps trying while a stream of saves gets in its way", async () => {
    const h = await harness();
    const change = h.auth.changeScriptLock.bind(h.auth);
    let conflicts = 0;
    const busy = vi.spyOn(h.auth, "changeScriptLock").mockImplementation(async (...args) => {
      if (++conflicts <= 8) throw Object.assign(new Error("could not serialize access"), { code: "40001" });
      await change(...args);
    });
    try {
      expect(await h.hub.setScriptLock(h.projectId, h.owner, true)).toMatchObject({ lockedBy: h.owner.principalId });
      expect(conflicts).toBe(9);
    } finally { busy.mockRestore(); }
  });

  it("lets go of the Editors' pages when locking fails", async () => {
    const h = await harness();
    const editor = client(), joined = await link(h.hub, h.projectId, h.editor, editor);
    await settle(joined);
    const failure = vi.spyOn(h.auth, "changeScriptLock").mockRejectedValue(new Error("database gone"));
    await expect(h.hub.setScriptLock(h.projectId, h.owner, true)).rejects.toThrow("database gone");
    failure.mockRestore();
    await settle(joined);
    expect([editor.lockedOut, editor.status?.scriptLock]).toEqual([false, undefined]);
    editRow(editor, h.rowIds[0]!, (text) => text + "!");
    await settle(joined);
    expect(editor.state).toBe("synced");
  });

  it("stays locked after a restart and when a Producer is no longer a member", async () => {
    const h = await harness();
    const second = await h.auth.resolveActor({ issuer: "https://trusted.suite.test", subject: "second producer" });
    await h.auth.changeMembership(h.projectId, h.owner, second.principalId, "producer");
    await h.hub.setScriptLock(h.projectId, second, true);
    await h.auth.changeMembership(h.projectId, h.owner, second.principalId, null);
    const restarted = server(h.db);
    const editor = client(), joined = await link(restarted.hub, h.projectId, h.editor, editor);
    await settle(joined);
    expect(editor.lockedOut).toBe(true);
    const session = await h.auth.openWriteSession(h.projectId, h.editor);
    await expect(restarted.auth.authorizeRequest(h.projectId, h.editor, "edit_document", session)).rejects.toMatchObject(refusal);
    await restarted.hub.setScriptLock(h.projectId, h.owner, false);
    await expect(restarted.auth.authorizeRequest(h.projectId, h.editor, "edit_document", session)).resolves.toMatchObject({ role: "editor" });
  });

  it("a promoted Editor can edit a locked script, and a demoted Producer cannot", async () => {
    const h = await harness();
    await h.hub.setScriptLock(h.projectId, h.owner, true);
    const session = await h.auth.openWriteSession(h.projectId, h.editor);
    await expect(h.documents.putDocument(h.projectId, h.editor, { expectedRevision: 0, clientMutationId: randomUUID(),
      document: { ...h.document, title: "No" }, writeSessionId: session })).rejects.toBeInstanceOf(ProjectAuthError);
    await h.auth.changeMembership(h.projectId, h.owner, h.editor.principalId, "producer");
    await expect(h.auth.authorizeRequest(h.projectId, h.editor, "edit_document")).resolves.toMatchObject({ role: "producer" });
    await h.auth.changeMembership(h.projectId, h.owner, h.editor.principalId, "editor");
    await expect(h.auth.authorizeRequest(h.projectId, h.editor, "edit_document")).rejects.toMatchObject(refusal);
  });

  it("carries the new messages unchanged and never reuses the heartbeat's number", () => {
    for (const message of [{ type: "lockPending", body: { pending: true } }, { type: "lockReady" }] as const) {
      const bytes = encodeMessage(message);
      expect(bytes[0]).not.toBe(7);
      expect(decodeMessage(bytes)).toEqual(message);
    }
  });
});
