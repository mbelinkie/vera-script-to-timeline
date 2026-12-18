import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Page } from "playwright";
import { PNG } from "pngjs";

import { sha256 } from "../../src/crypto.js";
import { CaptureDenied, type DnsResolver, type PinnedTransport } from "../../src/policy.js";
import { YOUTUBE_WATCH_CAPTURE_PROFILE } from "../../src/profile.js";
import type { CaptureRequestLogEntry } from "../../src/worker.js";
import {
  YOUTUBE_WATCH_SELECTORS,
  youTubeWatchAdapter,
  type YouTubeWatchBounds,
} from "../../src/youtube-watch.js";
import { captureViewport } from "./capture-viewport.js";

/** One outbound connection, including the redirects before the browser opens. */
interface NetworkLogEntry {
  readonly method: string;
  readonly host: string;
  readonly path: string;
  /** The size limit this request had; `response_too_large` means it was exceeded. */
  readonly maxBytes: number;
  status: number | null;
  bytes: number | null;
  error: string | null;
}

/**
 * The folder for the next approved live run. After the first (#1032) the Producer
 * approved five, then two more on Dec 11 to try a larger zoom: live-check-2 to
 * live-check-8. It is one past the highest that exists, so removing an earlier
 * folder does not allow another run.
 */
export function nextLiveCheckDirectory(root: string): string {
  const folder = (run: number) => join(root, `live-check-${run}`);
  let next = 9;
  while (next > 2 && !existsSync(folder(next - 1))) next -= 1;
  if (next > 8) {
    throw new Error(`No approved live checks remain: ${folder(8)} exists.`);
  }
  return folder(next);
}

/** What was on the page, so a failed run still says how far it got. */
async function probePage(page: Page) {
  return await page.evaluate((selectors) =>
    Object.fromEntries(Object.entries(selectors).map(([name, selector]) => {
      const matches = [...document.querySelectorAll(selector)];
      const first = matches[0];
      const rect = first?.getBoundingClientRect();
      return [name, {
        count: matches.length,
        visible: first?.checkVisibility() ?? false,
        // Output pixels, like a successful capture's bounds.
        bounds: rect && rect.width > 0 && rect.height > 0
          ? {
              x: Math.floor((rect.left + window.scrollX) * window.devicePixelRatio),
              y: Math.floor((rect.top + window.scrollY) * window.devicePixelRatio),
              width: Math.ceil(rect.width * window.devicePixelRatio),
              height: Math.ceil(rect.height * window.devicePixelRatio),
            }
          : null,
      }];
    })),
  {
    ...YOUTUBE_WATCH_SELECTORS,
    app: "ytd-app",
    watchMetadata: "ytd-watch-metadata",
    commentsContinuation: "ytd-comments#comments ytd-continuation-item-renderer",
  });
}

/**
 * One signed-out watch-page capture that writes its evidence whether or not it
 * succeeds. It refuses an output directory that already exists, so a completed
 * run is never repeated or overwritten by accident.
 */
export async function runYouTubeWatchCheck(options: {
  readonly url: string;
  readonly videoId: string;
  readonly resolver: DnsResolver;
  readonly transport: PinnedTransport;
  readonly outputDirectory: string;
}) {
  const { url, videoId, resolver, transport, outputDirectory } = options;
  await mkdir(dirname(outputDirectory), { recursive: true });
  await mkdir(outputDirectory);

  const startedAt = new Date().toISOString();
  const requests: CaptureRequestLogEntry[] = [];
  const network: NetworkLogEntry[] = [];
  const loggingTransport: PinnedTransport = {
    request: async (request) => {
      const entry: NetworkLogEntry = {
        method: request.method,
        host: request.url.hostname,
        path: request.url.pathname,
        maxBytes: request.maxBytes,
        status: null,
        bytes: null,
        error: null,
      };
      network.push(entry);
      try {
        const response = await transport.request(request);
        entry.status = response.status;
        entry.bytes = response.body.byteLength;
        return response;
      } catch (error) {
        entry.error = error instanceof CaptureDenied ? error.code : "transport_error";
        throw error;
      }
    },
  };

  let bounds: YouTubeWatchBounds | null = null;
  let snapshot: Buffer | null = null;
  let elements: Awaited<ReturnType<typeof probePage>> | null = null;
  const observe = async (page: Page) => {
    // Best effort: the attempt deadline may already have closed the browser.
    elements = await probePage(page).catch(() => elements);
    snapshot = await page.screenshot({ type: "png" }).catch(() => snapshot);
  };
  const adapter = youTubeWatchAdapter(videoId, (found) => { bounds = found; });

  let capture: Awaited<ReturnType<typeof captureViewport>> | null = null;
  let resultCode = "captured";
  let message: string | null = null;
  try {
    capture = await captureViewport(url, YOUTUBE_WATCH_CAPTURE_PROFILE, resolver, loggingTransport, {
      ...adapter,
      onRequest: (entry) => requests.push(entry),
      onFailure: async (page) => { if (!snapshot) await observe(page); },
      prepareViewport: async (page) => {
        // Kept in case the deadline ends the attempt during the steps below.
        await observe(page);
        try {
          await adapter.prepareViewport(page);
        } finally {
          await observe(page);
        }
      },
    });
  } catch (error) {
    resultCode = error instanceof CaptureDenied ? error.code : "unexpected_error";
    message = error instanceof CaptureDenied
      ? error.safeMessage
      : String(error).split("\n")[0]!.replace(/\?\S*/gu, "");
  }

  // Only a successful capture is the selected image. A snapshot is evidence.
  const raster: Buffer | null = capture?.raster ?? snapshot;
  let image = null;
  if (raster) {
    const file = capture ? "capture.png" : "failure-snapshot.png";
    await writeFile(join(outputDirectory, file), raster, { flag: "wx" });
    const { width, height } = PNG.sync.read(raster);
    const stored = await readFile(join(outputDirectory, file));
    image = {
      file,
      width,
      height,
      byteLength: raster.byteLength,
      sha256: sha256(raster),
      storedBytesMatch: sha256(stored) === sha256(raster),
    };
  }
  const found = elements as Awaited<ReturnType<typeof probePage>> | null;
  const result = {
    schemaVersion: "youtube-watch-check/v1",
    startedAt,
    requestedUrl: url,
    resultCode,
    message,
    // On success these are output coordinates. On failure, whatever was found.
    bounds: capture && bounds ? bounds : {
      viewCount: found?.viewCount?.bounds ?? null,
      description: found?.description?.bounds ?? null,
      topComment: found?.commentThread?.bounds ?? null,
    },
    image,
    receipt: capture?.receipt ?? null,
    elements: found,
    requestCounts: {
      allowed: requests.filter(({ outcome }) => outcome === "allowed").length,
      blocked: requests.filter(({ outcome }) => outcome === "blocked").length,
      pending: requests.filter(({ outcome }) => outcome === "pending").length,
    },
  };
  await writeFile(join(outputDirectory, "requests.json"),
    `${JSON.stringify({ browser: requests, network }, null, 2)}\n`, { flag: "wx" });
  await writeFile(join(outputDirectory, "result.json"),
    `${JSON.stringify(result, null, 2)}\n`, { flag: "wx" });
  return { result, requests, network };
}
