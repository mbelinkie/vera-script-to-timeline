import { ProjectAuthError, type ProjectAuthorizationService, type SuiteIdentityPort } from "@vera/project-authorization";
import { ProjectDocumentError, videoFormatTimeline, type ProjectDocumentService } from "@vera/project-documents";
import { COUNTDOWN_CHUNK_BYTES, CountdownStoreError, type CountdownStore } from "./countdown-store.js";
import { CountdownInvalid } from "./countdown-sequence.js";

const ID = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const ROOT = new RegExp("^/projects/(" + ID + ")/countdown(?:/uploads(?:/(" + ID +
  ")(?:/(finish|frames/([1-9][0-9]*)))?)?|/assets/(" + ID + ")/frames/([1-9][0-9]*))$", "u");

function route(path: string, method: string) {
  const match = ROOT.exec(path);
  if (!match) return null;
  const [, projectId, uploadId, action, uploadOrdinal, assetId, previewOrdinal] = match;
  if (path.endsWith("/uploads") && method === "POST") return { kind: "begin" as const, projectId: projectId! };
  if (uploadId && action === "finish" && method === "POST") return { kind: "finish" as const, projectId: projectId!, uploadId };
  if (uploadId && uploadOrdinal && method === "PUT") return { kind: "append" as const, projectId: projectId!, uploadId, ordinal: Number(uploadOrdinal) };
  if (assetId && previewOrdinal && method === "GET") return { kind: "preview" as const, projectId: projectId!, assetId, ordinal: Number(previewOrdinal) };
  return null;
}

/** Shared exact route/method predicate for both browser gates. */
export function isCountdownBrowserRoute(path: string, method: string): boolean {
  return route(path, method) !== null;
}

export const COUNTDOWN_FRAME_HEADERS = ["x-vera-frame-name", "x-vera-frame-length", "x-vera-frame-offset"] as const;
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const reply = (status: number, body: unknown) => Response.json(body, { status, headers });
const invalid = () => new CountdownStoreError("invalid_request", 400);
function integerHeader(request: Request, name: string): number {
  const raw = request.headers.get(name);
  if (!raw || !/^(0|[1-9][0-9]*)$/u.test(raw)) throw invalid();
  const number = Number(raw);
  if (!Number.isSafeInteger(number)) throw invalid();
  return number;
}

export function createCountdownAuthoringHandler(auth: ProjectAuthorizationService, identity: SuiteIdentityPort,
  documents: Pick<ProjectDocumentService, "getSettings">, store?: CountdownStore) {
  return async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);
    const match = route(url.pathname.replace(/^\/v1/u, ""), request.method);
    if (!url.pathname.startsWith("/v1/") || !match) return undefined;
    if (url.search) return reply(400, { error: "invalid_request" });
    const { projectId } = match;
    try {
      const principal = await auth.authenticateRequest(request, identity);
      if (match.kind === "preview") {
        await auth.authorizeRequest(projectId, principal, "view_document");
        if (!store) return reply(503, { error: "countdown_unavailable" });
        if (request.body !== null) throw invalid();
        return new Response(new Uint8Array(store.preview(projectId, match.assetId, match.ordinal)), {
          headers: { ...headers, "Content-Type": "image/png" },
        });
      }
      // Check the current role before reading or decoding user-controlled data.
      await auth.authorizeRequest(projectId, principal, "manage_settings");
      if (!store) return reply(503, { error: "countdown_unavailable" });
      // Shape is also checked on the actual settings write, which has revision CAS.
      const target = match.kind === "finish"
        ? videoFormatTimeline((await documents.getSettings(projectId, principal)).effective.videoFormat) : undefined;
      return await auth.withAuthorizedMutation(projectId, principal, "manage_settings", async (_db, actorId) => {
        if (match.kind === "begin") {
          if (request.headers.get("content-type")?.split(";")[0] !== "application/json") throw invalid();
          const body: unknown = await request.json().catch(() => null);
          if (!body || typeof body !== "object" || Array.isArray(body) ||
              Object.keys(body).sort().join(",") !== "folderName,frameCount") throw invalid();
          const { folderName, frameCount } = body as { folderName: string; frameCount: number };
          return reply(201, store.begin(projectId, actorId, folderName, frameCount));
        }
        if (match.kind === "append") {
          if (request.headers.get("content-type") !== "application/octet-stream") throw invalid();
          const encoded = request.headers.get("x-vera-frame-name");
          if (!encoded) throw invalid();
          let name: string;
          try { name = decodeURIComponent(encoded); } catch { throw invalid(); }
          const length = integerHeader(request, "x-vera-frame-length");
          const offset = integerHeader(request, "x-vera-frame-offset");
          const reader = request.body?.getReader();
          if (!reader) throw invalid();
          const chunks: Buffer[] = [];
          let size = 0;
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              size += value.byteLength;
              if (size > COUNTDOWN_CHUNK_BYTES) {
                await reader.cancel();
                throw new CountdownStoreError("payload_too_large", 413);
              }
              chunks.push(Buffer.from(value));
            }
          } finally { reader.releaseLock(); }
          return reply(200, store.append(projectId, actorId, match.uploadId, match.ordinal, name, length, offset, Buffer.concat(chunks)));
        }
        if (request.body !== null) throw invalid();
        return reply(200, store.finish(projectId, actorId, match.uploadId, target!));
      });
    } catch (error) {
      if (error instanceof ProjectAuthError || error instanceof ProjectDocumentError ||
          error instanceof CountdownStoreError) return reply(error.status, { error: error.code });
      if (error instanceof CountdownInvalid) return reply(422, { error: error.code, message: error.message });
      return reply(503, { error: "countdown_unavailable" });
    }
  };
}
