import { introOutroRoute } from "./intro-outro-authoring.js";
import { MAX_PRESENTER_IMAGE_BYTES, presenterImageRoute } from "./presenter-image-authoring.js";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { AdmissionLease } from "./shared-admission-fence.js";
import { HttpMaintenanceDrain } from "./http-maintenance-drain.js";
export { HttpMaintenanceDrain } from "./http-maintenance-drain.js";

import { ProjectAuthError } from "@vera/project-authorization";
import { agentResponseDelivery, AgentAuthenticationError, BuildServiceError } from "@vera/project-builds";
import { MAX_PRESENTER_ANALYSIS_BODY_BYTES, MAX_PROJECT_API_BODY_BYTES, MAX_SCRIPT_SAVE_BODY_BYTES } from "@vera/project-documents";

const SAFE_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
};
const HOP_HEADERS = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade",
]);

export class QaHttpRefusal extends Error {
  override readonly name = "QaHttpRefusal";
  constructor() { super("unsafe development-QA HTTP listener"); }
}

function fail(res: ServerResponse, status: number, code: string): void {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { ...SAFE_HEADERS, Connection: "close" });
  res.end(JSON.stringify({ error: code }));
}

function validRequestTarget(target: string | undefined): target is string {
  if (!target || target.length > 2048 || !target.startsWith("/") || target.startsWith("//") ||
      Array.from(target).some((c) => c.charCodeAt(0) < 33) || /[\\#]/u.test(target) ||
      /%(?:2f|5c|2e|00)/iu.test(target) ||
      /\/{2,}/u.test(target) || /(?:^|\/)\.{1,2}(?:\/|\?|$)/u.test(target)) return false;
  try { decodeURIComponent(target); } catch { return false; }
  return true;
}

/** The project a presenter analysis is being published to, for that exact target only. */
export function presenterAnalysisProject(method: string | undefined, target: string): string | undefined {
  return method === "POST" ?
    /^\/v1\/projects\/([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})\/presenter-recordings\/analyses$/u.exec(target)?.[1] :
    undefined;
}

/** Only exact authoring document and upload targets can exceed the default. */
function requestBodyLimit(method: string | undefined, target: string): number {
  // Clip placement sends the same full script document as other editor commands.
  if ((method === "POST" && (target === "/authoring/command" || target === "/authoring/research-insert")) ||
      (method === "PUT" && /^\/authoring\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/document$/u.test(target))) {
    return MAX_SCRIPT_SAVE_BODY_BYTES;
  }
  if (method === "POST" && target.startsWith("/authoring/") &&
      (presenterImageRoute(target.slice("/authoring".length), method) ??
        introOutroRoute(target.slice("/authoring".length), method))) return MAX_PRESENTER_IMAGE_BYTES;
  if (presenterAnalysisProject(method, target)) return MAX_PRESENTER_ANALYSIS_BODY_BYTES;
  return MAX_PROJECT_API_BODY_BYTES;
}

/** Consume stream in bounded memory; never rely only on Content-Length. */
function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let bytes = 0;
    const cleanup = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("aborted", onAbort);
    };
    const onData = (chunk: Buffer | string) => {
      const part = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      bytes += part.byteLength;
      if (bytes > maxBytes) {
        req.pause();
        cleanup();
        resolve(null);
      } else {
        parts.push(part);
      }
    };
    const onEnd = () => { cleanup(); resolve(Buffer.concat(parts, bytes)); };
    const onError = () => { cleanup(); reject(new Error("request_read_failed")); };
    const onAbort = () => { cleanup(); reject(new Error("request_aborted")); };
    req.on("data", onData);
    req.once("end", onEnd);
    req.once("error", onError);
    req.once("aborted", onAbort);
  });
}

async function writeWebResponse(out: ServerResponse, response: Response, signal: AbortSignal): Promise<void> {
  const headers = new Headers(SAFE_HEADERS);
  response.headers.forEach((value, key) => {
    if (!HOP_HEADERS.has(key.toLowerCase())) headers.set(key, value);
  });
  const delivery = agentResponseDelivery(response);
  if (delivery) {
    // Fully prepare the trusted JSON response before taking catalog locks.
    // end() enqueues synchronously; do not await network drain while locked.
    const bytes = Buffer.from(await response.arrayBuffer());
    try {
      await delivery(() => {
        if (signal.aborted || out.destroyed) return;
        out.writeHead(response.status, Object.fromEntries(headers));
        out.end(bytes);
      });
    } catch (error) {
      if (out.headersSent) { out.destroy(); return; }
      if (error instanceof AgentAuthenticationError || error instanceof BuildServiceError || error instanceof ProjectAuthError) {
        fail(out, error.status, error.code);
        return;
      }
      throw error;
    }
    return;
  }
  out.writeHead(response.status, Object.fromEntries(headers));
  const reader = response.body?.getReader();
  if (!reader) { out.end(); return; }
  try {
    while (!out.destroyed) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (!out.write(Buffer.from(chunk.value))) await once(out, "drain", { signal });
    }
  } finally {
    if (out.destroyed) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  if (!out.destroyed) out.end();
}

/** Who may use this listener at all, from the request line and headers alone. An
 * admitted request's answer carries the returned headers, whatever the answer is. */
export type ConnectionGuard = (incoming: IncomingMessage, kind: "http" | "upgrade") => Record<string, string> | undefined;

/** No proxy/forwarded URL interpretation, cookies, CORS or client identity headers. */
export function createQaHttpListener(
  expectedPort: number,
  handler: (request: Request) => Promise<Response>,
  canReadLargeBody?: (request: Request) => boolean | Promise<boolean>,
  drain?: HttpMaintenanceDrain,
  /** Refuses before a lease or a body; absent, the handler alone decides. */
  admits?: ConnectionGuard,
): (incoming: IncomingMessage, outgoing: ServerResponse) => void {
  // An enrolled browser can still be a viewer without a write lease. Bound
  // simultaneous enlarged buffers across sessions, through handler completion.
  const maxLargeBodies = 2;
  let largeBodies = 0;
  return (incoming, outgoing) => {
    if (admits) {
      const answer = admits(incoming, "http");
      if (!answer) { fail(outgoing, 403, "front_door_required"); return; }
      for (const [name, value] of Object.entries(answer)) outgoing.setHeader(name, value);
    }
    if (drain && !drain.isAccepting) { fail(outgoing, 503, "service_unavailable"); return; }
    const work = (async () => {
      const controller = new AbortController();
      const abort = () => controller.abort();
      const onResponseClose = () => {
        if (!outgoing.writableEnded) abort();
      };
      incoming.once("aborted", abort);
      outgoing.once("close", onResponseClose);
      let lease: AdmissionLease | undefined;
      let largeBodyReserved = false;
      let largeBodyBusy = false;
      try {
        if (incoming.aborted || outgoing.destroyed) return;
        // Admission precedes even body/session authorization and spans the
        // response delivery callback, including after a client disconnects.
        if (drain) lease = await drain.acquire(incoming);
        if (controller.signal.aborted || incoming.aborted || outgoing.destroyed) return;
        const hostHeaders = incoming.rawHeaders.filter((h, i) =>
          i % 2 === 0 && h.toLowerCase() === "host");
        const authHeaders = incoming.rawHeaders.filter((h, i) =>
          i % 2 === 0 && h.toLowerCase() === "authorization");
        if (hostHeaders.length !== 1 || incoming.headers.host !== `127.0.0.1:${expectedPort}` ||
            authHeaders.length > 1 || !validRequestTarget(incoming.url)) {
          fail(outgoing, 400, "invalid_request");
          return;
        }
        const length = incoming.headers["content-length"];
        if (length !== undefined && (typeof length !== "string" ||
            !/^\d+$/u.test(length) || !Number.isSafeInteger(Number(length)))) {
          fail(outgoing, 400, "invalid_request");
          return;
        }
        let maxBytes = requestBodyLimit(incoming.method, incoming.url);
        const headers = new Headers();
        for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
          const key = incoming.rawHeaders[i];
          const value = incoming.rawHeaders[i + 1];
          if (key && value !== undefined && !HOP_HEADERS.has(key.toLowerCase()) &&
              key.toLowerCase() !== "host") headers.append(key, value);
        }
        const url = `http://127.0.0.1:${expectedPort}${incoming.url}`;
        // A large upload must not allocate the enlarged body buffer before
        // the caller's browser session or bearer has been checked. Ordinary
        // small requests retain their original handler and error ordering.
        if (maxBytes > MAX_PROJECT_API_BODY_BYTES &&
            (length === undefined || Number(length) <= maxBytes)) {
          if (length !== undefined && Number(length) <= MAX_PROJECT_API_BODY_BYTES) {
            maxBytes = MAX_PROJECT_API_BODY_BYTES;
          } else {
            const authorized = canReadLargeBody && await canReadLargeBody(new Request(url, {
              method: incoming.method ?? "GET", headers, signal: controller.signal,
            }));
            if (controller.signal.aborted || outgoing.destroyed) return;
            if (!authorized) maxBytes = MAX_PROJECT_API_BODY_BYTES;
            else if (largeBodies >= maxLargeBodies) {
              // Small chunked requests may still proceed at the ordinary cap.
              maxBytes = MAX_PROJECT_API_BODY_BYTES;
              largeBodyBusy = true;
            } else {
              largeBodies++;
              largeBodyReserved = true;
            }
          }
        }
        if (length !== undefined && Number(length) > maxBytes) {
          if (largeBodyBusy) fail(outgoing, 503, "service_unavailable");
          else fail(outgoing, 413, "request_too_large");
          return;
        }
        const body = await readBoundedBody(incoming, maxBytes);
        if (controller.signal.aborted || outgoing.destroyed) return;
        if (body === null) {
          if (largeBodyBusy) fail(outgoing, 503, "service_unavailable");
          else fail(outgoing, 413, "request_too_large");
          return;
        }
        if (body.length > 0 && (incoming.method === "GET" || incoming.method === "HEAD")) {
          fail(outgoing, 400, "invalid_request");
          return;
        }
        const request = new Request(url, {
          method: incoming.method ?? "GET",
          headers,
          signal: controller.signal,
          ...(body.length ? { body: new Uint8Array(body) } : {}),
        });
        controller.signal.throwIfAborted();
        const result = await handler(request);
        if (controller.signal.aborted || outgoing.destroyed) {
          await result.body?.cancel().catch(() => undefined);
          return;
        }
        await writeWebResponse(outgoing, result, controller.signal);
      } catch {
        if (!controller.signal.aborted && !outgoing.destroyed) {
          fail(outgoing, 503, "service_unavailable");
        }
      } finally {
        if (largeBodyReserved) largeBodies--;
        incoming.off("aborted", abort);
        outgoing.off("close", onResponseClose);
        if (drain) await drain.release(lease);
      }
    })();
    if (drain) drain.track(work);
    else void work;
  };
}

/** Bind must be numeric loopback; no wildcard, DNS alias or port-zero fallback. */
export async function listenQaHttp(
  bindHost: string,
  port: number,
  handler: (request: Request) => Promise<Response>,
  /** Optional WebSocket upgrade handler. Without one, every upgrade is dropped. */
  onUpgrade?: (request: IncomingMessage, socket: Duplex, head: Buffer) => void,
  canReadLargeBody?: (request: Request) => boolean | Promise<boolean>,
  drain?: HttpMaintenanceDrain,
  admits?: ConnectionGuard,
): Promise<Server> {
  if (bindHost !== "127.0.0.1" || !Number.isSafeInteger(port) || port < 1024 || port > 65535) {
    throw new QaHttpRefusal();
  }
  const server = createServer(createQaHttpListener(port, handler, canReadLargeBody, drain, admits));
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 3_000;
  server.maxHeadersCount = 48;
  server.on("clientError", (error, socket) => {
    if ("code" in error && error.code === "ERR_HTTP_REQUEST_TIMEOUT") {
      // A late request can arrive while the timeout response is being flushed.
      socket.pause();
      if (socket.writable) {
        socket.end("HTTP/1.1 408 Request Timeout\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", () => { socket.destroy(); });
      } else socket.destroy();
      return;
    }
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  });
  server.on("upgrade", (request, socket, head) => {
    if (admits && !admits(request, "upgrade")) {
      socket.on("error", () => { socket.destroy(); });
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", () => { socket.destroy(); });
    } else if (drain && !drain.isAccepting) socket.destroy();
    else if (onUpgrade) onUpgrade(request, socket, head);
    else socket.destroy();
  });
  server.on("connect", (_request, socket) => { socket.destroy(); });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => { server.off("error", reject); resolve(); });
    });
    return server;
  } catch {
    server.close();
    throw new QaHttpRefusal();
  }
}
