import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { DraftOccurrenceReference, PrincipalRef } from "@vera/contracts";
import { readPageRevision } from "@vera/contracts/page-revision";
import { PDF_PAGE_MAX_BYTES, readResearchPdfPagePin, verifyResearchPdfPageManifest,
  type ResearchPdfPagePinV1 } from "@vera/contracts/pdf-page-representation";
import { readPinnedResearchPdfPage, verifyPinnedResearchPdfPage, type ResearchPdfInspector,
  type ResearchPdfPageRead, type ResearchPdfPageReadPort } from "./authoring-capture.js";
import { canonicalJson, sha256, type JsonValue } from "./crypto.js";

const receiptSchema = "vera.project-research-pdf-attachment.v1";
const maxReceiptBytes = 5 * 1024 * 1024;
type AccessMode = "online" | "offline";

/** A trusted host MUST enforce both the destination write/occurrence authority
 * and the current source read/retained offline policy (including revocation and
 * sign-out). The immutable cache is not itself an access grant. */
export type ResearchPdfAttachmentAuthority = (principal: PrincipalRef, reference: DraftOccurrenceReference,
  pin: ResearchPdfPagePinV1, mode: AccessMode) => Promise<void>;

export interface ResearchPdfAttachmentOptions {
  projectRoot: string;
  projectId: string;
  reference: DraftOccurrenceReference;
  principal: PrincipalRef;
  pin: ResearchPdfPagePinV1;
  mode: AccessMode;
  authorize: ResearchPdfAttachmentAuthority;
  inspect: ResearchPdfInspector;
  client?: ResearchPdfPageReadPort;
  signal?: AbortSignal;
  validateRevision?: (revision: ResearchPdfPageRead["revision"]) => void;
}

async function safeDirectory(path: string, create: boolean) {
  if (create) await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  try {
    if (!(await lstat(path)).isDirectory()) throw new Error("Unsafe Research PDF attachment directory.");
    return true;
  } catch (error) {
    if (!create && (error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function boundedFile(path: string, maximum: number): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > maximum) throw new Error("Invalid Research PDF attachment file.");
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const part = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (part.bytesRead === 0) break;
      offset += part.bytesRead;
    }
    if (offset !== stat.size) throw new Error("Research PDF attachment file changed.");
    return bytes.subarray(0, offset);
  } finally { await handle.close(); }
}

async function stageFile(path: string, data: Buffer | string) {
  const handle = await open(path, "wx", 0o600);
  try { await handle.writeFile(data); await handle.sync(); }
  finally { await handle.close(); }
}

async function syncDirectory(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); }
  finally { await handle.close(); }
}

/** Retain an exact authorized PNG + original PDF + receipt as one immutable
 * project package. Online refusal never triggers offline mode. Offline mode
 * must already have been selected by the host's existing access policy. */
export async function attachPinnedResearchPdf(options: ResearchPdfAttachmentOptions) {
  const { projectRoot, projectId, mode, authorize, inspect, client, signal, validateRevision } = options;
  const reference = structuredClone(options.reference), principal = structuredClone(options.principal);
  const pin = readResearchPdfPagePin(options.pin);
  if (!projectRoot.startsWith("/") || reference.kind !== "draft_occurrence" || reference.projectId !== projectId ||
      (mode !== "online" && mode !== "offline")) throw new Error("Invalid Research PDF destination reference.");
  const check = async () => {
    signal?.throwIfAborted();
    await authorize(structuredClone(principal), structuredClone(reference), readResearchPdfPagePin(pin), mode);
    signal?.throwIfAborted();
  };
  await check();
  const media = join(projectRoot, "Media"), root = join(media, "Pinned Research PDF Pages");
  const key = sha256(Buffer.from(canonicalJson([projectId, pin] as unknown as JsonValue))).slice(7);
  const directory = join(root, key);
  const rasterPath = join(directory, "capture.png"), pdfPath = join(directory, "original.pdf");
  const read = async (): Promise<ResearchPdfPageRead | null> => {
    if (!await safeDirectory(media, false) || !await safeDirectory(root, false) || !await safeDirectory(directory, false)) return null;
    const parsed: unknown = JSON.parse((await boundedFile(join(directory, "receipt.json"), maxReceiptBytes)).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid Research PDF attachment receipt.");
    const receipt = parsed as Record<string, unknown>;
    if (Object.keys(receipt).sort().join(",") !== "manifest,pin,projectId,revision,schema" ||
        receipt.schema !== receiptSchema || receipt.projectId !== projectId ||
        !isDeepStrictEqual(readResearchPdfPagePin(receipt.pin), pin)) throw new Error("Research PDF attachment scope changed.");
    const manifest = verifyResearchPdfPageManifest(receipt.manifest, pin);
    return verifyPinnedResearchPdfPage({ revision: readPageRevision(receipt.revision), manifest,
      bytes: await boundedFile(rasterPath, manifest.raster.byteLength),
      pdfBytes: await boundedFile(pdfPath, Math.min(manifest.pdf.byteLength, PDF_PAGE_MAX_BYTES)) }, pin, inspect);
  };
  if (mode === "offline") {
    const retained = await read();
    if (!retained) throw new Error("Exact Research PDF offline attachment is missing. Reconnect and attach the pinned page.");
    validateRevision?.(retained.revision);
    await check();
    return { ...retained, pin, rasterPath, pdfPath, reused: true };
  }
  if (!client) throw new Error("Exact Research PDF read is unavailable.");
  const verified = await readPinnedResearchPdfPage(client, pin, inspect, signal);
  validateRevision?.(verified.revision);
  const retained = await read();
  if (retained) {
    await check();
    return { ...retained, pin, rasterPath, pdfPath, reused: true };
  }
  await safeDirectory(media, true); await safeDirectory(root, true);
  const scratch = await mkdtemp(join(root, ".staging-"));
  let reused = false;
  try {
    const receipt = JSON.stringify({ schema: receiptSchema, projectId, pin, revision: verified.revision, manifest: verified.manifest });
    if (Buffer.byteLength(receipt) > maxReceiptBytes) throw new Error("Research PDF attachment receipt exceeds its limit.");
    await stageFile(join(scratch, "capture.png"), verified.bytes);
    await stageFile(join(scratch, "original.pdf"), verified.pdfBytes);
    await stageFile(join(scratch, "receipt.json"), receipt);
    await syncDirectory(scratch);
    // Last current access check before the complete package becomes visible.
    await check();
    try { await rename(scratch, directory); }
    catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      if (!await read()) throw new Error("Research PDF attachment publication conflict.", { cause: error });
      await check();
      reused = true;
    }
    await syncDirectory(root);
  } finally { await rm(scratch, { recursive: true, force: true }); }
  return { ...verified, pin, rasterPath, pdfPath, reused };
}
