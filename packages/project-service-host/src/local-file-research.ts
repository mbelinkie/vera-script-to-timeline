import { researchOrigin } from "@vera/contracts/research-clip-client";

import { LocalFileRefusal, type CheckedLocalFile } from "./local-file-check.js";

/** Records a checked file in the shared Research Library. The original's bytes and location are never sent. */
export interface LocalFileRegistrar {
  /** Refuses unless this credential may add sources to the Research project. */
  requireWriter(researchProjectId: string, signal: AbortSignal): Promise<void>;
  /** Research answers the same source when the same content was added before. */
  register(researchProjectId: string, title: string, file: CheckedLocalFile, signal: AbortSignal): Promise<{ sourceId: string }>;
}

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const RESEARCH_KIND = { video: "local_video", picture: "image", sound: "audio" } as const;
const unavailable = () => new LocalFileRefusal("research_unavailable", 503,
  "VERA Research couldn’t be reached, so nothing was added. Try again.");
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The registration routes of vera-research-video-clips (its #84), called as its own Mac agent calls them. */
export function createLocalFileRegistrar(options: { bearer: string; url?: string; request?: typeof fetch }): LocalFileRegistrar {
  const origin = researchOrigin(options.url);
  if (!options.bearer.trim() || /[\r\n]/u.test(options.bearer)) throw new Error("Invalid Research credential.");
  const request = options.request ?? fetch;
  async function send(path: string, signal: AbortSignal, body?: unknown): Promise<Response> {
    let response: Response;
    try {
      response = await request(origin + path, {
        method: body === undefined ? "HEAD" : "POST", redirect: "error",
        headers: { Authorization: `Bearer ${options.bearer}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(body === undefined ? 10_000 : 75_000)]),
      });
    } catch {
      signal.throwIfAborted();
      throw unavailable();
    }
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      throw new LocalFileRefusal("research_forbidden", 403, "You can’t add files to this project’s Research Library.");
    }
    if (response.status === 429) throw new LocalFileRefusal("research_busy", 429, "Research is adding other files. Try again shortly.");
    if (response.status === 422 || response.status === 400) {
      throw new LocalFileRefusal("research_refused", 422, "VERA Research didn’t accept this file. Nothing was added.");
    }
    if (!response.ok) throw unavailable();
    return response;
  }
  return {
    async requireWriter(researchProjectId, signal) {
      await send(`/api/projects/${researchProjectId}/source-write-access`, signal);
    },
    async register(researchProjectId, title, { facts, derivatives }, signal) {
      const identity = { sha256: facts.sha256, byteSize: facts.byteSize, format: facts.format };
      const kind = RESEARCH_KIND[facts.kind];
      const response = facts.kind === "sound"
        ? await send(`/api/projects/${researchProjectId}/audio/from-file`, signal, {
          title, localFile: identity, originalSha256: facts.sha256, durationMs: facts.durationMs, peaks: derivatives.peaks,
          previewBase64: derivatives.preview!.toString("base64"),
          idempotencyKey: `local-file-${facts.sha256}-${facts.byteSize}`,
        })
        : await send(`/api/projects/${researchProjectId}/local-files`, signal, {
          kind, title, identity, width: facts.width, height: facts.height, thumbnail: derivatives.thumbnail!.toString("base64"),
          ...(facts.kind === "video" ? { durationMs: facts.durationMs, preview: derivatives.preview!.toString("base64") } : {}),
        });
      const source: unknown = await response.json().catch(() => null);
      const saved = record(source) && record(source.details) ? source.details.localFile : undefined;
      if (!record(source) || typeof source.id !== "string" || !UUID.test(source.id) || source.kind !== kind ||
          String(source.projectId).toLowerCase() !== researchProjectId.toLowerCase() ||
          !record(saved) || saved.sha256 !== facts.sha256 || saved.byteSize !== facts.byteSize) throw unavailable();
      return { sourceId: source.id.toLowerCase() };
    },
  };
}
