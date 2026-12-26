import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, realpath, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AuthoringProjectSettingsV2 } from "@vera/contracts/v2";
import { ProjectAuthError, type ProjectAuthorizationService, type SuiteIdentityPort } from "@vera/project-authorization";
import { ProjectDocumentError, type ProjectDocumentService } from "@vera/project-documents";
import jpeg from "jpeg-js";
import { decodeCountdownPng } from "./countdown-sequence.js";

const ID = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const PATH = new RegExp("^/projects/(" + ID + ")/presenter-image(?:/(" + ID + "))?$", "u");
export const PRESENTER_IMAGE_HEADERS = ["x-vera-image-name", "x-vera-settings-revision"] as const;
export const MAX_PRESENTER_IMAGE_BYTES = 8 * 1024 * 1024;
type Still = NonNullable<AuthoringProjectSettingsV2["presenterStill"]>;

export function presenterImageRoute(path: string, method: string | undefined) {
  const match = PATH.exec(path);
  if (!match) return null;
  const [, projectId, artifactId] = match;
  if (method === (artifactId ? "GET" : "POST")) return { projectId: projectId!, artifactId };
  return null;
}

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const errorReply = (status: number, error: string) => Response.json({ error }, { status, headers });
const hash = (bytes: Buffer) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const imageType = { png: "image/png", jpg: "image/jpeg" } as const;
const locator = (id: string, ext: keyof typeof imageType) => "presenter-images/" + id + "." + ext;

async function preview(root: string, projectId: string, artifactId: string, still: Still | undefined) {
  if (still?.artifactId !== artifactId) return errorReply(404, "image_unavailable");
  const ext = still.projectRelativeLocator === locator(artifactId, "png") ? "png" : "jpg";
  const file = join(root, projectId, locator(artifactId, ext));
  if (still.projectRelativeLocator !== locator(artifactId, ext) || await realpath(file).catch(() => null) !== file) {
    return errorReply(404, "image_unavailable");
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_PRESENTER_IMAGE_BYTES) return errorReply(404, "image_unavailable");
    const bytes = await handle.readFile();
    if (hash(bytes) !== still.contentHash) return errorReply(404, "image_unavailable");
    return new Response(new Uint8Array(bytes), { headers: { ...headers, "Content-Type": imageType[ext] } });
  } finally {
    await handle.close();
  }
}

/** Uses the same verified, private project asset root as countdown artwork. */
export function createPresenterImageHandler(auth: ProjectAuthorizationService, identity: SuiteIdentityPort,
  documents: Pick<ProjectDocumentService, "getSettings" | "patchSetting">, root: string) {
  return async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/v1/")) return undefined;
    const match = presenterImageRoute(url.pathname.slice(3), request.method);
    if (!match) return undefined;
    if (url.search) return errorReply(400, "invalid_request");
    const { projectId, artifactId } = match;
    try {
      const principal = await auth.authenticateRequest(request, identity);
      if (artifactId) {
        const view = await documents.getSettings(projectId, principal);
        return await preview(root, projectId, artifactId, view.settings?.presenterStill);
      }
      await auth.authorizeRequest(projectId, principal, "manage_settings");
      const mime = request.headers.get("content-type");
      const ext = mime === imageType.png ? "png" : mime === imageType.jpg ? "jpg" : undefined;
      if (!ext) return errorReply(415, "invalid_image_type");

      const [nameHeader, revisionHeader] = PRESENTER_IMAGE_HEADERS;
      const rawRevision = request.headers.get(revisionHeader);
      const baseSettingsRevision = Number(rawRevision);
      let originalFilename: string;
      try { originalFilename = decodeURIComponent(request.headers.get(nameHeader) ?? ""); }
      catch { return errorReply(400, "invalid_request"); }
      if (!rawRevision || !/^(0|[1-9][0-9]*)$/u.test(rawRevision) || !Number.isSafeInteger(baseSettingsRevision) ||
          !originalFilename || originalFilename.length > 255 || originalFilename.includes("/") ||
          originalFilename.includes("\\") || Array.from(originalFilename).some(char => char.charCodeAt(0) < 32)) {
        return errorReply(400, "invalid_request");
      }

      const bytes = Buffer.from(await request.arrayBuffer());
      if (bytes.length > MAX_PRESENTER_IMAGE_BYTES) return errorReply(413, "request_too_large");
      let width: number, height: number;
      try {
        ({ width, height } = ext === "png" ? decodeCountdownPng(bytes) : jpeg.decode(bytes, {
          useTArray: true, tolerantDecoding: false, maxResolutionInMP: 16, maxMemoryUsageInMB: 128,
        }));
        if (!width || !height) return errorReply(422, "invalid_image");
      } catch { return errorReply(422, "invalid_image"); }

      const id = randomUUID();
      const projectRelativeLocator = locator(id, ext);
      const directory = join(root, projectId, "presenter-images");
      await mkdir(directory, { recursive: true, mode: 0o700 });
      if (await realpath(directory) !== directory) return errorReply(503, "image_unavailable");
      const file = join(root, projectId, projectRelativeLocator);
      const presenterStill: Still = { artifactId: id, mediaReferenceId: id, artifactVersion: 1,
        contentHash: hash(bytes), width, height, projectRelativeLocator,
        provenance: { origin: "local_import", originalFilename } };
      // Publish the bytes before the settings can refer to them. Each replacement has its
      // own immutable name, so a refusal or a concurrent save cannot replace earlier bytes.
      await writeFile(file, bytes, { mode: 0o600, flag: "wx", flush: true });
      try {
        const receipt = await documents.patchSetting(projectId, principal, {
          clientMutationId: id, baseSettingsRevision, setting: "presenterImage", value: { presenterStill },
        });
        return Response.json(receipt, { headers });
      } catch (error) {
        // An uncertain commit may already point here. Only remove this upload on a definite refusal.
        if ((error instanceof ProjectDocumentError || error instanceof ProjectAuthError) && error.status < 500) {
          await unlink(file).catch(() => undefined);
        }
        throw error;
      }
    } catch (error) {
      if (error instanceof ProjectDocumentError || error instanceof ProjectAuthError) {
        return errorReply(error.status, error.code);
      }
      return errorReply(503, "image_unavailable");
    }
  };
}
