import { gunzipSync } from "node:zlib";

import { errors, type Page, type Request } from "playwright";

import { CaptureDenied } from "./policy.js";
import type { CapturePageAdapter } from "./worker.js";
import { captureQualifiedPdfObservation, type PdfObservationQualification } from "./pdf-observation.js";

/*
 * The one exception to GET/HEAD (Producer decision on #1032, 2026-12-04): the
 * watch page's own request for watch-next data, which carries the comments.
 * Every other POST, including like, comment, subscribe, sign-in, upload and
 * logging endpoints, stays blocked because only this exact path is admitted.
 */
const READ_HOST = "www.youtube.com";
const READ_PATH = "/youtubei/v1/next";
/** Sent instead of the page's URL, so none of its query parameters leave. */
const READ_URL = `https://${READ_HOST}${READ_PATH}?prettyPrint=false`;
const MAX_READ_REQUESTS = 8;
const MAX_READ_BODY_BYTES = 64 * 1024;
/*
 * Larger limits for this capture only (Producer decisions on #1032, 2026-12-10).
 * YouTube's main page script is over the profile's 8 MiB response limit, and the
 * page's metadata is never built without it. Loading the whole app also needs
 * more than the profile's 32 MiB in all and 30 seconds per attempt.
 */
const MAX_SCRIPT_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
export const YOUTUBE_WATCH_ATTEMPT_MILLISECONDS = 60_000;
// The page also fetches about 90 button icons, past the profile's 128 subresources.
const MAX_SUBRESOURCE_REQUESTS = 300;
// Room above that for the page itself and its frames.
const MAX_TOTAL_REQUESTS = 320;
// Requests are handled one at a time, so the comment data waits behind the icons.
const FIRST_COMMENT_MILLISECONDS = 30_000;

/** Internal qualification admits only an exact, public watch URL. */
export function qualifiedWatchVideoId(raw: string): string | null {
  try {
    const url = new URL(raw);
    const id = url.searchParams.get("v");
    return url.origin === `https://${READ_HOST}` && url.pathname === "/watch" &&
      !url.username && !url.password && !url.hash && [...url.searchParams].length === 1 &&
      id !== null && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch { return null; }
}

function isWatchPage(url: URL, videoId: string): boolean {
  return url.origin === `https://${READ_HOST}` && url.pathname === "/watch" &&
    url.searchParams.get("v") === videoId;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The validated JSON, re-serialized so the bytes sent are the bytes checked. */
function readRequestBody(request: Request, videoId: string): Buffer | null {
  try {
    let bytes = request.postDataBuffer();
    if (!bytes || bytes.byteLength > MAX_READ_BODY_BYTES) return null;
    const encoding = request.headers()["content-encoding"];
    if (encoding === "gzip") {
      bytes = gunzipSync(bytes, { maxOutputLength: MAX_READ_BODY_BYTES });
    } else if (encoding !== undefined) {
      return null;
    }
    const body: unknown = JSON.parse(bytes.toString("utf8"));
    if (!isRecord(body) || !isRecord(body.context) || !isRecord(body.context.client)) return null;
    // Either this video, or a continuation of what its page already loaded.
    if (body.videoId !== undefined ? body.videoId !== videoId
      : typeof body.continuation !== "string" || !body.continuation) return null;
    return Buffer.from(JSON.stringify(body));
  } catch {
    return null;
  }
}

/** Admission for one capture of one video. The count is per returned function. */
export function youTubeWatchReadAdmission(
  videoId: string,
): NonNullable<CapturePageAdapter["admitPost"]> {
  let admitted = 0;
  return (request) => {
    const url = new URL(request.url());
    if (request.method() !== "POST" || request.isNavigationRequest() ||
        !["fetch", "xhr"].includes(request.resourceType()) ||
        url.protocol !== "https:" || url.hostname !== READ_HOST || url.port !== "" ||
        url.username !== "" || url.password !== "" || url.pathname !== READ_PATH) {
      return { refused: "youtube_post_endpoint_not_allowed" };
    }
    const frame = request.frame();
    if (frame.parentFrame() !== null || !isWatchPage(new URL(frame.url()), videoId)) {
      return { refused: "youtube_post_page_not_allowed" };
    }
    const body = readRequestBody(request, videoId);
    if (!body) return { refused: "youtube_post_body_not_allowed" };
    if (admitted >= MAX_READ_REQUESTS) return { refused: "youtube_post_limit" };
    admitted += 1;
    return { url: READ_URL, body };
  };
}

/** The larger limit is only for YouTube's own static scripts. */
const youTubeWatchResponseLimit: NonNullable<CapturePageAdapter["maxResponseBytes"]> =
  (request, url) =>
    request.method() === "GET" && request.resourceType() === "script" &&
      url.origin === `https://${READ_HOST}` && url.pathname.startsWith("/s/")
      ? MAX_SCRIPT_BYTES
      : undefined;

/**
 * The only way to get the read exception: it is bound to one watch page. Use it
 * with YOUTUBE_WATCH_CAPTURE_PROFILE. `onBounds` gets output-image pixels.
 */
export function youTubeWatchAdapter(
  videoId: string,
  onBounds: (bounds: YouTubeWatchBounds) => void,
  pdfQualification?: PdfObservationQualification,
): CapturePageAdapter {
  return {
    admitPost: youTubeWatchReadAdmission(videoId),
    maxResponseBytes: youTubeWatchResponseLimit,
    maxTotalBytes: MAX_TOTAL_BYTES,
    maxSubresourceRequests: MAX_SUBRESOURCE_REQUESTS,
    maxTotalRequests: MAX_TOTAL_REQUESTS,
    attemptMilliseconds: YOUTUBE_WATCH_ATTEMPT_MILLISECONDS,
    prepareViewport: async (page) => onBounds(await prepareYouTubeWatchPage(page, videoId)),
    ...(pdfQualification && {
      capturePdf: async (page: Page, raster: Buffer) => {
        await assertPublicWatchPage(page, videoId);
        return await captureQualifiedPdfObservation(page, raster, [
          selectors.player, selectors.viewCount, selectors.description, selectors.commentThread,
        ], pdfQualification);
      },
    }),
  };
}

export const YOUTUBE_WATCH_SELECTORS = {
  consent: "ytd-consent-bump-v2-lightbox, ytd-consent-bump-lightbox, form[action^='https://consent.youtube.com/']",
  signIn: "ytd-popup-container [role='dialog'] a[href*='accounts.google.com'], ytd-enforcement-message-view-model",
  // The "more" button. It shows the description is filled in; it is never clicked.
  expand: "ytd-watch-metadata #description-inline-expander #expand",
  description: "ytd-watch-metadata #description-inline-expander",
  viewCount: "ytd-watch-metadata ytd-watch-info-text #info span, ytd-watch-metadata #info-container #info span, ytd-watch-metadata #description-inline-expander #expanded #info span",
  comments: "ytd-comments#comments",
  commentThread: "ytd-comments#comments ytd-comment-thread-renderer",
  commentText: "#content-text",
  suggestions: "#related, ytd-watch-next-secondary-results-renderer",
  player: "#movie_player, #player",
};
const selectors = YOUTUBE_WATCH_SELECTORS;

interface OutputRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface YouTubeWatchBounds {
  readonly viewCount: OutputRect;
  readonly description: OutputRect;
  readonly topComment: OutputRect;
  /** Right edge of the first comment's widest line of text, or null. */
  readonly topCommentTextRight: number | null;
  /** Unlike the bounds above, logical CSS pixels, unrounded. Null when no player
   * is drawn in the picture; the page is still usable with a chosen rectangle. */
  readonly playerRect: OutputRect | null;
}

export type YouTubeWatchMeasurements = Pick<YouTubeWatchBounds, "playerRect" | "topComment" | "topCommentTextRight">;

function refusal(code: string, message: string): CaptureDenied {
  return new CaptureDenied(code, message, "response", true);
}

async function assertPublicWatchPage(page: Page, videoId: string): Promise<void> {
  const url = new URL(page.url());
  if (url.hostname === "consent.youtube.com" ||
      await page.locator(selectors.consent).first().isVisible()) {
    throw refusal("youtube_consent_required", "YouTube displayed a consent wall.");
  }
  if (url.hostname === "accounts.google.com" ||
      await page.locator(selectors.signIn).first().isVisible()) {
    throw refusal("youtube_sign_in_required", "YouTube requires sign-in for the watch page.");
  }
  if (!isWatchPage(url, videoId)) {
    throw refusal("youtube_profile_violation", "The browser left the approved YouTube watch page.");
  }
}

async function waitForVisible(
  page: Page,
  videoId: string,
  selector: string,
  code: string,
  message: string,
  { state = "visible", timeout = 5000 }: { state?: "attached" | "visible"; timeout?: number } = {},
): Promise<void> {
  try {
    await page.locator(selector).first().waitFor({ state, timeout });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    await assertPublicWatchPage(page, videoId);
    throw refusal(code, message);
  }
}

/** Pictures the page with the description closed and no suggested videos. The
 * only provider interaction is a bounded scroll, when needed, to load the first
 * comment. Measure at the origin, in output-image pixels. */
export async function prepareYouTubeWatchPage(
  page: Page,
  videoId: string,
): Promise<YouTubeWatchBounds> {
  await assertPublicWatchPage(page, videoId);
  // The page's own script has to build the metadata; the attempt deadline still applies.
  await waitForVisible(page, videoId, selectors.expand, "youtube_description_unavailable",
    "The public description did not appear.", { timeout: 10_000 });
  await assertPublicWatchPage(page, videoId);
  // Only changes what is drawn. In the one-column layout the comments move up.
  await page.evaluate((suggestions) => {
    for (const element of document.querySelectorAll<HTMLElement>(suggestions)) {
      element.style.setProperty("display", "none", "important");
    }
  }, selectors.suggestions);

  const topComment = page.locator(selectors.commentThread).first();
  const commentText = topComment.locator(selectors.commentText).first();
  if (!await commentText.isVisible()) {
    // Before its data arrives the section can be empty and have no height.
    await waitForVisible(page, videoId, selectors.comments, "youtube_top_comment_unavailable",
      "The public comments section did not appear.", { state: "attached" });
    const withinProfile = await page.locator(selectors.comments).first().evaluate((comments) => {
      const y = comments.getBoundingClientRect().top + window.scrollY;
      if (y >= window.innerHeight) return false;
      const reveal = Math.max(1, Math.ceil(y - window.innerHeight + 128));
      window.scrollTo({ top: reveal, behavior: "instant" });
      return true;
    });
    if (!withinProfile) {
      throw refusal("youtube_profile_violation", "The comments begin outside the approved raster.");
    }
    await waitForVisible(page, videoId, `${selectors.commentThread} ${selectors.commentText}`,
      "youtube_top_comment_unavailable", "The first public comment did not load.",
      { timeout: FIRST_COMMENT_MILLISECONDS });
  }
  await page.evaluate(async () => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  await assertPublicWatchPage(page, videoId);
  const { scale, playerRect, topCommentTextRight, ...bounds } = await page.evaluate(({ viewCount, description, commentThread, commentText, player }) => {
    // Output pixels: CSS pixels times the browser zoom.
    const scale = window.devicePixelRatio;
    function textBounds(element: Element | null) {
      if (!(element instanceof HTMLElement) || !element.innerText.trim() ||
          element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) === false) {
        return null;
      }
      const { left, top, right, bottom } = element.getBoundingClientRect();
      const x = Math.floor(left * scale);
      const y = Math.floor(top * scale);
      return { x, y, width: Math.ceil(right * scale) - x, height: Math.ceil(bottom * scale) - y };
    }
    // YouTube keeps a hidden copy of the count, so take the one that is drawn.
    const count = [...document.querySelectorAll(viewCount)].find((element) =>
      /^\d[\d,.]*\s*(?:[KMB])?\s+views?$/iu.test(element.textContent?.trim() ?? "") &&
      textBounds(element) !== null);
    const firstThread = document.querySelector(commentThread);
    const text = firstThread?.querySelector(commentText);
    const lines = document.createRange();
    if (text) lines.selectNodeContents(text);
    // Its block is as wide as the column, so measure the lines themselves.
    // A long comment is cut short: only lines in the picture count.
    let cutAt = window.innerHeight;
    // The body and root don't clip: theirs is the page's own scroll. The live
    // page's body scrolls and has no height, which cut off every line.
    for (let node = text; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      if (getComputedStyle(node).overflowY !== "visible") cutAt = Math.min(cutAt, node.getBoundingClientRect().bottom);
    }
    const lineEnds = text ? [...lines.getClientRects()].filter(({ width, top, bottom }) => width > 0 && (top + bottom) / 2 < cutAt)
      .map(({ right }) => right) : [];
    const playerElement = document.querySelector(player);
    const drawn = playerElement?.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      ? playerElement.getBoundingClientRect() : null;
    return {
      scale,
      playerRect: drawn && drawn.x >= 0 && drawn.y >= 0 && drawn.width > 0 && drawn.height > 0 &&
        drawn.right <= window.innerWidth && drawn.bottom <= window.innerHeight
        ? { x: drawn.x, y: drawn.y, width: drawn.width, height: drawn.height } : null,
      viewCount: textBounds(count ?? null),
      description: textBounds(document.querySelector(description)),
      topCommentTextRight: lineEnds.length ? Math.ceil(Math.min(window.innerWidth, Math.max(...lineEnds)) * scale) : null,
      topComment: text ? textBounds(firstThread) : null,
    };
  }, selectors);
  const missing = Object.entries(bounds).filter(([, rect]) => !rect).map(([key]) => key);
  if (!bounds.viewCount || !bounds.description || !bounds.topComment) {
    throw refusal("youtube_required_content_unavailable", `Missing public watch-page content: ${missing.join(", ")}.`);
  }
  const viewport = page.viewportSize();
  if (!viewport || Object.values(bounds).some((rect) =>
    rect && (rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0 ||
      rect.x + rect.width > viewport.width * scale ||
      rect.y + rect.height > viewport.height * scale))) {
    throw refusal("youtube_profile_violation", "Required content extends outside the approved raster.");
  }
  return { viewCount: bounds.viewCount, description: bounds.description, topComment: bounds.topComment, topCommentTextRight, playerRect };
}
