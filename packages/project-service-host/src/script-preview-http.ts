import { randomBytes } from "node:crypto";
import { ScriptPreviewQueue, previewKey, streamPreviewArtifact,
  type PreviewDeliveryLease, type PreviewResult, type ScriptPreviewWorker, type VerifiedPreviewSource } from "./script-preview-media.js";

export const PREVIEW_ROUTE = "/authoring/script-preview-media";
const bytesRoute = /^\/authoring\/script-preview-media\/bytes\/([a-f0-9]{64})\/(original|video|sound|photo)$/u;
const cookieName = "vera-preview-session";
const ttl = 10 * 60 * 1000;
const maximumHandles = 128;
const token = () => randomBytes(32).toString("hex");
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
type Representation = "original" | "video" | "sound" | "photo";
const names = { video: "video.mp4", sound: "sound.wav", photo: "photo.webp" } as const;
const mimes = { video: "video/mp4", sound: "audio/wav", photo: "image/webp" } as const;
export type PreviewBasis = Readonly<{
  timelineProjectId: string; expectedRevision: number; expectedDigest: string;
  expectedRowEditRevision: number; payloadId: string;
}>;
export interface ScriptPreviewPort extends ScriptPreviewWorker {
  /** Null only for a host-owned multi-project port that authorizes each saved basis. */
  projectId: string | null;
  verify(basis: PreviewBasis, signal: AbortSignal): Promise<VerifiedPreviewSource>;
  /** Acquire a checked immutable representation, with a cache pin if applicable. */
  lease(source: VerifiedPreviewSource, name: "original" | typeof names[keyof typeof names],
    signal: AbortSignal): Promise<PreviewDeliveryLease>;
}
export class PreviewRefusal extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
const reply = (status: number, body: unknown, headers?: HeadersInit) => Response.json(body,
  { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });
function refuse(error: unknown, request: Request): Response {
  request.signal.throwIfAborted();
  return error instanceof PreviewRefusal ? reply(error.status, { error: error.code }) :
    reply(503, { error: "preview_unavailable" });
}
function session(request: Request): string | undefined {
  const values = (request.headers.get("cookie") ?? "").split(";").map(s => s.trim())
    .filter(s => s.startsWith(cookieName + "=")).map(s => s.slice(cookieName.length + 1));
  return values.length === 1 && /^[a-f0-9]{64}$/u.test(values[0]!) ? values[0] : undefined;
}
type Handle = {
  id: string; session: string; expires: number; basis: PreviewBasis; key: string;
  source: VerifiedPreviewSource; result?: PreviewResult;
};
/** Exact read-only browser media request; native video cannot add authoring or CSRF headers. */
export function isScriptPreviewByteRead(request: Request, origin: string): boolean {
  const url = new URL(request.url), supplied = request.headers.get("origin");
  return bytesRoute.test(url.pathname) && !url.search && ["GET", "HEAD"].includes(request.method) &&
    request.body === null && url.origin === origin && request.headers.get("sec-fetch-site") === "same-origin" &&
    (supplied === null || supplied === origin) && ["video", "audio", "image", "empty"].includes(request.headers.get("sec-fetch-dest") ?? "") &&
    request.headers.get("sec-fetch-mode") !== "navigate";
}
export function createScriptPreviewHttp(port: ScriptPreviewPort, origin: string, sharedQueue?: ScriptPreviewQueue,
  /** Only the account gateway, after verifying the signed Research front-door session, may supply this. */
  verifiedFrontDoorSessionId?: string) {
  const queue = sharedQueue ?? new ScriptPreviewQueue(port);
  const requestSession = (request: Request, authenticatedSessionId?: string) =>
    verifiedFrontDoorSessionId === undefined ? session(request) :
      authenticatedSessionId === verifiedFrontDoorSessionId ? authenticatedSessionId : undefined;
  const pending = new Set<string>();
  const handles = new Map<string, Handle>();
  const issuedSessions = new Map<string, number>();
  let closed = false;
  const remove = (handle: Handle) => { handles.delete(handle.id); queue.cancel(handle.id); };
  const prune = () => {
    const now = Date.now();
    for (const handle of handles.values()) if (handle.expires <= now) remove(handle);
    for (const [id, expires] of issuedSessions) if (expires <= now) issuedSessions.delete(id);
  };
  const assertCurrent = async (h: Handle, signal: AbortSignal) => {
    if (closed || handles.get(h.id) !== h || h.expires <= Date.now() ||
        (issuedSessions.get(h.session) ?? 0) <= Date.now()) throw new PreviewRefusal(410, "preview_expired");
    const fresh = await port.verify(h.basis, signal);
    signal.throwIfAborted();
    if (previewKey(fresh) !== h.key || fresh.original.path !== h.source.original.path ||
        fresh.original.sizeBytes !== h.source.original.sizeBytes) throw new PreviewRefusal(409, "preview_source_changed");
    if (closed || handles.get(h.id) !== h || h.expires <= Date.now()) throw new PreviewRefusal(410, "preview_expired");
    return fresh;
  };
  const describe = (h: Handle) => {
    const url = (name: Representation) => PREVIEW_ROUTE + "/bytes/" + h.id + "/" + name;
    const artifacts = h.result?.kind === "ready" ? h.result.preview.artifacts : undefined;
    const clock = h.source.clock;
    return { handle: h.id, status: artifacts ? "ready" : h.result?.kind === "original" ? "original" : "preparing",
      ...(h.result?.kind === "original" ? { reason: h.result.reason } : {}),
      originalUrl: h.source.mime ? url("original") : null, videoUrl: artifacts?.["video.mp4"] ? url("video") : h.source.kind === "clip" && h.source.mime ? url("original") : null,
      photoUrl: artifacts?.["photo.webp"] ? url("photo") : h.source.kind === "photo" && h.source.mime ? url("original") : null,
      audioUrl: h.source.kind === "audio" ? url("original") : artifacts?.["sound.wav"] ? url("sound") : null,
      sourceHash: h.source.original.contentHash,
      ...(clock ? { sourceFrameRate: { numerator: clock.rateNumerator, denominator: clock.rateDenominator },
        ...(clock.sourceInFrame !== undefined ? { startSeconds: clock.sourceInFrame * clock.rateDenominator / clock.rateNumerator } : {}) } : {}) };
  };
  return {
    close() {
      closed = true;
      for (const id of pending) queue.cancel(id);
      for (const id of handles.keys()) queue.cancel(id);
      if (!sharedQueue) queue.close();
      pending.clear(); handles.clear(); issuedSessions.clear();
    },
    async command(request: Request, authenticatedSessionId?: string): Promise<Response> {
      if (verifiedFrontDoorSessionId !== undefined && authenticatedSessionId !== verifiedFrontDoorSessionId)
        return reply(404, { error: "preview_not_found" });
      if (closed) return reply(503, { error: "preview_unavailable" });
      prune();
      if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
        return reply(400, { error: "invalid_request" });
      const body: unknown = await request.json().catch(() => null);
      if (!body || typeof body !== "object" || Array.isArray(body)) return reply(400, { error: "invalid_request" });
      const b = body as Record<string, unknown>;
      const sid = requestSession(request, authenticatedSessionId);
      try {
        if (b.action === "describe" || b.action === "cancel") {
          if (Object.keys(b).length !== 2 || typeof b.handle !== "string") return reply(400, { error: "invalid_request" });
          const h = handles.get(b.handle);
          if (!h || !sid || sid !== h.session) return reply(404, { error: "preview_not_found" });
          if (b.action === "cancel") { remove(h); return reply(200, { status: "cancelled" }); }
          await assertCurrent(h, request.signal);
          if (h.result?.kind === "unavailable" || h.result?.kind === "cancelled") return reply(409, { error: "preview_unavailable" });
          return reply(200, describe(h));
        }
        const keys = ["action", "timelineProjectId", "expectedRevision", "expectedDigest", "expectedRowEditRevision", "payloadId", "distanceFrames"];
        if (b.action !== "prepare" || Object.keys(b).length !== keys.length || !keys.every(k => Object.hasOwn(b, k)) ||
            typeof b.timelineProjectId !== "string" || !uuid.test(b.timelineProjectId) ||
            typeof b.payloadId !== "string" || !uuid.test(b.payloadId) ||
            typeof b.expectedDigest !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(b.expectedDigest) ||
            ![b.expectedRevision, b.expectedRowEditRevision, b.distanceFrames].every(x => Number.isSafeInteger(x) && Number(x) >= 0))
          return reply(400, { error: "invalid_request" });
        if (port.projectId !== null && b.timelineProjectId !== port.projectId) return reply(404, { error: "preview_unconfigured" });
        const basis: PreviewBasis = { timelineProjectId: b.timelineProjectId, payloadId: b.payloadId,
          expectedDigest: b.expectedDigest, expectedRevision: Number(b.expectedRevision), expectedRowEditRevision: Number(b.expectedRowEditRevision) };
        const id = token();
        const sessionId = verifiedFrontDoorSessionId ?? (sid && issuedSessions.has(sid) ? sid : token());
        if (handles.size >= maximumHandles || (!issuedSessions.has(sessionId) && issuedSessions.size >= maximumHandles))
          return reply(503, { error: "preview_capacity" });
        const verify = (signal: AbortSignal) => port.verify(basis, signal);
        let source: VerifiedPreviewSource | undefined;
        const abort = () => queue.cancel(id);
        pending.add(id);
        request.signal.addEventListener("abort", abort, { once: true });
        try {
          request.signal.throwIfAborted();
          const ticket = await queue.request(id, Number(b.distanceFrames), async signal => {
            const current = await verify(signal); source ??= current; return current;
          });
          request.signal.throwIfAborted();
          if (!source || closed) throw new Error("Preview unavailable");
          if (handles.size >= maximumHandles || (!issuedSessions.has(sessionId) && issuedSessions.size >= maximumHandles))
            throw new PreviewRefusal(503, "preview_capacity");
          const h: Handle = { id, session: sessionId, expires: Date.now() + ttl, basis, key: ticket.key, source };
          handles.set(id, h);
          issuedSessions.set(sessionId, h.expires);
          void ticket.completion.then(result => { if (handles.get(id) === h) h.result = result; });
          return reply(200, describe(h), verifiedFrontDoorSessionId !== undefined ? undefined : { "Set-Cookie": `${cookieName}=${sessionId}; Path=${PREVIEW_ROUTE}; HttpOnly; SameSite=Strict; Max-Age=600` +
            (origin.startsWith("https:") ? "; Secure" : "") });
        } catch (error) { queue.cancel(id); throw error; }
        finally { pending.delete(id); request.signal.removeEventListener("abort", abort); }
      } catch (error) { return refuse(error, request); }
    },
    async media(request: Request, authenticatedSessionId?: string): Promise<Response> {
      prune();
      const url = new URL(request.url);
      const match = bytesRoute.exec(url.pathname);
      if (!match || url.search || !["GET", "HEAD"].includes(request.method) || request.body !== null)
        return reply(404, { error: "preview_not_found" });
      if (!isScriptPreviewByteRead(request, origin))
        return reply(403, { error: "same_origin_required" });
      const h = handles.get(match[1]!);
      if (!h || h.session !== requestSession(request, authenticatedSessionId)) return reply(404, { error: "preview_not_found" });
      const representation = match[2] as Representation;
      try {
        const source = await assertCurrent(h, request.signal);
        const expected = representation === "original" ? source.original :
          h.result?.kind === "ready" ? h.result.preview.artifacts[names[representation]] : undefined;
        const mime = representation === "original" ? source.mime : mimes[representation];
        if (!expected || !mime || !["video/mp4", "video/quicktime", "audio/wav", "image/jpeg", "image/png", "image/webp"].includes(mime))
          return reply(404, { error: "preview_representation_unavailable" });
        const lease = await port.lease(source, representation === "original" ? "original" : names[representation], request.signal);
        if (lease.artifact.contentHash !== expected.contentHash || lease.artifact.sizeBytes !== expected.sizeBytes) {
          await lease.release(); throw new PreviewRefusal(409, "preview_source_changed");
        }
        return await streamPreviewArtifact(request, lease, mime, async () => { await assertCurrent(h, request.signal); });
      } catch (error) { return refuse(error, request); }
    },
  };
}
