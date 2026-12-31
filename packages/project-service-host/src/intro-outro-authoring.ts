// #2558: the show's intro and outro. They belong to the show, not to VERA, so nothing about them is
// in this repository: one private file beside the projects' own pictures names every version, and
// scripts/set-up-intro-outro.mjs puts it there by hand. A missing file means no show is set up.
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { ProjectAuthError, type ProjectAuthorizationService, type SuiteIdentityPort } from "@vera/project-authorization";
import { readProjectImage, serveProjectImage, storeProjectImage } from "./presenter-image-authoring.js";

const ID = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const VERSIONS = new RegExp("^/projects/(" + ID + ")/intro-outro$", "u");
const SHOW_PICTURE = new RegExp("^/projects/(" + ID + ")/intro-outro/([a-z0-9]+(?:-[a-z0-9]+)*)/(bubble|second|closing)$", "u");
const PICTURE = new RegExp("^/projects/(" + ID + ")/intro-picture(?:/(" + ID + "))?$", "u");
/** Not a project ID, so it can't meet a project's own folder. */
export const INTRO_OUTRO_FOLDER = "intro-outro";
export const INTRO_OUTRO_FILE = "versions.json";
const PICTURES = "intro-pictures";

type Picture = { file: string; sha256: string };
/** One complete, named intro and outro: everything a redesign replaces together. Times are seconds. */
export interface IntroOutroVersion {
  id: string;
  name: string;
  intro: {
    seconds: number; musicLeadSeconds: number; musicSeconds: number;
    /** The title's own picture place, in percent of the frame, at Size 100%. */
    bubble: Picture & { left: number; top: number; width: number };
    second: Picture;
  };
  outro: { musicSeconds: number; hitSeconds: number; startSeconds: number; closing: Picture };
  /** For the Resolve build (#2559): animation and music files with their hashes. Never sent to a browser. */
  resolve?: unknown;
}
interface Show { current: string; versions: IntroOutroVersion[] }

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const seconds = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 && value < 3600;
const picture = (value: unknown): boolean => object(value) && typeof value.file === "string" && /^[a-z0-9][a-z0-9._-]*\.(?:png|jpg)$/iu.test(value.file) &&
  typeof value.sha256 === "string" && /^sha256:[0-9a-f]{64}$/u.test(value.sha256);

/** Null unless every version is complete: a half-written file must not half-work. */
export function readIntroOutroShow(value: unknown): Show | null {
  if (!object(value) || !Array.isArray(value.versions)) return null;
  const versions = value.versions as unknown[];
  const ids = new Set<unknown>();
  for (const version of versions) {
    if (!object(version) || typeof version.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(version.id) || ids.has(version.id) ||
        typeof version.name !== "string" || !version.name || version.name.length > 200 || !object(version.intro) || !object(version.outro)) return null;
    ids.add(version.id);
    const { intro, outro } = version;
    if (![intro.seconds, intro.musicLeadSeconds, intro.musicSeconds, outro.musicSeconds, outro.hitSeconds, outro.startSeconds].every(seconds) ||
        !object(intro.bubble) || !picture(intro.bubble) || !picture(intro.second) || !picture(outro.closing) ||
        ![intro.bubble.left, intro.bubble.top, intro.bubble.width].every(at => typeof at === "number" && at >= 0 && at <= 100)) return null;
  }
  return ids.has(value.current) ? { current: value.current as string, versions: versions as IntroOutroVersion[] } : null;
}

export function introOutroRoute(path: string, method: string | undefined) {
  const picturePath = PICTURE.exec(path);
  if (picturePath) return method === (picturePath[2] ? "GET" : "POST") ? { projectId: picturePath[1]!, pictureId: picturePath[2], upload: !picturePath[2] } : null;
  if (method !== "GET") return null;
  const show = SHOW_PICTURE.exec(path);
  if (show) return { projectId: show[1]!, version: show[2]!, name: show[3] as "bubble" | "second" | "closing" };
  const versions = VERSIONS.exec(path);
  return versions ? { projectId: versions[1]! } : null;
}

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const reply = (status: number, error: string) => Response.json({ error }, { status, headers });

export function createIntroOutroHandler(auth: ProjectAuthorizationService, identity: SuiteIdentityPort, root: string) {
  // Read each time: setting up or replacing a version needs no restart.
  const show = async () => {
    try { return readIntroOutroShow(JSON.parse(await readFile(join(root, INTRO_OUTRO_FOLDER, INTRO_OUTRO_FILE), "utf8"))); }
    catch { return null; }
  };
  return async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/v1/")) return undefined;
    const route = introOutroRoute(url.pathname.slice(3), request.method);
    if (!route) return undefined;
    if (url.search) return reply(400, "invalid_request");
    try {
      const principal = await auth.authenticateRequest(request, identity);
      // The picture alone changes no script. Putting it in the bubble is a separate script edit.
      await auth.authorizeRequest(route.projectId, principal, route.upload ? "work_beside_script" : "view_document");
      if (route.upload) {
        const read = await readProjectImage(request, PICTURES);
        if (read instanceof Response) return read;
        if (!await storeProjectImage(root, route.projectId, PICTURES, read.still, read.bytes)) return reply(503, "image_unavailable");
        return Response.json({ picture: read.still }, { headers });
      }
      if (route.pictureId) {
        // The random ID is the only name a script holds. Its bytes never change once written.
        for (const ext of ["png", "jpg"]) {
          const projectRelativeLocator = `${PICTURES}/${route.pictureId}.${ext}`;
          const file = join(root, route.projectId, projectRelativeLocator);
          if (await realpath(file).catch(() => null) !== file) continue;
          const contentHash = "sha256:" + createHash("sha256").update(await readFile(file)).digest("hex");
          return await serveProjectImage(root, route.projectId, { projectRelativeLocator, contentHash });
        }
        return reply(404, "image_unavailable");
      }
      const saved = await show();
      if (!route.version) {
        return Response.json({ current: saved?.current ?? null, versions: (saved?.versions ?? []).map(({ id, name, intro, outro }) => ({ id, name,
          intro: { seconds: intro.seconds, musicLeadSeconds: intro.musicLeadSeconds, musicSeconds: intro.musicSeconds,
            bubble: { left: intro.bubble.left, top: intro.bubble.top, width: intro.bubble.width } },
          outro: { musicSeconds: outro.musicSeconds, hitSeconds: outro.hitSeconds, startSeconds: outro.startSeconds } })) }, { headers });
      }
      const version = saved?.versions.find(item => item.id === route.version);
      if (!version) return reply(404, "image_unavailable");
      const image = route.name === "closing" ? version.outro.closing : version.intro[route.name!];
      return await serveProjectImage(root, INTRO_OUTRO_FOLDER, { projectRelativeLocator: image.file, contentHash: image.sha256 });
    } catch (error) {
      if (error instanceof ProjectAuthError) return reply(error.status, error.code);
      return reply(503, "intro_outro_unavailable");
    }
  };
}
