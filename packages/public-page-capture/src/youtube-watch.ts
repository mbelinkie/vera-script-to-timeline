import { errors, type Page } from "playwright";

import { CaptureDenied } from "./policy.js";

const selectors = {
  consent: "ytd-consent-bump-v2-lightbox, ytd-consent-bump-lightbox, form[action^='https://consent.youtube.com/']",
  signIn: "ytd-popup-container [role='dialog'] a[href*='accounts.google.com'], ytd-enforcement-message-view-model",
  expand: "ytd-watch-metadata #description-inline-expander #expand",
  description: "ytd-watch-metadata #description-inline-expander #expanded #description-body",
  viewCount: "ytd-watch-metadata #description-inline-expander #expanded #info span",
  comments: "ytd-comments#comments",
  commentThread: "ytd-comments#comments ytd-comment-thread-renderer",
  commentText: "#content-text",
};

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
}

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
  if (url.origin !== "https://www.youtube.com" || url.pathname !== "/watch" ||
      url.searchParams.get("v") !== videoId) {
    throw refusal("youtube_profile_violation", "The browser left the approved YouTube watch page.");
  }
}

async function waitForVisible(
  page: Page,
  videoId: string,
  selector: string,
  code: string,
  message: string,
): Promise<void> {
  try {
    await page.locator(selector).first().waitFor({ state: "visible", timeout: 5000 });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    await assertPublicWatchPage(page, videoId);
    throw refusal(code, message);
  }
}

/** The only provider interactions are one description expansion and, when
 * needed, a bounded scroll to load the first comment. Measure at the origin. */
export async function prepareYouTubeWatchPage(
  page: Page,
  videoId: string,
): Promise<YouTubeWatchBounds> {
  await assertPublicWatchPage(page, videoId);
  await waitForVisible(page, videoId, selectors.expand, "youtube_description_unavailable",
    "The public description expander did not appear.");
  await assertPublicWatchPage(page, videoId);
  const expand = page.locator(selectors.expand).first();
  const box = await expand.boundingBox();
  if (!box || box.y < 0 || box.y + box.height > 4320 ||
      box.x < 0 || box.x + box.width > 1920) {
    throw refusal("youtube_profile_violation", "The description expander is outside the approved viewport.");
  }
  try {
    await expand.click({ timeout: 5000 });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    await assertPublicWatchPage(page, videoId);
    throw refusal("youtube_description_unavailable", "The public description expander could not be activated.");
  }
  await waitForVisible(page, videoId, selectors.description, "youtube_description_unavailable",
    "The expanded public description did not appear.");
  await assertPublicWatchPage(page, videoId);

  const topComment = page.locator(selectors.commentThread).first();
  const commentText = topComment.locator(selectors.commentText);
  if (!await commentText.isVisible()) {
    await waitForVisible(page, videoId, selectors.comments, "youtube_top_comment_unavailable",
      "The public comments section did not appear.");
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
      "youtube_top_comment_unavailable", "The first public comment did not load.");
  }
  await page.evaluate(async () => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  await assertPublicWatchPage(page, videoId);
  const bounds = await page.evaluate(({ viewCount, description, commentThread, commentText }) => {
    function textBounds(element: Element | null) {
      if (!(element instanceof HTMLElement) || !element.innerText.trim() ||
          element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) === false) {
        return null;
      }
      const { left, top, right, bottom } = element.getBoundingClientRect();
      const x = Math.floor(left);
      const y = Math.floor(top);
      return { x, y, width: Math.ceil(right) - x, height: Math.ceil(bottom) - y };
    }
    const count = [...document.querySelectorAll(viewCount)].find((element) =>
      /^(?:\d[\d,.]*\s*(?:[KMB]\s*)?) views?$/iu.test(element.textContent?.trim() ?? ""));
    const firstThread = document.querySelector(commentThread);
    return {
      viewCount: textBounds(count ?? null),
      description: textBounds(document.querySelector(description)),
      topComment: firstThread?.querySelector(commentText) ? textBounds(firstThread) : null,
    };
  }, selectors);
  const missing = Object.entries(bounds).filter(([, rect]) => !rect).map(([key]) => key);
  if (!bounds.viewCount || !bounds.description || !bounds.topComment) {
    throw refusal("youtube_required_content_unavailable", `Missing public watch-page content: ${missing.join(", ")}.`);
  }
  const viewport = page.viewportSize();
  if (!viewport || Object.values(bounds).some((rect) =>
    rect && (rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0 ||
      rect.x + rect.width > viewport.width || rect.y + rect.height > viewport.height))) {
    throw refusal("youtube_profile_violation", "Required content extends outside the approved raster.");
  }
  return { viewCount: bounds.viewCount, description: bounds.description, topComment: bounds.topComment };
}
