/** Keep one exact saved page in the project, so its Builds stay offline and do
 * not change when the page is saved again (#2141). */
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, rename, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { DraftOccurrenceReference, PrincipalRef } from "@vera/contracts";
import type { createResearchClient } from "@vera/contracts/research-clip-client";
import { readSavedPagePin, SAVED_PAGE_LIMITS, verifySavedPage, verifySavedPageStrip, verifySavedPageWords,
  type SavedPage, type SavedPagePinV1, type SavedPageText } from "@vera/contracts/saved-page";
import { canonicalJson, sha256 } from "./crypto.js";

export type SavedPageReadPort = Pick<ReturnType<typeof createResearchClient>, "exactSavedPage" | "exactSavedPageWords" | "exactSavedPageStrip">;
export interface SavedPageAttachmentOptions {
  readonly projectRoot: string;
  readonly projectId: string;
  readonly reference: DraftOccurrenceReference;
  readonly principal: PrincipalRef;
  readonly pin: SavedPagePinV1;
  readonly mode: "online" | "offline";
  /** The trusted host checks the script's edit access and current Research
   * access, or its own offline policy. A kept copy is never an access grant. */
  readonly authorize: (this: void, principal: PrincipalRef, reference: DraftOccurrenceReference, pin: SavedPagePinV1,
    mode: "online" | "offline") => Promise<void>;
  readonly client?: SavedPageReadPort;
  readonly signal?: AbortSignal;
}
export interface AttachedSavedPage {
  readonly page: SavedPage;
  readonly text: SavedPageText;
  readonly directory: string;
  readonly reused: boolean;
  readonly readStrip: (index: number) => Promise<Buffer>;
}

async function folder(path: string, create: boolean): Promise<boolean> {
  if (create) await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
  try {
    if (!(await lstat(path)).isDirectory()) throw new Error("Unsafe saved page folder.");
    return true;
  } catch (error) {
    if (!create && (error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
async function readFile(path: string, maximum: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const { size } = await file.stat();
    if (!(await file.stat()).isFile() || size < 1 || size > maximum) throw new Error("Invalid saved page file.");
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    for (let read; offset < bytes.length; offset += read) {
      read = (await file.read(bytes, offset, bytes.length - offset, offset)).bytesRead;
      if (!read) break;
    }
    if (offset !== size) throw new Error("A saved page file changed while reading.");
    return bytes.subarray(0, size);
  } finally { await file.close(); }
}
async function writeFile(path: string, bytes: Buffer | string): Promise<void> {
  const file = await open(path, "wx", 0o600);
  try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
}
async function sync(path: string): Promise<void> {
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await directory.sync(); } finally { await directory.close(); }
}
const stripName = (index: number) => `strip-${String(index).padStart(2, "0")}`;

/** Online, Research must still answer for this exact page even when a copy is
 * kept. Its refusal never falls back to the copy. */
export async function attachSavedPage(options: SavedPageAttachmentOptions): Promise<AttachedSavedPage> {
  const { projectRoot, projectId, mode, authorize, client, signal } = options;
  const reference = structuredClone(options.reference), principal = structuredClone(options.principal), pin = readSavedPagePin(options.pin);
  if (!isAbsolute(projectRoot) || reference.projectId !== projectId || (mode !== "online" && mode !== "offline"))
    throw new Error("Invalid saved page destination.");
  const check = async () => {
    signal?.throwIfAborted();
    await authorize(structuredClone(principal), structuredClone(reference), readSavedPagePin(pin), mode);
    signal?.throwIfAborted();
  };
  await check();
  const media = join(projectRoot, "Media"), root = join(media, "Pinned Saved Pages");
  const directory = join(root, sha256(canonicalJson([projectId, pin])).slice(7));
  const readStrip = (page: SavedPage, from = directory) => async (index: number) => {
    const strip = page.strips[index];
    if (!strip) throw new Error("The saved page has no such strip.");
    const bytes = await readFile(join(from, stripName(index)), strip.byteCount);
    verifySavedPageStrip(bytes, page, index);
    return bytes;
  };
  /** Every byte is checked again, each time. */
  const kept = async (from = directory): Promise<Pick<AttachedSavedPage, "page" | "text"> | null> => {
    for (const path of [media, root, from]) if (!await folder(path, false)) return null;
    const page = verifySavedPage(JSON.parse((await readFile(join(from, "page.json"), SAVED_PAGE_LIMITS.detailsBytes)).toString("utf8")), pin);
    const text = verifySavedPageWords(await readFile(join(from, "words.json"), page.words.byteCount), page);
    const read = readStrip(page, from);
    for (const { index } of page.strips) { signal?.throwIfAborted(); await read(index); }
    return { page, text };
  };
  const answer = async (reused: boolean): Promise<AttachedSavedPage> => {
    const found = await kept();
    if (!found) throw new Error("This saved page isn't kept in the project. Reconnect to Research and prepare it again.");
    await check();
    return { ...found, directory, reused, readStrip: readStrip(found.page) };
  };
  if (mode === "offline") return answer(true);
  if (!client) throw new Error("Research is unavailable for this saved page.");
  await client.exactSavedPage(pin, signal);
  if (await folder(media, false) && await folder(root, false) && await folder(directory, false)) return answer(true);
  await folder(media, true); await folder(root, true);
  const staging = await mkdtemp(join(root, ".staging-"));
  try {
    const { page, bytes } = await client.exactSavedPageWords(pin, signal);
    await writeFile(join(staging, "page.json"), JSON.stringify(page));
    await writeFile(join(staging, "words.json"), bytes);
    for (const { index } of page.strips) await writeFile(join(staging, stripName(index)), (await client.exactSavedPageStrip(pin, index, signal)).bytes);
    if (!await kept(staging)) throw new Error("The saved page could not be kept.");
    await sync(staging);
    await check(); // the last access check before the page becomes visible
    let reused = false;
    try { await rename(staging, directory); }
    catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      reused = true; // another run kept the same page first
    }
    await sync(root);
    return await answer(reused);
  } finally { await rm(staging, { recursive: true, force: true }); }
}
