import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

import {
  BROWSER_COLLABORATION_PATH, BROWSER_COLLABORATION_PROTOCOL, BROWSER_TICKET_PREFIX,
  CLOSE_ACCOUNT_SESSION_ENDED, CLOSE_ACCESS_REMOVED, CLOSE_MEMBERSHIP_CHANGED,
  BROWSER_HEARTBEAT, HEARTBEAT_INTERVAL_MS, MAX_BUFFERED_BYTES,
  connectBrowserCollaboration,
} from "../src/browser-socket.js";
import { CollaborationClient } from "../src/client.js";
import { decodeMessage, encodeMessage } from "../src/protocol.js";

const access = {
  projectId: "12345678-1234-4234-8234-123456789abc",
  actorId: "actor-fixture",
  membershipVersion: 4,
  csrfToken: "csrf-fixture",
};
const path = `/authoring/projects/${access.projectId}/collaboration`;
const proof = "a".repeat(43);
const deadline = 30_000;

class FakeSocket extends EventTarget {
  static instances: FakeSocket[] = [];
  binaryType = "blob";
  protocol = "";
  bufferedAmount = 0;
  sent: Uint8Array[] = [];
  close = vi.fn(() => { /* The peer close event is delivered separately. */ });
  send = vi.fn((bytes: Uint8Array) => { this.sent.push(bytes); });

  constructor(readonly url: URL, readonly protocols: string[]) {
    super();
    FakeSocket.instances.push(this);
  }

  open(protocol = BROWSER_COLLABORATION_PROTOCOL) {
    this.protocol = protocol;
    this.dispatchEvent(new Event("open"));
  }

  message(data: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }

  frame(bytes: Uint8Array) {
    this.message(new Uint8Array(bytes).buffer);
  }

  peerClose(code: number, reason: string) {
    this.dispatchEvent(Object.assign(new Event("close"), { code, reason }));
  }
}

const clients: CollaborationClient[] = [];
const docs: Y.Doc[] = [];
const fetchTicket = vi.fn<typeof fetch>();

function client() {
  const result = new CollaborationClient();
  clients.push(result);
  return result;
}

function ticket(bindingId = "binding-one") {
  return new Response(JSON.stringify({ ticket: proof, bindingId }));
}

function serverDoc() {
  const doc = new Y.Doc();
  docs.push(doc);
  doc.getMap("fixture").set("text", "server head");
  return doc;
}

function head(socket: FakeSocket, doc = serverDoc()) {
  socket.frame(encodeMessage({ type: "update", update: Y.encodeStateAsUpdate(doc) }));
}

async function nextSocket() {
  // Fetch and Response.json resolve asynchronously. Fake timers also drive the
  // transport deadline; advancing zero here does not consume that budget.
  await vi.advanceTimersByTimeAsync(0);
  const socket = FakeSocket.instances.at(-1);
  if (!socket) throw new Error("Expected a fake socket");
  return socket;
}

async function open(item: CollaborationClient, signal?: AbortSignal) {
  const pending = connectBrowserCollaboration(item, access, signal);
  const socket = await nextSocket();
  socket.open();
  return { socket, connection: await pending };
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.instances = [];
  fetchTicket.mockReset();
  fetchTicket.mockImplementation(() => Promise.resolve(ticket()));
  vi.stubGlobal("fetch", fetchTicket);
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("location", { origin: "https://example.test" });
});

afterEach(() => {
  for (const socket of FakeSocket.instances) socket.peerClose(1000, "test cleanup");
  for (const item of clients.splice(0)) item.destroy();
  for (const doc of docs.splice(0)) doc.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("browser collaboration socket", () => {
  it("pins routing and transport constants without treating the path as authorization", async () => {
    expect(BROWSER_COLLABORATION_PATH.exec(path)?.[1]).toBe(access.projectId);
    for (const invalid of [
      path + "-ticket", path + "/", path + "?x=1", path.replace("authoring", "research"),
      path.replace(access.projectId, "short"), path.replace(access.projectId, access.projectId.toUpperCase()),
    ]) expect(BROWSER_COLLABORATION_PATH.test(invalid)).toBe(false);
    expect(BROWSER_COLLABORATION_PROTOCOL).toBe("vera-collaboration-v1");
    expect(BROWSER_TICKET_PREFIX).toBe("vera-ticket.");
    expect([CLOSE_ACCOUNT_SESSION_ENDED, CLOSE_ACCESS_REMOVED, CLOSE_MEMBERSHIP_CHANGED]).toEqual([4401, 4403, 4409]);
    expect(BROWSER_HEARTBEAT).toBe(7);
    expect(HEARTBEAT_INTERVAL_MS).toBe(10_000);
    expect(MAX_BUFFERED_BYTES).toBe(4_194_304);
    await expect(connectBrowserCollaboration(client(), { ...access, projectId: "bad" })).rejects.toThrow("invalid_project");
    expect(fetchTicket).not.toHaveBeenCalled();
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it("requests a same-origin ticket and sends/receives real protocol frames", async () => {
    const item = client();
    const attach = vi.spyOn(item, "attach");
    const receive = vi.spyOn(item, "receive");
    const detached = vi.spyOn(item, "detached");
    const { socket, connection } = await open(item);
    const signal = fetchTicket.mock.calls[0]?.[1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);
    expect(fetchTicket).toHaveBeenCalledExactlyOnceWith(path + "-ticket", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Vera-Authoring": "1", "X-Vera-CSRF": access.csrfToken },
      body: JSON.stringify({ actorId: access.actorId, membershipVersion: access.membershipVersion }),
      credentials: "same-origin", redirect: "error", signal,
    });
    expect(socket.url.href).toBe("wss://example.test" + path);
    expect(socket.protocols).toEqual(["vera-collaboration-v1", "vera-ticket." + proof]);
    expect(socket.binaryType).toBe("arraybuffer");
    expect(attach).toHaveBeenCalledTimes(1);
    const remote = serverDoc();
    const vector = encodeMessage({ type: "stateVector", stateVector: Y.encodeStateVector(remote) });
    socket.frame(vector);
    expect(receive).toHaveBeenCalledExactlyOnceWith(vector);
    expect(socket.sent.map(decodeMessage)).toContainEqual({
      type: "stateVector", stateVector: Y.encodeStateVector(item.doc), restoreRevision: 0,
    });
    const update = encodeMessage({ type: "update", update: Y.encodeStateAsUpdate(remote) });
    socket.frame(update);
    expect(receive).toHaveBeenLastCalledWith(update);
    expect(item.hasCompletedHandshake).toBe(true);
    expect(item.doc.getMap("fixture").get("text")).toBe("server head");
    socket.frame(Uint8Array.of(BROWSER_HEARTBEAT));
    socket.message("not binary");
    socket.message(update); // typed array, not browser ArrayBuffer
    expect(receive).toHaveBeenCalledTimes(2);
    connection.close();
    expect(socket.close).toHaveBeenCalledTimes(1);
    socket.peerClose(1000, "normal");
    expect(await connection.closed).toEqual({ code: 1000, reason: "normal" });
    socket.peerClose(4403, "late");
    socket.frame(update);
    expect(detached).toHaveBeenCalledTimes(1);
    expect(receive).toHaveBeenCalledTimes(2);
    expect(item.hasCompletedHandshake).toBe(false);
    expect(item.doc.getMap("fixture").get("text")).toBe("server head");
    await vi.advanceTimersByTimeAsync(deadline);
    expect(socket.close).toHaveBeenCalledTimes(1);
  });

  it("uses ws for http and rejects concurrent connection attempts before fetching", async () => {
    vi.stubGlobal("location", { origin: "http://localhost:1234" });
    const item = client();
    const pending = connectBrowserCollaboration(item, access);
    await expect(connectBrowserCollaboration(item, access)).rejects.toThrow("collaboration_already_connected");
    const socket = await nextSocket();
    expect(socket.url.href).toBe("ws://localhost:1234" + path);
    socket.open();
    const connection = await pending;
    await expect(connectBrowserCollaboration(item, access)).rejects.toThrow("collaboration_already_connected");
    expect(fetchTicket).toHaveBeenCalledTimes(1);
    socket.peerClose(1006, "lost");
    expect(await connection.closed).toEqual({ code: 1006, reason: "lost" });
    const retry = await open(item);
    expect(retry.socket).not.toBe(socket);
    expect(fetchTicket).toHaveBeenCalledTimes(2);
  });

  it.each(["wrong-protocol", ""])("rejects negotiated protocol %j without attaching", async (protocol) => {
    const item = client();
    const attach = vi.spyOn(item, "attach");
    const detached = vi.spyOn(item, "detached");
    const pending = connectBrowserCollaboration(item, access);
    const rejected = expect(pending).rejects.toThrow("collaboration_connection_failed");
    const socket = await nextSocket();
    socket.open(protocol);
    expect(socket.close).toHaveBeenCalledTimes(1);
    socket.peerClose(1002, "protocol");
    await rejected;
    expect(attach).not.toHaveBeenCalled();
    expect(detached).not.toHaveBeenCalled();
    await open(item);
  });

  it("rejects a close before open and never forwards early data", async () => {
    const item = client();
    const attach = vi.spyOn(item, "attach");
    const receive = vi.spyOn(item, "receive");
    const pending = connectBrowserCollaboration(item, access);
    const rejected = expect(pending).rejects.toThrow("collaboration_connection_failed");
    const socket = await nextSocket();
    head(socket);
    socket.peerClose(1006, "not open");
    await rejected;
    socket.open();
    expect(attach).not.toHaveBeenCalled();
    expect(receive).not.toHaveBeenCalled();
    await open(item);
  });

  it("times out before open at the exact deadline", async () => {
    const item = client();
    const pending = connectBrowserCollaboration(item, access);
    const rejected = expect(pending).rejects.toThrow("collaboration_connection_failed");
    const socket = await nextSocket();
    await vi.advanceTimersByTimeAsync(deadline - 1);
    expect(socket.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(socket.close).toHaveBeenCalledTimes(1);
    await open(item);
  });

  it("server heartbeats and non-head frames do not extend the initial deadline", async () => {
    const item = client();
    const receive = vi.spyOn(item, "receive");
    const detached = vi.spyOn(item, "detached");
    const { socket, connection } = await open(item);
    const roster = encodeMessage({ type: "roster", body: [] });
    for (let i = 0; i < 2; i += 1) {
      await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
      socket.frame(Uint8Array.of(BROWSER_HEARTBEAT));
      socket.frame(roster);
    }
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS - 1);
    expect(socket.close).not.toHaveBeenCalled();
    expect(receive.mock.calls).toEqual([[roster], [roster]]);
    expect(item.hasCompletedHandshake).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await connection.closed).toEqual({ code: 1006, reason: "connection_timeout" });
    expect(socket.close).toHaveBeenCalledTimes(1);
    socket.peerClose(1006, "late");
    expect(detached).toHaveBeenCalledTimes(1);
    await open(item);
  });

  it("server heartbeat cadence and later binary messages renew only the established deadline", async () => {
    const item = client();
    const receive = vi.spyOn(item, "receive");
    const { socket, connection } = await open(item);
    head(socket);
    expect(item.hasCompletedHandshake).toBe(true);
    const sends = socket.sent.length;
    for (let i = 0; i < 5; i += 1) {
      await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
      socket.frame(Uint8Array.of(BROWSER_HEARTBEAT));
      expect(socket.close).not.toHaveBeenCalled();
    }
    expect(receive).toHaveBeenCalledTimes(1);
    // The adapter consumes the heartbeat rather than echoing it; Yjs may send
    // independent presence traffic, so inspect the actual wire frames.
    expect(socket.sent.slice(sends).every((bytes) => decodeMessage(bytes)?.type === "awareness")).toBe(true);
    await vi.advanceTimersByTimeAsync(deadline - 1);
    const roster = encodeMessage({ type: "roster", body: [{ actorId: access.actorId, canEdit: true, awarenessClientIds: [] }] });
    socket.frame(roster);
    expect(item.roster).toEqual([{ actorId: access.actorId, canEdit: true, awarenessClientIds: [] }]);
    await vi.advanceTimersByTimeAsync(deadline - 1);
    socket.message("ignored");
    expect(socket.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await connection.closed).toEqual({ code: 1006, reason: "connection_timeout" });
    expect(socket.close).toHaveBeenCalledTimes(1);
  });

  it("copies outbound bytes and closes only above the exact buffered-byte cap", async () => {
    const item = client();
    const attach = vi.spyOn(item, "attach");
    const { socket, connection } = await open(item);
    const transport = attach.mock.calls[0]![0];
    const frame = encodeMessage({ type: "stateVector", stateVector: Y.encodeStateVector(item.doc) });
    const expected = new Uint8Array(frame);
    socket.bufferedAmount = MAX_BUFFERED_BYTES - frame.byteLength;
    const sentBefore = socket.sent.length;
    transport.send(frame);
    expect(socket.sent).toHaveLength(sentBefore + 1);
    expect(socket.sent.at(-1)).toEqual(expected);
    expect(socket.sent.at(-1)).not.toBe(frame);
    frame.fill(255);
    expect(socket.sent.at(-1)).toEqual(expected);
    expect(socket.close).not.toHaveBeenCalled();
    socket.bufferedAmount += 1;
    transport.send(expected);
    expect(socket.sent).toHaveLength(sentBefore + 1);
    expect(socket.close).toHaveBeenCalledTimes(1);
    socket.peerClose(1006, "backpressure");
    expect(await connection.closed).toEqual({ code: 1006, reason: "backpressure" });
  });

  it.each([
    [CLOSE_ACCOUNT_SESSION_ENDED, "account ended"],
    [CLOSE_ACCESS_REMOVED, "access removed"],
    [CLOSE_MEMBERSHIP_CHANGED, "membership changed"],
  ] as const)("reports access-ending close %i and never reuses the client", async (code, reason) => {
    const item = client();
    const { socket, connection } = await open(item);
    head(socket);
    item.canEdit = true;
    socket.peerClose(code, reason);
    expect(await connection.closed).toEqual({ code, reason });
    expect(item.canEdit).toBe(false);
    expect(item.hasCompletedHandshake).toBe(false);
    await expect(connectBrowserCollaboration(item, access)).rejects.toThrow("collaboration_access_changed");
    expect(fetchTicket).toHaveBeenCalledTimes(1);
    await open(client());
  });

  it.each([401, 403, 409])("ends the binding on ticket HTTP %i", async (status) => {
    const item = client();
    item.canEdit = true;
    fetchTicket.mockResolvedValueOnce(new Response(JSON.stringify({ error: "denied" }), { status }));
    await expect(connectBrowserCollaboration(item, access)).rejects.toMatchObject({ message: "denied", status });
    expect(item.canEdit).toBe(false);
    expect(FakeSocket.instances).toHaveLength(0);
    await expect(connectBrowserCollaboration(item, access)).rejects.toThrow("collaboration_access_changed");
    expect(fetchTicket).toHaveBeenCalledTimes(1);
  });

  it("allows transient ticket errors and same-binding reconnect, but never a changed binding", async () => {
    const item = client();
    fetchTicket.mockRejectedValueOnce(new TypeError("offline"));
    await expect(connectBrowserCollaboration(item, access)).rejects.toThrow("offline");
    fetchTicket.mockResolvedValueOnce(new Response(JSON.stringify({ error: "unavailable" }), { status: 500 }));
    await expect(connectBrowserCollaboration(item, access)).rejects.toMatchObject({ message: "unavailable", status: 500 });
    const first = await open(item);
    item.canEdit = true;
    first.socket.peerClose(1006, "offline");
    expect(await first.connection.closed).toEqual({ code: 1006, reason: "offline" });
    expect(item.canEdit).toBe(true);
    const second = await open(item);
    second.socket.peerClose(1000, "normal");
    await second.connection.closed;
    fetchTicket.mockResolvedValueOnce(ticket("binding-two"));
    await expect(connectBrowserCollaboration(item, access)).rejects.toThrow("collaboration_access_changed");
    expect(item.canEdit).toBe(false);
    expect(FakeSocket.instances).toHaveLength(2);
    await expect(connectBrowserCollaboration(item, access)).rejects.toThrow("collaboration_access_changed");
    expect(fetchTicket).toHaveBeenCalledTimes(5);
  });

  it.each([true, false])("propagates abort to the ticket request (already aborted: %s)", async (alreadyAborted) => {
    const item = client();
    const controller = new AbortController();
    fetchTicket.mockImplementationOnce(async (_url, init) => {
      const signal = init?.signal;
      if (!signal) throw new Error("Missing ticket signal");
      return new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new DOMException("Aborted", "AbortError"));
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      });
    });
    if (alreadyAborted) controller.abort();
    const pending = connectBrowserCollaboration(item, access, controller.signal);
    if (!alreadyAborted) controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchTicket.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(FakeSocket.instances).toHaveLength(0);
    await open(item);
  });

  it("aborts a pending socket, ignores late open and permits retry", async () => {
    const item = client();
    const attach = vi.spyOn(item, "attach");
    const controller = new AbortController();
    const pending = connectBrowserCollaboration(item, access, controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    const socket = await nextSocket();
    controller.abort();
    await rejected;
    expect(socket.close).toHaveBeenCalledTimes(1);
    socket.open();
    socket.peerClose(1000, "late");
    expect(attach).not.toHaveBeenCalled();
    await open(item);
  });

  it("aborts an open socket exactly once, removes the listener and ignores late frames", async () => {
    const item = client();
    const detached = vi.spyOn(item, "detached");
    const receive = vi.spyOn(item, "receive");
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const { socket, connection } = await open(item, controller.signal);
    head(socket);
    controller.abort();
    expect(await connection.closed).toEqual({ code: 1000, reason: "aborted" });
    expect(socket.close).toHaveBeenCalledTimes(1);
    expect(detached).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    socket.peerClose(1000, "late");
    head(socket);
    await vi.advanceTimersByTimeAsync(deadline);
    expect(receive).toHaveBeenCalledTimes(1);
    expect(detached).toHaveBeenCalledTimes(1);
    expect(socket.close).toHaveBeenCalledTimes(1);
    await open(item);
  });
});
