// The rebuilt editor on the real host with a script worth previewing (#1921). The plan, narration and saves are the
// host's own. Only the clip and photo copies are stand-ins, because making them needs the media worker and FFmpeg.
import { mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { chromium, type Page } from "playwright";
import { expect } from "vitest";
import type { NarratedVisualPayloadV2, NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { documentOf, freshIds, narration } from "../../contracts/test/support/generate-v2.js";
import type { PreviewVoice } from "../src/preview-voice.js";
import { accountFixture } from "./account-fixture.js";

export const sizes = [{ width: 1280, height: 800 }, { width: 1024, height: 768 }] as const;
export type Size = { width: number; height: number };

/** Speaks a steady tone, a quarter of a second for each word. */
export const toneVoice = (spoken: string[] = []): PreviewVoice => ({ id: "tone", speak: async (text, path) => {
  spoken.push(text);
  const samples = Math.max(1, text.split(/\s+/u).length) * 12_000, data = Buffer.alloc(44 + samples * 2);
  data.write("RIFF", 0); data.writeUInt32LE(36 + samples * 2, 4); data.write("WAVEfmt ", 8); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(48_000, 24); data.writeUInt32LE(96_000, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write("data", 36); data.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / 48_000) * 8000), 44 + i * 2);
  await writeFile(path, data);
} });

/** A plain picture that says which part of it is on screen: blue above, orange below. */
export function photoBytes(width = 960, height = 540): Buffer {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) png.data.set(y < height * 0.6 ? [64, 116, 158, 255] : [201, 133, 66, 255], (y * width + x) * 4);
  return PNG.sync.write(png);
}

export const photo = (id: () => string, name: string): NarratedVisualPayloadV2 => ({ kind: "visual", payloadId: id(), pictureKind: "image",
  source: { kind: "media_reference", mediaReferenceId: id() }, sourceUsage: null, displayName: name, audioPolicy: "mute", framingPolicy: "contain" });

const texts = ["Morning comes slowly to the harbor.", "The first ferry leaves before anyone is awake to see it.",
  "Fog sits over the channel, and the bell on the pier rings twice.", "Nobody on the dock says a word.",
  "By noon the market is full.", "The boats come back one at a time.", "Somebody counts them.", "The last one is late.",
  "The lights come on along the wall.", "In the morning it starts again."];

export interface Opened {
  h: Awaited<ReturnType<typeof accountFixture>>; page: Page; rows: NarrationBlockV2[]; errors: string[]; prepared: string[]; stop: () => Promise<void>;
}
export interface OpenOptions {
  build?: (id: () => string, rows: NarrationBlockV2[]) => ScriptDocumentV2["activeDraft"]["blocks"];
  texts?: string[]; voice?: PreviewVoice; query?: string; media?: boolean;
  /** Changes to the document's own settings. */
  document?: (document: ScriptDocumentV2) => void;
  /** Sign in as this member instead of opening as the local Editor. */
  as?: "viewer";
}

/** Opens the script as the enrolled local Editor, or as a signed-in member. */
export async function openScript(size: Size, options: OpenOptions = {}): Promise<Opened> {
  const id = freshIds(1921_000), rows = (options.texts ?? texts).map((text, index) => narration(id, text, `r${String(index).padStart(3, "0")}`));
  const first = rows[1]?.primaryVisualSequence?.slots[0];
  if (first?.kind === "content" && !options.build) first.payload = photo(id, "Ferry at dawn");
  const seed = documentOf(id, options.build?.(id, rows) ?? rows);
  options.document?.(seed);
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, !options.as, undefined, undefined, undefined,
    seed, undefined, options.voice);
  try {
    const browser = await chromium.launch({ args: ["--autoplay-policy=document-user-activation-required"] });
    const context = await browser.newContext({ viewport: size, deviceScaleFactor: process.env.VERA_PREVIEW_SHOTS ? 2 : 1 });
    const page = await context.newPage(), errors: string[] = [], prepared: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error" && /Content Security Policy/u.test(message.text())) errors.push(message.text()); });
    if (options.media !== false) await standInMedia(page, prepared);
    if (options.as) await context.addCookies([{ name: "qa_account", value: h.cookies[options.as]!.split("=")[1]!, url: h.origin }]);
    else {
      await page.goto(`${h.origin}/#launch=${h.host.authoringLaunchCode!}`);
      await page.waitForFunction(() => localStorage.getItem("vera.authoring.sessionProof")?.length === 64);
    }
    await page.goto(`${h.origin}/next/?project=${h.projectId}${options.query ?? ""}`);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    return { h, page, rows, errors, prepared, stop: async () => { try { await browser.close(); } finally { await h.stop(); } } };
  } catch (error) { await h.stop(); throw error; }
}

/** Answers the media service's documented requests (docs/script-preview-media.md) with one ready photo each. */
export async function standInMedia(page: Page, prepared: string[] = []): Promise<void> {
  const bytes = photoBytes();
  await page.route("**/authoring/script-preview-media", async route => {
    const body = route.request().postDataJSON() as { action: string; payloadId?: string; handle?: string };
    if (body.action === "prepare") prepared.push(body.payloadId!);
    const handle = body.handle ?? body.payloadId!;
    await route.fulfill({ json: body.action === "cancel" ? { status: "cancelled" } : { handle, status: "ready", originalUrl: null, videoUrl: null, audioUrl: null,
      photoUrl: `/authoring/script-preview-media/bytes/${handle}/photo`, sourceHash: "sha256:" + "a".repeat(64) } });
  });
  await page.route("**/authoring/script-preview-media/bytes/**", route => route.fulfill({ contentType: "image/png", body: bytes }));
}

export const saved = async (h: Opened["h"]) => await h.documents.getDocument(h.projectId, h.actors.owner!);
export const toggle = (page: Page) => page.locator("#next-footer [data-preview-toggle]");
export const panel = (page: Page) => page.getByRole("region", { name: "Script preview" });
export const named = (page: Page, name: string) => panel(page).getByRole("button", { name, exact: true });
export const currentRow = (page: Page) => page.evaluate(() => [...document.querySelectorAll("[data-preview-row]")].map(row => row.getAttribute("data-z20-block")));
export const rowText = (page: Page, row: { id: string }) => page.locator(`[data-prose="${row.id}"]`);
/** Opens the panel and waits for a plan that can be played. */
export async function openPanel(page: Page): Promise<void> {
  await toggle(page).click();
  await expect.poll(() => named(page, "Play").isEnabled()).toBe(true);
}
export async function shot(page: Page, name: string, size: Size): Promise<void> {
  const directory = process.env.VERA_PREVIEW_SHOTS;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `${name}-${size.width}.png`) });
}
