// DF-03 (#1111): a small in-memory stand-in for the Research service. TEST-ONLY: it exists so
// CI (where the Research repository is not available) can run the design seed end to end.
//
// It serves only the routes the seed (scripts/seed-design-research.mjs) and the Timeline host's
// Research client (packages/contracts/src/research-clip-client.ts) call. Record shapes are
// Research's own, taken from:
//   - Research packages/contracts/src/library.ts (item, source, audio and still schemas:
//     TimedContentFields, AudioContentSchema, AudioAssetManifestSchema, StillUploadSchema),
//   - Research apps/cloud-api/src/audio-import.ts (the audio routes and their responses),
//   - responses recorded from Research 7387efc in development auth (2026-12-04), for the
//     project, member, clip, item, source, still-asset and error shapes.
// IF RESEARCH'S API CHANGES, THIS STUB MUST CHANGE TOO. A drifted stub makes CI pass against
// shapes the real service no longer sends.
//
// Deliberate differences from Research, each because the real path needs something CI lacks:
//   - Audio "from-url" only accepts https://standin.invalid/music/<file> and reads <file> from
//     the stand-in media directory (Research fetches the public URL). The kept audio is the
//     whole file, origin "url", as Research keeps a URL import.
//   - A still's display and thumbnail assets are the original PNG (Research makes WebP).
//   - No auth beyond the development bearer form `<user UUID>|<subject>`; no role checks.
/* global URL, Buffer */
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";

// Always later than the last answer. Two clips logged in one millisecond would tie, and the
// Library would then order them by title, moving cards off the design's pixel rows (#1984).
let last = 0;
const now = () => new Date(last = Math.max(Date.now(), last + 1)).toISOString();
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const notFound = (message) => ({ status: 404, body: { error: { code: "not_found", message, retryable: false } } });

function pngSize(bytes) {
  if (bytes.toString("ascii", 1, 4) !== "PNG") throw Object.assign(new Error("Only PNG stills"), { status: 400 });
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** Duration and 256 peaks of a 16-bit PCM WAV, the analysis Research stores for audio. */
function wavAnalysis(bytes) {
  const channels = bytes.readUInt16LE(22);
  const rate = bytes.readUInt32LE(24);
  let offset = 12;
  while (bytes.toString("ascii", offset, offset + 4) !== "data") offset += 8 + bytes.readUInt32LE(offset + 4);
  const samples = new Int16Array(bytes.buffer, bytes.byteOffset + offset + 8, bytes.readUInt32LE(offset + 4) / 2);
  const frames = samples.length / channels;
  const peaks = Array.from({ length: 256 }, (_, index) => {
    let peak = 0;
    for (let at = Math.floor(index * samples.length / 256); at < Math.floor((index + 1) * samples.length / 256); at++) {
      peak = Math.max(peak, Math.abs(samples[at]) / 32768);
    }
    return Math.round(peak * 10_000) / 10_000;
  });
  return { durationMs: Math.round(frames * 1000 / rate), peaks };
}

function multipart(body, type) {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/u.exec(type);
  if (!boundary) return {};
  const marker = Buffer.from(`--${boundary[1] ?? boundary[2]}`);
  const parts = {};
  for (let start = body.indexOf(marker); start >= 0;) {
    const next = body.indexOf(marker, start + marker.length);
    if (next < 0) break;
    const part = body.subarray(start + marker.length + 2, next - 2);
    const split = part.indexOf("\r\n\r\n");
    const name = /name="([^"]+)"/u.exec(part.subarray(0, split).toString())?.[1];
    if (name) parts[name] = part.subarray(split + 4);
    start = next;
  }
  return parts;
}

export class ResearchStandin {
  constructor({ audioDirectory } = {}) {
    this.audioDirectory = audioDirectory;
    this.users = new Map();
    this.projects = new Map();
    this.quotePictures = new Map();
  }

  // Test-only retained source picture, owned by a real seeded catalog source.
  keepQuotePicture(projectId, sourceId, bytes, unavailable = false) {
    if (!this.projects.get(projectId)?.sources.has(sourceId)) throw Error("Unknown quote picture source");
    const { width, height } = pngSize(bytes);
    const asset = () => ({ versionId: randomUUID(), sha256: sha256(bytes), byteCount: bytes.length,
      mimeType: "image/png", width, height });
    this.quotePictures.set(projectId + "/" + sourceId, { bytes, unavailable,
      manifest: { revisionId: randomUUID(), assets: { original: asset(), thumbnail: asset() } } });
  }

  user(request) {
    const bearer = /^Bearer ([0-9a-f-]{36})\|(.+)$/u.exec(request.headers.authorization ?? "");
    if (!bearer) throw Object.assign(new Error("unauthenticated"), { status: 401 });
    return bearer[1];
  }

  project(id, userId) {
    const project = this.projects.get(id);
    if (!project || !project.members.has(userId)) throw Object.assign(new Error("Project not found."), { status: 404 });
    return project;
  }

  /** Idempotent create, per project, as Research's idempotencyKey is. */
  once(project, key, make) {
    if (key && project.keys.has(key)) return project.keys.get(key);
    const made = make();
    if (key) project.keys.set(key, made);
    return made;
  }

  addItem(project, userId, fields) {
    const at = now();
    const item = { kind: fields.kind, content: fields.content, sourceId: fields.sourceId, notes: fields.notes ?? "",
      topics: fields.topics ?? [], id: fields.id ?? randomUUID(), projectId: project.id, createdBy: userId,
      version: 1, createdAt: at, updatedAt: at };
    project.items.unshift(item); // Research lists newest first.
    return item;
  }

  async route(request, url, body) {
    const userId = this.user(request);
    const parts = url.pathname.split("/").filter(Boolean);
    const json = () => JSON.parse(body.toString() || "{}");
    if (request.method === "POST" && url.pathname === "/api/session/register") {
      const input = json();
      const at = now();
      const user = { id: userId, externalSubject: request.headers.authorization.split("|")[1], handle: input.handle,
        displayName: input.displayName, preferredLanguage: "en", createdAt: at, updatedAt: at };
      this.users.set(userId, user);
      return { status: 200, body: user };
    }
    if (request.method === "GET" && parts.length === 5 && parts[0] === "api" &&
        parts[1] === "authoring" && parts[2] === "projects" && parts[4] === "clip-catalog") {
      const project = this.project(parts[3], userId);
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const cursor = url.searchParams.get("cursor");
      if (!Number.isInteger(limit) || limit < 1 || limit > 50 ||
          [...url.searchParams.keys()].some(key => key !== "limit" && key !== "cursor")) {
        throw Object.assign(new Error("Invalid catalog query"), { status: 400 });
      }
      const rows = [...project.clips.values()].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      // The stand-in only creates clips; its count is a stable revision until
      // another clip is created. The real service uses database sync events.
      const syncCursor = String(rows.length);
      const token = clip => sha256(`${project.id}:${syncCursor}:${clip.id}`);
      const boundary = cursor === null ? -1 : rows.findIndex(clip => token(clip) === cursor);
      if (cursor !== null && boundary < 0) {
        throw Object.assign(new Error("Invalid catalog cursor"), { status: 400 });
      }
      const page = rows.slice(boundary + 1, boundary + 1 + limit);
      return { status: 200, body: { projectId: project.id,
        clips: page.map(row => {
          const clip = { ...row };
          delete clip.languageEvidence;
          return clip;
        }),
        nextCursor: boundary + 1 + page.length < rows.length ? token(page.at(-1)) : null,
        syncCursor } };
    }
    if (parts[0] !== "api" || parts[1] !== "projects") return notFound("Route not found.");
    if (parts.length === 2 && request.method === "GET") {
      return { status: 200, body: [...this.projects.values()].filter((project) => project.members.has(userId))
        .map((project) => ({ ...project.record, currentUserRole: project.members.get(userId).role, memberCount: project.members.size })) };
    }
    if (parts.length === 2 && request.method === "POST") {
      const input = json();
      const at = now();
      const record = { id: randomUUID(), name: input.name, description: input.description ?? "", kind: "shared",
        visibility: "invitation_only", version: 1, createdAt: at, updatedAt: at };
      const project = { id: record.id, record, members: new Map(), keys: new Map(), items: [], clips: new Map(),
        sources: new Map(), stills: new Map(), audio: new Map() };
      this.projects.set(record.id, project);
      this.addMember(project, userId, "owner");
      return { status: 201, body: { ...record, currentUserRole: "owner", memberCount: 1 } };
    }
    const project = this.project(parts[2], userId);
    const [, , , kind, id, sub, leaf] = parts;
    if (kind === "members") {
      if (request.method === "POST") {
        const input = json();
        return { status: 201, body: this.addMember(project, input.userId, input.role) };
      }
      return { status: 200, body: [...project.members.values()] };
    }
    if (kind === "clips" && request.method === "POST") return { status: 201, body: this.createClip(project, userId, json()) };
    if (kind === "clips") {
      if (!id) return { status: 200, body: [...project.clips.values()].reverse() };
      return project.clips.has(id) ? { status: 200, body: project.clips.get(id) } : notFound("Clip not found.");
    }
    if (kind === "library-reference-pictures" && request.method === "GET" && id === "source" && sub) {
      const picture = this.quotePictures.get(project.id + "/" + sub);
      if (!picture) return notFound("Reference picture not found.");
      // A retained image the current reader cannot access, not a nonexistent image.
      // The real client collapses ordinary 404/503 to absence.
      if (picture.unavailable) return { status: 403, body: { error: { code: "forbidden", message: "Picture unavailable." } } };
      if (!leaf) return { status: 200, body: picture.manifest };
      if (leaf === "original" || leaf === "thumbnail") return { status: 200, type: "image/png", bytes: picture.bytes };
      return notFound("Reference picture asset not found.");
    }
    if (kind === "sources" && request.method === "POST") {
      const { idempotencyKey, ...input } = json();
      return { status: 201, body: this.once(project, idempotencyKey, () => this.addSource(project, input)) };
    }
    if (kind === "sources" && id && sub === "extension-captures") return { status: 200, body: [] };
    if (kind === "sources" && id) return project.sources.has(id) ? { status: 200, body: project.sources.get(id) } : notFound("Source not found.");
    if (kind === "items" && request.method === "POST") {
      const { idempotencyKey, ...input } = json();
      if (!project.sources.has(input.sourceId)) return notFound("Source not found.");
      return { status: 201, body: this.once(project, idempotencyKey, () => this.addItem(project, userId, input)) };
    }
    if (kind === "items" && id) {
      const item = project.items.find((entry) => entry.id === id);
      return item ? { status: 200, body: item } : notFound("Library item not found.");
    }
    if (kind === "items") {
      const limit = Math.min(Number(url.searchParams.get("limit") ?? 50), 100);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const wanted = url.searchParams.get("kind");
      return { status: 200, body: project.items.filter((item) => !wanted || item.kind === wanted).slice(offset, offset + limit) };
    }
    if (kind === "stills" && id === "from-file" && request.method === "POST") {
      return { status: 201, body: this.createStill(project, userId, multipart(body, request.headers["content-type"] ?? "")) };
    }
    if (kind === "stills" && id && sub === "assets") {
      const still = project.stills.get(id);
      if (!still) return notFound("Still not found.");
      if (!leaf) return { status: 200, body: still.manifest };
      if (!still.manifest.assets[leaf]) return notFound("Asset not found.");
      return { status: 200, type: "image/png", bytes: still.bytes };
    }
    if (kind === "audio" && id === "from-url" && request.method === "POST") {
      return { status: 201, body: await this.importAudio(project, json()) };
    }
    if (kind === "audio" && id) {
      const audio = project.audio.get(id);
      if (!audio) return notFound("Audio not found.");
      return sub === "playback" ? { status: 200, type: audio.manifest.mimeType, bytes: audio.bytes } : { status: 200, body: audio.manifest };
    }
    // Not in this Research version (recorded 404): the clip transcript and reference pictures.
    return notFound("Route not found.");
  }

  addMember(project, userId, role) {
    const at = now();
    const user = this.users.get(userId) ?? { id: userId, handle: null, displayName: null };
    const member = { projectId: project.id, userId, role, version: 1, createdAt: at, updatedAt: at,
      user: { id: userId, handle: user.handle, displayName: user.displayName }, displayName: user.displayName, verifiedEmail: null };
    project.members.set(userId, member);
    return member;
  }

  addSource(project, input) {
    const source = { ...input, id: randomUUID(), projectId: project.id, version: 1 };
    project.sources.set(source.id, source);
    return source;
  }

  createClip(project, userId, input) {
    return this.once(project, input.idempotencyKey, () => {
      const identity = { schemaVersion: 1, provider: "youtube", providerMediaId: input.video.youtubeVideoId,
        canonicalUrl: input.video.canonicalUrl };
      // One catalog source per logged video, as Research keeps it.
      let source = [...project.sources.values()].find((entry) => entry.kind === "youtube" &&
        entry.sourceIdentity.providerMediaId === input.video.youtubeVideoId);
      if (!source) {
        source = { kind: "youtube", sourceIdentity: identity, id: randomUUID(), projectId: project.id,
          bibliography: { title: { value: input.video.title }, url: { value: input.video.canonicalUrl } },
          details: { channel: input.video.channel }, version: 1 };
        project.sources.set(source.id, source);
      }
      const item = this.addItem(project, userId, { kind: "clip", sourceId: source.id, notes: input.notes, topics: input.tags,
        content: { startMs: input.selection.transcriptStartMs, endMs: input.selection.transcriptEndMs, text: input.selection.text } });
      const clip = { id: item.id, projectId: project.id, catalogVideoId: source.id,
        video: { youtubeVideoId: input.video.youtubeVideoId, canonicalUrl: input.video.canonicalUrl, sourceIdentity: identity,
          title: input.video.title, channel: input.video.channel },
        selection: { selectionType: "transcript_range", ...input.selection }, languageEvidence: input.languageEvidence,
        englishText: input.languageEvidence.english.text, notes: input.notes, tags: input.tags,
        researchStatus: "candidate", exportStatus: "not_requested", createdBy: userId, version: 1,
        createdAt: item.createdAt, updatedAt: item.updatedAt };
      project.clips.set(clip.id, clip);
      return clip;
    });
  }

  createStill(project, userId, parts) {
    const metadata = JSON.parse(parts.metadata.toString());
    return this.once(project, metadata.idempotencyKey, () => {
      const bytes = parts.image;
      const { width, height } = pngSize(bytes);
      const source = this.addSource(project, { kind: "image",
        bibliography: { title: { value: metadata.title, state: "confirmed" } }, details: { width, height } });
      const item = this.addItem(project, userId, { kind: "still", sourceId: source.id, content: { title: metadata.title } });
      const asset = () => ({ versionId: randomUUID(), sha256: sha256(bytes), byteCount: bytes.length, mimeType: "image/png", width, height });
      project.stills.set(item.id, { bytes, manifest: { assets: { original: asset(), display: asset(), thumbnail: asset() },
        provenance: { kind: "file", inputSha256: sha256(bytes) } } });
      return item;
    });
  }

  async importAudio(project, input) {
    const match = /^https:\/\/standin\.invalid\/music\/([^/]+)$/u.exec(input.url ?? "");
    if (!match || !this.audioDirectory) throw Object.assign(new Error("The stand-in only imports its own music files."), { status: 400 });
    const bytes = await readFile(path.join(this.audioDirectory, path.basename(decodeURIComponent(match[1]))));
    return this.once(project, input.idempotencyKey, () => {
      const analysis = wavAnalysis(bytes);
      const source = this.addSource(project, { kind: "audio",
        bibliography: { title: { value: input.title, state: "confirmed" }, url: { value: input.url, state: "confirmed" } },
        details: { ...(input.role ? { role: input.role } : {}), durationMs: analysis.durationMs } });
      project.audio.set(source.id, { bytes, manifest: { ...analysis, playbackSha256: sha256(bytes),
        playbackDurationMs: analysis.durationMs, mimeType: "audio/wav", origin: { kind: "url" } } });
      return source;
    });
  }

  /** Listen on a loopback port; resolves to `{ url, close }`. */
  listen() {
    const server = createServer((request, response) => {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", async () => {
        let result;
        try {
          result = await this.route(request, new URL(request.url, "http://127.0.0.1"), Buffer.concat(chunks));
        } catch (error) {
          result = { status: error.status ?? 500, body: { error: { code: "standin_error", message: error.message, retryable: false } } };
        }
        if (result.bytes) {
          response.writeHead(result.status, { "Content-Type": result.type, "Content-Length": result.bytes.length, "Cache-Control": "private, no-store" });
          response.end(result.bytes);
        } else {
          response.writeHead(result.status, { "Content-Type": "application/json; charset=utf-8" });
          response.end(JSON.stringify(result.body));
        }
      });
    });
    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
      url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) })));
  }
}
