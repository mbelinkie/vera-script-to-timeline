import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";

import type { PrincipalRef } from "@vera/contracts";
import { ProjectAuthError, type ProjectAuthorizationService, type SuiteIdentityPort } from "@vera/project-authorization";
import { WebSocket, WebSocketServer, type RawData } from "ws";

import {
  BROWSER_COLLABORATION_PATH, BROWSER_COLLABORATION_PROTOCOL, BROWSER_HEARTBEAT, BROWSER_TICKET_PREFIX,
  CLOSE_ACCOUNT_SESSION_ENDED, HEARTBEAT_INTERVAL_MS, MAX_BUFFERED_BYTES,
} from "./browser-socket.js";
import type { CollaborationClient } from "./client.js";
import { CollaborationSetupCancelled, type CollaborationHub } from "./hub.js";

const PATH = /^\/v1\/projects\/([a-fA-F0-9-]{36})\/collaboration$/u;
const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;

function bytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  return data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data);
}

function refuse(socket: Duplex, status: number, reason: string): void {
  if (socket.writable) {
    socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } else {
    socket.destroy();
  }
}

interface BrowserUpgradeGrant {
  principal: PrincipalRef;
  assertCurrent: () => Promise<void>;
  signedOut: AbortSignal;
  release: () => void;
}

export interface BrowserCollaborationUpgrade {
  origin: string;
  /** The one header, besides the cookie, that the trusted account port may read. */
  sessionHeader?: string;
  redeem(request: Request, projectId: string, ticket: string): Promise<BrowserUpgradeGrant>;
}

export interface CollaborationSocketDeps {
  identity: SuiteIdentityPort;
  authorization: ProjectAuthorizationService;
  hub: CollaborationHub;
  /** The exact Host header this listener answers to, e.g. `127.0.0.1:43112`. */
  expectedHost: string;
  browser?: BrowserCollaborationUpgrade;
  /** Extra headers for an accepted browser upgrade. */
  answer?: (request: IncomingMessage) => Record<string, string>;
  /** Track authentication, socket lifetime and departure even after disconnect. */
  trackUpgrade?: (work: Promise<void>) => void;
  isAccepting?: () => boolean;
  /** Durable shared admission wraps authentication, socket lifetime and departure. */
  withSocketAdmission?: (work: () => Promise<void>) => Promise<void>;
  /** Called after each message from a person is handed on, so it cannot hold an edit up. Must not throw or wait. */
  onMessage?: () => void;
}

function bridge(
  webSocket: WebSocket, hub: CollaborationHub, projectId: string, principal: PrincipalRef,
  browser?: BrowserUpgradeGrant, onMessage?: () => void,
): Promise<void> {
  let resolveClosed!: () => void;
  const transportClosed = new Promise<void>((resolve) => { resolveClosed = resolve; });
  webSocket.once("close", resolveClosed);
  const early: Uint8Array[] = [];
  let earlyBytes = 0;
  let deliver = (data: Uint8Array): void => {
    earlyBytes += data.byteLength;
    if (earlyBytes > MAX_MESSAGE_BYTES || early.length >= 64) {
      cleanup();
      webSocket.close(1009, "setup_limit");
      return;
    }
    early.push(data);
  };
  let closed = false;
  let disconnected: (() => void) | undefined;
  let heartbeatReply: (() => void) | undefined;
  let awaitingPong = false;
  let largestBufferedFrame = 0;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    early.length = 0;
    browser?.signedOut.removeEventListener("abort", signedOut);
    browser?.release();
    disconnected?.();
  };
  const terminate = () => { cleanup(); webSocket.terminate(); };
  const send = (data: Uint8Array) => {
    if (webSocket.readyState !== WebSocket.OPEN) return;
    // An initial snapshot can be large. Bound the backlog beyond one frame.
    if (!webSocket.bufferedAmount) largestBufferedFrame = 0;
    largestBufferedFrame = Math.max(largestBufferedFrame, data.byteLength);
    if (webSocket.bufferedAmount + data.byteLength > largestBufferedFrame + MAX_BUFFERED_BYTES) {
      terminate();
      return;
    }
    webSocket.send(data);
  };
  const heartbeat = setInterval(() => {
    if (webSocket.readyState !== WebSocket.OPEN || awaitingPong) { terminate(); return; }
    awaitingPong = true;
    webSocket.ping();
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();
  const signedOut = () => {
    cleanup();
    webSocket.close(CLOSE_ACCOUNT_SESSION_ENDED, "account_session_ended");
  };
  webSocket.on("pong", () => {
    awaitingPong = false;
    if (browser) heartbeatReply?.();
  });
  webSocket.on("message", (data, binary) => {
    if (!browser || binary) { deliver(bytes(data)); onMessage?.(); }
    else webSocket.close(1003, "binary_required");
  });
  webSocket.on("close", cleanup);
  webSocket.on("error", terminate);
  browser?.signedOut.addEventListener("abort", signedOut, { once: true });
  if (browser?.signedOut.aborted) { signedOut(); return transportClosed; }
  const joining = hub.connect(projectId, principal, {
    send,
    close: (code, reason) => { cleanup(); webSocket.close(code, reason); },
  }, browser?.assertCurrent, () => !closed && webSocket.readyState === WebSocket.OPEN);
  void joining.then((connection) => {
    if (closed || webSocket.readyState !== WebSocket.OPEN) { connection.disconnected(); return; }
    if (!connection.open) { cleanup(); webSocket.close(1001, "setup_ended"); return; }
    disconnected = () => { connection.disconnected(); };
    heartbeatReply = () => { connection.sendBytes(Uint8Array.of(BROWSER_HEARTBEAT)); };
    deliver = (data) => { connection.receive(data); };
    for (const data of early) connection.receive(data);
    early.length = 0;
  }).catch(() => { cleanup(); webSocket.close(1011, "unavailable"); });
  return (async () => {
    await transportClosed;
    // The setup promise can outlive the TCP connection. A returned connection
    // must finish its durable disconnect even if no greeting was delivered.
    const connection = await joining.catch((error: unknown) => {
      // Ordinary refusal and cancellation before service.open are terminal.
      // Unknown setup failures could have committed a write session; retain
      // the durable admission marker rather than treating close as proof.
      if (error instanceof CollaborationSetupCancelled ||
          (error instanceof ProjectAuthError && error.status !== 503)) return undefined;
      throw error;
    });
    if (connection) {
      connection.disconnected();
      await connection.departed();
    }
  })();
}

/** Keep the bearer upgrade separate from the cookie + one-use browser upgrade. */
export function createCollaborationUpgradeHandler(
  deps: CollaborationSocketDeps,
): (request: IncomingMessage, socket: Duplex, head: Buffer) => void {
  const rawSockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  const browserSockets = new WebSocketServer({
    noServer: true, maxPayload: MAX_MESSAGE_BYTES, handleProtocols: () => BROWSER_COLLABORATION_PROTOCOL,
  });
  browserSockets.on("headers", (headers, request) => {
    for (const [name, value] of Object.entries(deps.answer?.(request) ?? {})) headers.push(`${name}: ${value}`);
  });
  return (request, socket, head) => {
    socket.on("error", () => { socket.destroy(); });
    const upgrade = async () => {
      if (deps.isAccepting?.() === false || (deps.authorization.sharedCatalog && !deps.withSocketAdmission)) {
        socket.destroy(); return;
      }
      if (socket.destroyed) return;
      const target = request.url ?? "";
      const rawPath = PATH.exec(target);
      const browserPath = deps.browser && BROWSER_COLLABORATION_PATH.exec(target);
      if ((!browserPath && (!rawPath || deps.authorization.sharedCatalog)) || request.headers.host !== deps.expectedHost) {
        refuse(socket, 404, "Not Found"); return;
      }
      let grant: BrowserUpgradeGrant | undefined;
      let principal: PrincipalRef;
      try {
        if (browserPath && deps.browser) {
          const hostCount = request.rawHeaders.filter((header, i) =>
            i % 2 === 0 && header.toLowerCase() === "host").length;
          // Chromium sends Origin on WebSockets and omits Fetch Metadata.
          const site = request.headers["sec-fetch-site"];
          if (hostCount !== 1 || request.headers.origin !== deps.browser.origin ||
              (site !== undefined && site !== "same-origin") || request.headers.authorization !== undefined) {
            refuse(socket, 403, "Forbidden"); return;
          }
          const offered = request.headers["sec-websocket-protocol"]?.split(",").map((p) => p.trim()) ?? [];
          const proof = offered[1]?.slice(BROWSER_TICKET_PREFIX.length);
          if (offered.length !== 2 || offered[0] !== BROWSER_COLLABORATION_PROTOCOL ||
              !offered[1]?.startsWith(BROWSER_TICKET_PREFIX) || !proof || !/^[a-zA-Z0-9_-]{43}$/u.test(proof)) {
            refuse(socket, 403, "Forbidden"); return;
          }
          // The trusted account port receives the cookie and origin context only.
          // Do not forward the proof or a claimed identity to the provider.
          const session = deps.browser.sessionHeader && request.headers[deps.browser.sessionHeader];
          const accountRequest = new Request(deps.browser.origin + target, {
            headers: { cookie: request.headers.cookie ?? "", origin: deps.browser.origin,
              ...(typeof session === "string" && deps.browser.sessionHeader && { [deps.browser.sessionHeader]: session }),
              ...(site !== undefined && { "sec-fetch-site": site }) },
          });
          grant = await deps.browser.redeem(accountRequest, browserPath[1]!, proof);
          principal = grant.principal;
        } else {
          const headers = new Headers();
          for (const [key, value] of Object.entries(request.headers)) {
            if (typeof value === "string") headers.set(key, value);
          }
          principal = await deps.authorization.authenticateRequest(
            new Request(`http://${deps.expectedHost}${target}`, { headers }), deps.identity);
          await deps.hub.service.assertMayView(rawPath![1]!, principal);
        }
      } catch (error) {
        const status = error instanceof ProjectAuthError ? error.status : 503;
        const reason = status === 401 ? "Unauthorized" : status === 403 ? "Forbidden" :
          status === 409 ? "Conflict" : "Service Unavailable";
        refuse(socket, status, reason);
        return;
      }
      if (socket.destroyed || deps.isAccepting?.() === false) { grant?.release(); socket.destroy(); return; }
      if (grant) socket.once("close", grant.release);
      const sockets = grant ? browserSockets : rawSockets;
      let lifetime: Promise<void> | undefined;
      sockets.handleUpgrade(request, socket, head, (webSocket) => {
        lifetime = bridge(webSocket, deps.hub, (browserPath ?? rawPath)![1]!, principal, grant, deps.onMessage);
      });
      await lifetime;
    };
    const work = (deps.withSocketAdmission ? deps.withSocketAdmission(upgrade) : upgrade())
      .catch(() => { socket.destroy(); });
    deps.trackUpgrade?.(work);
  };
}

/** Attach to a plain Node HTTP server (used by the demo and tests). */
export function attachCollaborationSocket(server: Server, deps: CollaborationSocketDeps): void {
  server.on("upgrade", createCollaborationUpgradeHandler(deps));
}

/**
 * Connect a client over a real WebSocket (Node). Resolves once the socket is
 * open; the client goes `offline` by itself when the socket closes.
 */
export function connectCollaborationSocket(
  client: CollaborationClient, url: string, headers: Record<string, string>,
): Promise<{ close(): void; closed: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { headers, maxPayload: MAX_MESSAGE_BYTES });
    let opened = false;
    let settle: (code: number) => void = () => undefined;
    const closed = new Promise<number>((done) => { settle = done; });
    socket.on("open", () => {
      opened = true;
      client.attach({ send: (data) => { socket.send(data); }, close: () => { socket.close(); } });
      resolve({ close: () => { socket.close(); }, closed });
    });
    socket.on("message", (data) => { client.receive(bytes(data)); });
    socket.on("close", (code) => { client.detached(); settle(code); });
    socket.on("error", (error) => { if (!opened) reject(error); });
  });
}
