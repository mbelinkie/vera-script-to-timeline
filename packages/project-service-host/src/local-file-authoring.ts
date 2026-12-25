import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";

import { LOCAL_FILE_RELINK_MESSAGES } from "@vera/contracts/authoring-v2-local-relink";
import { ProjectAuthError } from "@vera/project-authorization";

import { chooseFileOnMac, type LocalFileChooser } from "./local-file-chooser.js";
import { checkLocalFile, fingerprintOriginal, LocalFileRefusal, originalStatKey, pickedPath,
  type CheckedLocalFile, type LocalFileTools } from "./local-file-check.js";
import { createLocalFileRegistrar, type LocalFileRegistrar } from "./local-file-research.js";
import { LocalFileStore, type LocalFileRecord } from "./local-file-store.js";

/**
 * Add a file from this Mac (#85): choose, check, add to the Library, relink.
 * Mac install only. The browser names a project, a file ID or a one-use token;
 * a body with anything else, such as a path, is refused before any file work.
 */
export interface LocalFilesConfig {
  store: LocalFileStore;
  choose: LocalFileChooser;
  registrar: LocalFileRegistrar;
  tools: LocalFileTools;
}
export interface LocalFilesAccess {
  /** Must reject anyone who may not do `action` on the script project right now. */
  authorize: (projectId: string, action: "view_document" | "edit_document") => Promise<void>;
  /** Research projects this host's credential can currently see. */
  researchProjects: () => Promise<{ id: string }[]>;
}

const ID = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const UUID = new RegExp(`^${ID}$`, "u");
const ROUTE = new RegExp(`^/projects/(${ID})/local-files(?:/(choose|check|add|discard)|/(${ID})/(thumbnail|relink|relink/undo))?$`, "u");
const TOKEN_MS = 10 * 60_000;
const HEADERS = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const reply = (status: number, body: unknown) => Response.json(body, { status, headers: HEADERS });

function route(path: string, method: string) {
  const match = ROUTE.exec(path);
  if (!match) return null;
  const [, projectId, action, fileId, fileAction] = match;
  const kind = action ?? fileAction ?? "list";
  if (method !== (kind === "list" || kind === "thumbnail" ? "GET" : "POST")) return null;
  return { kind, projectId: projectId!, fileId: fileId ?? null };
}
export const isLocalFileRoute = (path: string, method: string): boolean => route(path, method) !== null;

const chooseAgain = () => new LocalFileRefusal("choose_again", 409, "Choose the file again.");
const invalid = () => new LocalFileRefusal("invalid_request", 400, "That request wasn’t understood. Nothing changed.");
/** Shown and stored: the file's own name, without its folder or control characters. */
const displayName = (path: string) => basename(path).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\]/gu, "�").slice(0, 255);

type OriginalStatus = "available" | "missing" | "checking";
interface Pending { token: string; projectId: string; path: string; expiresAt: number; checked?: CheckedLocalFile }

export function createLocalFileAuthoring(config: LocalFilesConfig | undefined, access: LocalFilesAccess | undefined,
  now: () => number = Date.now) {
  // One person at one Mac: one chosen file and one file operation at a time.
  let pending: Pending | null = null;
  let busy = false;
  const measuring = new Map<string, { status: OriginalStatus }>();

  async function originalStatus(store: LocalFileStore, record: LocalFileRecord): Promise<OriginalStatus> {
    const key = await originalStatKey(record.path);
    if (key === null) return "missing";
    if (key === record.statKey) return "available";
    // Touched, or restored from a copy. Its content decides, once per state of the file. A long
    // video takes minutes to read, so the Library opens now and asks again.
    const known = JSON.stringify([record.fileId, record.path, key]);
    let found = measuring.get(known);
    if (!found) {
      const entry = found = { status: "checking" as OriginalStatus };
      measuring.set(known, entry);
      void (async () => {
        const { sha256, byteSize, statKey } = await fingerprintOriginal(record.path, new AbortController().signal);
        if (sha256 !== record.sha256 || byteSize !== record.byteSize) { entry.status = "missing"; return; }
        const latest = await store.get(record.projectId, record.fileId);
        if (latest?.path === record.path) await store.save({ ...latest, statKey });
        entry.status = "available";
      })().catch((error: unknown) => {
        // Still being written: look again. A file that can't be read at all won't get better by
        // asking, and only "missing" offers Find original.
        if (error instanceof LocalFileRefusal && error.code !== "file_changed") entry.status = "missing";
        else measuring.delete(known);
      });
    }
    return found.status;
  }
  /** The browser's view. An explicit list, so a private field cannot slip in. */
  const visible = (record: LocalFileRecord, original: OriginalStatus = "available") => ({
    fileId: record.fileId, kind: record.kind, name: record.name, byteSize: record.byteSize,
    width: record.width ?? null, height: record.height ?? null, durationMs: record.durationMs ?? null,
    frameCount: record.frameCount ?? null, addedAt: record.addedAt, researchProjectId: record.researchProjectId,
    hasPicture: record.kind !== "sound", original,
  });
  async function fields(request: Request, names: readonly string[]): Promise<Record<string, string>> {
    if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") throw invalid();
    const body: unknown = await request.json().catch(() => null);
    if (body === null || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).sort().join() !== [...names].sort().join() ||
        !Object.values(body).every((value) => typeof value === "string" && UUID.test(value))) throw invalid();
    return body as Record<string, string>;
  }
  function current(projectId: string, token: string): Pending {
    if (!pending || pending.token !== token || pending.projectId !== projectId || pending.expiresAt <= now()) throw chooseAgain();
    return pending;
  }

  async function act(match: NonNullable<ReturnType<typeof route>>, request: Request,
    { store, choose, registrar, tools }: LocalFilesConfig, { authorize, researchProjects }: LocalFilesAccess): Promise<Response> {
    const { kind, projectId, fileId } = match;
    const { signal } = request;
    if (kind === "discard") {
      const { token } = await fields(request, ["token"]);
      if (pending && pending.token === token && pending.projectId === projectId) pending = null;
      return reply(200, { discarded: true });
    }
    if (busy) throw new LocalFileRefusal("busy", 429, "Another file is being chosen or checked on this Mac. Finish that first.");
    busy = true;
    try {
      if (kind === "choose") {
        await fields(request, []);
        const picked = await choose(signal);
        // The window can stay open for minutes; access may have changed meanwhile.
        await authorize(projectId, "edit_document");
        signal.throwIfAborted();
        if (picked === null) return reply(200, { cancelled: true });
        const path = await pickedPath(picked);
        const token = randomUUID();
        pending = { token, projectId, path, expiresAt: now() + TOKEN_MS };
        return reply(200, { token, name: displayName(path) });
      }
      if (kind === "check") {
        const { token } = await fields(request, ["token"]);
        const chosen = current(projectId, token!);
        const checked = await checkLocalFile(chosen.path, tools, signal);
        await authorize(projectId, "edit_document");
        // Discarded or replaced while it was being checked.
        if (pending !== chosen) throw chooseAgain();
        chosen.checked = checked;
        chosen.expiresAt = now() + TOKEN_MS;
        const { facts } = checked;
        return reply(200, { token, name: displayName(chosen.path), kind: facts.kind, format: facts.format, byteSize: facts.byteSize,
          width: facts.width ?? null, height: facts.height ?? null, durationMs: facts.durationMs ?? null });
      }
      if (kind === "add") {
        const { token, researchProjectId } = await fields(request, ["token", "researchProjectId"]);
        const chosen = current(projectId, token!);
        const { checked } = chosen;
        if (!checked) throw chooseAgain();
        if (!(await researchProjects()).some((project) => project.id.toLowerCase() === researchProjectId)) {
          throw new LocalFileRefusal("research_forbidden", 403, "You can’t add files to this project’s Research Library.");
        }
        await registrar.requireWriter(researchProjectId!, signal);
        if (await originalStatKey(checked.path) !== checked.statKey) {
          pending = null;
          throw new LocalFileRefusal("file_changed", 409, "The file changed after it was checked. Choose it again.");
        }
        const name = displayName(chosen.path);
        const title = basename(name, extname(name)).replaceAll("/", " ").trim() || "File from this Mac";
        const { sourceId } = await registrar.register(researchProjectId!, title, checked, signal);
        await authorize(projectId, "edit_document");
        // The same content again keeps its first identity, so placed copies stay linked.
        const before = (await store.list(projectId)).find((item) => item.sha256 === checked.facts.sha256 &&
          item.byteSize === checked.facts.byteSize && item.researchProjectId === researchProjectId);
        const saved: LocalFileRecord = { schemaVersion: 1, ...checked.facts, fileId: before?.fileId ?? randomUUID(), projectId,
          researchProjectId: researchProjectId!, researchSourceId: sourceId, name, path: checked.path, statKey: checked.statKey,
          addedAt: before?.addedAt ?? new Date(now()).toISOString() };
        await store.save(saved, checked.derivatives.thumbnail);
        pending = null;
        return reply(201, { file: visible(saved), alreadyAdded: before !== undefined });
      }
      const { undo } = await fields(request, kind === "relink/undo" ? ["undo"] : []);
      const record = await store.get(projectId, fileId!);
      if (!record) throw new LocalFileRefusal("not_found", 404, "That file is no longer in the Library.");
      // Undo swaps back to the place before, so undoing an Undo is its Redo. No file is touched.
      const { path: oldPath, statKey, name } = record;
      const previous = { undo: randomUUID(), path: oldPath, statKey, name };
      if (undo !== undefined) {
        if (record.previous?.undo !== undo) {
          throw new LocalFileRefusal("undo_expired", 409, "That can’t be undone any more. Nothing changed.");
        }
        const { path, statKey, name } = record.previous;
        const restored = { ...record, path, statKey, name, previous };
        await store.save(restored);
        return reply(200, { file: visible(restored, await originalStatus(store, restored)), undo: previous.undo });
      }
      const picked = await choose(signal);
      if (picked === null) return reply(200, { cancelled: true });
      const path = await pickedPath(picked);
      const found = await fingerprintOriginal(path, signal);
      // The #945 rule: content alone decides; a matching name proves nothing.
      if (found.sha256 !== record.sha256 || found.byteSize !== record.byteSize) {
        throw new LocalFileRefusal("content_mismatch", 409, LOCAL_FILE_RELINK_MESSAGES.content_mismatch);
      }
      await authorize(projectId, "edit_document");
      const relinked = { ...record, path, statKey: found.statKey, name: displayName(path), previous };
      await store.save(relinked);
      return reply(200, { file: visible(relinked), undo: previous.undo });
    } finally { busy = false; }
  }

  /** `path` is the part after /authoring. The caller has already checked origin and browser session. */
  return async (request: Request, path: string): Promise<Response> => {
    const match = route(path, request.method);
    if (!match) return reply(404, { error: "not_found" });
    // Switched off is an ordinary answer to the Library's question, and a refusal of anything else.
    if (!config || !access) {
      return match.kind === "list" ? reply(200, { available: false }) :
        reply(503, { error: "local_files_unavailable", message: "Files from this Mac aren’t available here." });
    }
    try {
      const { kind, projectId, fileId } = match;
      const reads = kind === "list" || kind === "thumbnail";
      await access.authorize(projectId, reads ? "view_document" : "edit_document");
      if (kind === "list") {
        const records = await config.store.list(projectId);
        const files = await Promise.all(records.map(async (record) => visible(record, await originalStatus(config.store, record))));
        return reply(200, { available: true, files });
      }
      if (kind === "thumbnail") {
        const bytes = await config.store.thumbnail(projectId, fileId!);
        if (!bytes) return reply(404, { error: "not_found" });
        const type = bytes[0] === 0xff ? "image/jpeg" : "image/png";
        return new Response(new Uint8Array(bytes), { headers: { ...HEADERS, "Content-Type": type } });
      }
      return await act(match, request, config, access);
    } catch (error) {
      if (error instanceof ProjectAuthError) {
        return reply(error.status, { error: error.code, message: error.code === "script_locked" ?
          "The script is locked. You can read and comment." : "You need to be an Editor or Producer to do this." });
      }
      if (error instanceof LocalFileRefusal) return reply(error.status, { error: error.code, message: error.message });
      // Anything else can carry a private path.
      return reply(503, { error: "local_files_unavailable", message: "The file couldn’t be handled on this Mac. Nothing was added." });
    }
  };
}

/** Only on a Mac, and only with Research connected: the two share one Library. */
export function localFilesFromEnvironment(env: NodeJS.ProcessEnv, identityFile: string, databaseName: string,
  protectedRoots: readonly string[], platform: NodeJS.Platform = process.platform): LocalFilesConfig | undefined {
  if (platform !== "darwin" || !env.VERA_RESEARCH_BEARER || !/^vera_stt_qa_[a-z0-9_]+$/u.test(databaseName)) return undefined;
  try {
    const root = join(dirname(realpathSync(identityFile)), "local-files-" + databaseName);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    return {
      store: new LocalFileStore(root, protectedRoots), choose: chooseFileOnMac,
      registrar: createLocalFileRegistrar({ bearer: env.VERA_RESEARCH_BEARER,
        ...(env.VERA_RESEARCH_URL === undefined ? {} : { url: env.VERA_RESEARCH_URL }) }),
      tools: { ffmpeg: env.FFMPEG_PATH?.trim() || "ffmpeg", ffprobe: env.FFPROBE_PATH?.trim() || "ffprobe" },
    };
  } catch {
    // Writing must still start when this folder or Research address is unusable.
    return undefined;
  }
}
