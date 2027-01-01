import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, realpath, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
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
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");
const jpegSignature = Buffer.from("ffd8ff", "hex");
const FOLDER = "presenter-images";

function jpegSwapsAxes(exif: unknown): boolean {
  // jpeg-js 0.4.4 removes the first five bytes of the Exif identifier,
  // leaving one NUL before the TIFF header.
  if (!(exif instanceof Uint8Array) || exif.length < 9 || exif[0] !== 0) return false;
  const tiff = new DataView(exif.buffer, exif.byteOffset + 1, exif.byteLength - 1);
  const order = tiff.getUint16(0);
  if (order !== 0x4949 && order !== 0x4d4d) return false;
  const littleEndian = order === 0x4949;
  if (tiff.getUint16(2, littleEndian) !== 42) return false;
  const ifd = tiff.getUint32(4, littleEndian);
  if (ifd < 8 || ifd + 2 > tiff.byteLength) return false;
  const entries = tiff.getUint16(ifd, littleEndian);
  const end = ifd + 2 + entries * 12;
  if (end > tiff.byteLength) return false;
  for (let entry = ifd + 2; entry < end; entry += 12) {
    if (tiff.getUint16(entry, littleEndian) !== 0x0112) continue;
    // Orientation is a single TIFF SHORT stored inline in the directory entry.
    if (tiff.getUint16(entry + 2, littleEndian) !== 3 || tiff.getUint32(entry + 4, littleEndian) !== 1) return false;
    const orientation = tiff.getUint16(entry + 8, littleEndian);
    return orientation >= 5 && orientation <= 8;
  }
  return false;
}

async function preview(root: string, projectId: string, artifactId: string, still: Still | undefined) {
  if (still?.artifactId !== artifactId) return errorReply(404, "image_unavailable");
  return await serveProjectImage(root, projectId, still);
}

/** One saved picture under the private asset root, only while its bytes still match. */
export async function serveProjectImage(root: string, projectId: string,
  still: Pick<Still, "projectRelativeLocator" | "contentHash">): Promise<Response> {
  const savedPath = still.projectRelativeLocator;
  if (isAbsolute(savedPath) || savedPath.includes("\\") ||
      savedPath.split("/").some(part => part === "" || part === "." || part === "..")) {
    return errorReply(404, "image_unavailable");
  }
  const file = join(root, projectId, savedPath);
  if (await realpath(file).catch(() => null) !== file) return errorReply(404, "image_unavailable");
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_PRESENTER_IMAGE_BYTES) return errorReply(404, "image_unavailable");
    const bytes = await handle.readFile();
    const mime = bytes.subarray(0, 8).equals(pngSignature) ? imageType.png :
      bytes.subarray(0, 3).equals(jpegSignature) ? imageType.jpg : undefined;
    if (!mime || bytes.length > MAX_PRESENTER_IMAGE_BYTES || hash(bytes) !== still.contentHash) {
      return errorReply(404, "image_unavailable");
    }
    return new Response(new Uint8Array(bytes), { headers: { ...headers, "Content-Type": mime } });
  } finally {
    await handle.close();
  }
}

/** The picture's name, size and exact bytes from one upload, or the reply that refuses it. */
export async function readProjectImage(request: Request, folder: string): Promise<{ still: Still; bytes: Buffer } | Response> {
  const mime = request.headers.get("content-type");
  const ext = mime === imageType.png ? "png" : mime === imageType.jpg ? "jpg" : undefined;
  if (!ext) return errorReply(415, "invalid_image_type");
  let originalFilename: string;
  try { originalFilename = decodeURIComponent(request.headers.get(PRESENTER_IMAGE_HEADERS[0]) ?? ""); }
  catch { return errorReply(400, "invalid_request"); }
  if (!originalFilename || originalFilename.length > 255 || originalFilename.includes("/") ||
      originalFilename.includes("\\") || Array.from(originalFilename).some(char => char.charCodeAt(0) < 32)) {
    return errorReply(400, "invalid_request");
  }
  const bytes = Buffer.from(await request.arrayBuffer());
  if (bytes.length > MAX_PRESENTER_IMAGE_BYTES) return errorReply(413, "request_too_large");
  let width: number, height: number;
  try {
    if (ext === "png") {
      ({ width, height } = decodeCountdownPng(bytes));
    } else {
      // Match saved-page-picture's decoder budget so full-resolution 4:4:4
      // photos can decode within the same 16-megapixel image limit.
      const decoded = jpeg.decode(bytes, {
        useTArray: true, tolerantDecoding: false, maxResolutionInMP: 16, maxMemoryUsageInMB: 512,
      });
      ({ width, height } = decoded);
      // The browser applies Exif when displaying the retained original bytes.
      if ("exifBuffer" in decoded && jpegSwapsAxes(decoded.exifBuffer)) [width, height] = [height, width];
    }
    if (!width || !height) return errorReply(422, "invalid_image");
  } catch { return errorReply(422, "invalid_image"); }
  const id = randomUUID();
  return { bytes, still: { artifactId: id, mediaReferenceId: id, artifactVersion: 1, contentHash: hash(bytes), width, height,
    projectRelativeLocator: folder + "/" + id + "." + ext, provenance: { origin: "local_import", originalFilename } } };
}

/** Publish the bytes under their own immutable name before anything can refer to them. */
export async function storeProjectImage(root: string, projectId: string, folder: string, still: Still, bytes: Buffer): Promise<string | null> {
  const directory = join(root, projectId, folder);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (await realpath(directory) !== directory) return null;
  const file = join(root, projectId, still.projectRelativeLocator);
  await writeFile(file, bytes, { mode: 0o600, flag: "wx", flush: true });
  return file;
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
      const read = await readProjectImage(request, FOLDER);
      if (read instanceof Response) return read;
      const rawRevision = request.headers.get(PRESENTER_IMAGE_HEADERS[1]);
      const baseSettingsRevision = Number(rawRevision);
      if (!rawRevision || !/^(0|[1-9][0-9]*)$/u.test(rawRevision) || !Number.isSafeInteger(baseSettingsRevision)) {
        return errorReply(400, "invalid_request");
      }
      const { still: presenterStill, bytes } = read;
      const id = presenterStill.artifactId;
      // Each replacement has its own immutable name, so a refusal or a concurrent save cannot replace earlier bytes.
      const file = await storeProjectImage(root, projectId, FOLDER, presenterStill, bytes);
      if (!file) return errorReply(503, "image_unavailable");
      try {
        const receipt = await documents.patchSetting(projectId, principal, {
          clientMutationId: id, baseSettingsRevision, setting: "presenterImage", value: { presenterStill },
        }, { retainPresenterFraming: true });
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
