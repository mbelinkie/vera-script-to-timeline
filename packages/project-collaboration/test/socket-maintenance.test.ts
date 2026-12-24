import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import type { PrincipalRef } from "@vera/contracts";
import type { ProjectAuthorizationService } from "@vera/project-authorization";
import { expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import { BROWSER_COLLABORATION_PROTOCOL, BROWSER_TICKET_PREFIX } from "../src/browser-socket.js";
import { CollaborationHub } from "../src/hub.js";
import type { LiveSession, LiveStatus, ProjectCollaborationService } from "../src/service.js";
import { attachCollaborationSocket } from "../src/websocket.js";

const projectId = "12345678-1234-4234-8234-123456789abc";
const principal: PrincipalRef = { principalKind: "user", principalId: "12345678-1234-4234-8234-123456789abd" };
const status: LiveStatus = {
  projectId, liveSequence: 1, stateVector: "", documentRevision: 1, ideasRevision: 1,
  materialization: "current", buildable: true, diagnostics: [],
};
const session: LiveSession = { actorId: principal.principalId, canEdit: true, mayLock: false, writeSessionId: "synthetic", status };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

it("keeps shared socket admission through disconnected setup, write-session release and materialization", async () => {
  const opening = deferred<LiveSession>();
  const releasing = deferred<void>();
  const flushing = deferred<LiveStatus>();
  const opened = vi.fn(() => opening.promise);
  const released = vi.fn(() => releasing.promise);
  const flushed = vi.fn(() => flushing.promise);
  const hub = new CollaborationHub({
    sharedCatalog: true, open: opened, closeWriteSession: released, settleLive: flushed,
    beginDrain: () => undefined, close: () => Promise.resolve(),
  } as unknown as ProjectCollaborationService, { revalidateIntervalMs: 0 });
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const host = "127.0.0.1:" + (server.address() as AddressInfo).port;
  const origin = "http://" + host;
  let admitted = false;
  let departed = false;
  const redeem = vi.fn(() => {
    expect(admitted).toBe(true);
    return Promise.resolve({ principal, assertCurrent: () => Promise.resolve(),
      signedOut: new AbortController().signal, release: () => undefined });
  });
  let lifetime: Promise<void> | undefined;
  attachCollaborationSocket(server, {
    identity: { authenticate: () => Promise.reject(new Error("raw identity forbidden")) },
    authorization: { sharedCatalog: true } as ProjectAuthorizationService,
    hub, expectedHost: host, browser: { origin, redeem },
    withSocketAdmission: async (work) => {
      admitted = true;
      await work();
      departed = true;
    },
    trackUpgrade: work => { lifetime = work; },
  });
  const socket = new WebSocket("ws://" + host + "/authoring/projects/" + projectId + "/collaboration",
    [BROWSER_COLLABORATION_PROTOCOL, BROWSER_TICKET_PREFIX + "a".repeat(43)], { origin });
  try {
    await once(socket, "open");
    expect(opened).toHaveBeenCalledTimes(1);
    const closed = once(socket, "close");
    socket.close();
    await closed;
    expect(departed).toBe(false);
    expect(released).not.toHaveBeenCalled();
    opening.resolve(session);
    await vi.waitFor(() => expect(released).toHaveBeenCalledWith(projectId, "synthetic"));
    expect(departed).toBe(false);
    expect(flushed).not.toHaveBeenCalled();
    releasing.resolve();
    await vi.waitFor(() => expect(flushed).toHaveBeenCalledWith(projectId));
    expect(departed).toBe(false);
    flushing.resolve(status);
    await lifetime;
    expect(departed).toBe(true);
    expect(redeem).toHaveBeenCalledTimes(1);
  } finally {
    opening.resolve(session);
    releasing.resolve();
    flushing.resolve(status);
    socket.terminate();
    await lifetime;
    await hub.close(true);
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it("finishes a departure whose cleanup failed, and retries the save instead of stopping everyone", async () => {
  const retried = vi.fn();
  const closed = vi.fn(() => Promise.resolve());
  const hub = new CollaborationHub({
    sharedCatalog: true, open: () => Promise.resolve(session),
    closeWriteSession: () => Promise.reject(new Error("database was busy")),
    subscribe: () => () => undefined, settleLive: () => Promise.reject(new Error("database was busy")),
    retryLive: retried, beginDrain: () => undefined, close: closed,
  } as unknown as ProjectCollaborationService, { revalidateIntervalMs: 0 });
  const connection = await hub.connect(projectId, principal, { send: () => undefined, close: () => undefined });
  connection.close(1001, "gone");
  await connection.departed();
  expect(retried).toHaveBeenCalledWith(projectId);
  // The service's own strict close is what proves the durable edits.
  await hub.close(true);
  expect(closed).toHaveBeenCalledWith(true);
});
