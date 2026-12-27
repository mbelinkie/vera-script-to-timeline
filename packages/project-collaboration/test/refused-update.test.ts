import { toBase64 } from "lib0/buffer";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";

import { CollaborationClient, type RestoreDraftStore } from "../src/client.js";
import { decodeMessage, encodeMessage, type Message } from "../src/protocol.js";
import { readRoot, seedRoot, type JsonObject } from "../src/tree.js";

it("#2274 does not resend a refused Undo with the next edit", async () => {
  const save = vi.fn<RestoreDraftStore["save"]>();
  const client = new CollaborationClient({ undoCaptureMs: 0, restoreDraftStore: { load: () => [], save } });
  const server = new Y.Doc();
  const sent: Message[] = [];
  const close = vi.fn();
  const attach = () => client.attach({ send: bytes => {
    const message = decodeMessage(bytes);
    if (message) sent.push(message);
  }, close });
  const receive = (message: Message) => client.receive(encodeMessage(message));
  const status = (ackedSeq: number) => receive({ type: "status", body: { ackedSeq, actorId: "actor", canEdit: true,
    status: { projectId: "project", liveSequence: ackedSeq, documentRevision: ackedSeq, ideasRevision: 0,
      stateVector: toBase64(Y.encodeStateVector(server)), materialization: "current", buildable: true, diagnostics: [] } } });
  const head = () => receive({ type: "update", update: Y.encodeStateAsUpdate(server, Y.encodeStateVector(client.doc)) });
  const sendEdit = async () => {
    await Promise.resolve();
    const update = sent.filter(message => message.type === "clientUpdate").at(-1);
    if (!update || update.type !== "clientUpdate") throw new Error("Expected an edit");
    return update;
  };
  const title = (value: string) => client.change(root => { (root.document as JsonObject).title = value; });
  try {
    seedRoot(server, { document: { title: "before", activeDraft: { blocks: [] } } });
    attach(); head(); status(0);
    title("accepted");
    const first = await sendEdit();
    Y.applyUpdate(server, first.update);
    status(first.seq);
    expect(client.state).toBe("synced");

    client.undo();
    const undo = await sendEdit();
    expect(client.read().document).toMatchObject({ title: "before" });
    const waiter = client.whenSynced();
    const rejected = expect(waiter).rejects.toThrow("update_refused");
    receive({ type: "refused", body: { seq: undo.seq, code: "update_refused" } });
    await rejected;
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(save.mock.calls.some(([draft]) =>
      (draft.root.document as JsonObject).title === "before")).toBe(true);
    expect(client.isDocumentReady).toBe(false);

    // The host never accepted Undo. Reconnect without replaying its bytes.
    sent.length = 0;
    attach(); receive({ type: "stateVector", stateVector: Y.encodeStateVector(server) });
    head(); status(0);
    expect(sent.some(message => message.type === "clientUpdate")).toBe(false);
    expect(client.read().document).toMatchObject({ title: "accepted" });
    client.change(root => { (root.document as JsonObject).description = "typed next"; });
    const next = await sendEdit();
    Y.applyUpdate(server, next.update);
    status(next.seq);
    expect(readRoot(server).document).toMatchObject({ title: "accepted", description: "typed next" });
    expect(client.state).toBe("synced");
    expect(client.hasAcknowledgedDocument).toBe(true);
  } finally {
    client.destroy();
    server.destroy();
  }
});
