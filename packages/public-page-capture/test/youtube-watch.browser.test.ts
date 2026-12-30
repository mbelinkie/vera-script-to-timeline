import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { PNG } from "pngjs";
import { expect, it } from "vitest";

import { sha256 } from "../src/crypto.js";
import type { DnsResolver, PinnedTransport, TransportRequest } from "../src/policy.js";
import {
  CAPTURE_PROFILE_V1,
  TALL_CAPTURE_PROFILE,
  YOUTUBE_WATCH_CAPTURE_PROFILE,
} from "../src/profile.js";
import type { CaptureRequestLogEntry } from "../src/worker.js";
import { youTubeWatchAdapter, type YouTubeWatchBounds } from "../src/youtube-watch.js";
import { captureViewport } from "./support/capture-viewport.js";
import { runYouTubeWatchCheck } from "./support/youtube-watch-check.js";

const videoId = "fixture0123";
const url = `https://www.youtube.com/watch?v=${videoId}`;
const readUrl = "https://www.youtube.com/youtubei/v1/next?prettyPrint=false";
const fixture = new URL("./fixtures/youtube-watch.html", import.meta.url);
const resolver: DnsResolver = {
  resolve: () => Promise.resolve([{ address: "8.8.8.8", family: 4 }]),
};

function respond(
  request: TransportRequest,
  status: number,
  headers: Record<string, string>,
  body: string,
) {
  return Promise.resolve({
    status,
    headers,
    body: Buffer.from(body),
    remoteAddress: request.pinnedAddress,
    tls: {
      availability: "not_applicable" as const,
      protocol: null,
      cipher: null,
      peerCertificateSha256: null,
      unavailableReason: "The controlled fixture opens no network socket.",
    },
  });
}

/** Serves the watch page and its one data endpoint. Records everything sent. */
async function fixtureSite(
  change: (html: string) => string = (html) => html,
  readStatus = 200,
) {
  const html = change(await readFile(fixture, "utf8"));
  const sent: TransportRequest[] = [];
  const transport: PinnedTransport = {
    request: (request) => {
      sent.push(request);
      if (request.url.hostname === "youtu.be") {
        return respond(request, 303, { location: `${url}&feature=youtu.be` }, "");
      }
      if (request.url.pathname === "/watch") {
        return respond(request, 200, { "content-type": "text/html; charset=utf-8" }, html);
      }
      if (request.method === "POST" && request.url.href === readUrl) {
        return respond(request, readStatus, {
          "content-type": "application/json",
          "set-cookie": "VISITOR=from-provider; Path=/",
          ...(readStatus === 307 ? { location: "/youtubei/v1/like/like" } : {}),
        }, JSON.stringify(readStatus === 200 ? { comment: "Top public comment." } : {}));
      }
      return respond(request, 404, {}, "");
    },
  };
  return { sent, transport };
}

const summary = (sent: readonly TransportRequest[]) =>
  sent.map(({ method, url: requested }) => `${method} ${requested.host}${requested.pathname}`);

async function captureFixture(change?: (html: string) => string) {
  const { sent, transport } = await fixtureSite(change);
  let bounds: YouTubeWatchBounds | undefined;
  const log: CaptureRequestLogEntry[] = [];
  let cookies = "";
  const adapter = youTubeWatchAdapter(videoId, (found) => { bounds = found; });
  const result = await captureViewport(url, YOUTUBE_WATCH_CAPTURE_PROFILE, resolver, transport, {
    ...adapter,
    onRequest: (entry) => log.push(entry),
    prepareViewport: async (page) => {
      await adapter.prepareViewport(page);
      cookies = await page.evaluate(() => document.cookie);
    },
  });
  return { ...result, bounds, sent, log, cookies };
}

it("pictures the closed description and first comment at 300% zoom, without suggested videos", async () => {
  const { bounds, raster, receipt, sent, cookies } = await captureFixture();
  // Output pixels: three times the fixture's CSS pixels. The description box is
  // its closed height, and the comment has moved up past the hidden suggestions.
  const textRight = bounds!.topCommentTextRight!;
  expect(textRight).toBeGreaterThan(48 + 200);
  expect(textRight).toBeLessThan(48 + 600);
  expect(bounds).toEqual({
    viewCount: { x: 48, y: 1080, width: 360, height: 48 },
    description: { x: 48, y: 1128, width: 1800, height: 180 },
    topComment: { x: 48, y: 3600, width: 1800, height: 144 },
    // "Top public comment." is one short line; its block is as wide as the column.
    topCommentTextRight: textRight,
    // The controlled page has no player, which never costs the page picture.
    playerRect: null,
  });
  expect(receipt.viewport).toEqual({ width: 640, height: 1440, deviceScaleFactor: 3 });
  expect(receipt.output).toMatchObject({ width: 1920, height: 4320, digest: sha256(raster) });
  expect(receipt.warnings).toEqual(["allowed_provider_read_post"]);
  const png = PNG.sync.read(raster);
  const pixel = (x: number, y: number) => {
    const offset = (y * png.width + x) * 4;
    return [...png.data.subarray(offset, offset + 4)];
  };
  // The first and last row of each region are where the bounds say.
  expect(pixel(49, 1080)).toEqual([240, 192, 96, 255]);
  expect(pixel(49, 1127)).toEqual([240, 192, 96, 255]);
  expect(pixel(49, 1128)).toEqual([24, 100, 171, 255]);
  expect(pixel(49, 1307)).toEqual([24, 100, 171, 255]);
  // Nothing below the closed description: no expanded text.
  expect(pixel(49, 1308)).toEqual([255, 255, 255, 255]);
  expect(pixel(49, 3599)).toEqual([255, 255, 255, 255]);
  expect(pixel(49, 3743)).toEqual([150, 216, 170, 255]);

  expect(summary(sent)).toEqual([
    "GET www.youtube.com/watch",
    "POST www.youtube.com/youtubei/v1/next",
  ]);
  const read = sent[1]!;
  // The page's own query (including its key) is replaced.
  expect(read.url.href).toBe(readUrl);
  // The complete header set: the page's cookie and authorization are not here.
  expect(read.headers).toEqual({
    accept: "application/json",
    "user-agent": "VERA Public Page Capture/1",
    "content-type": "application/json",
    "content-length": String(read.body!.byteLength),
    origin: "https://www.youtube.com",
  });
  expect(JSON.parse(read.body!.toString())).toEqual({
    context: { client: { clientName: "WEB" } },
    continuation: "comments",
  });
  // The provider's Set-Cookie never reached the browser.
  expect(cookies).toBe("SID=fixture-cookie");
}, 60_000);

it("blocks every other mutation, host and path from the same watch page", async () => {
  const attempts = `<script>
    const body = JSON.stringify({ context: { client: {} }, continuation: "x" });
    const post = (target, init = {}) =>
      fetch(target, { method: "POST", body, mode: "no-cors", ...init }).catch(() => {});
    for (const path of [
      "/youtubei/v1/like/like", "/youtubei/v1/like/removelike",
      "/youtubei/v1/comment/create_comment", "/youtubei/v1/comment/perform_comment_action",
      "/youtubei/v1/subscription/subscribe", "/youtubei/v1/log_event",
      "/youtubei/v1/account/account_menu", "/youtubei/v1/upload/createvideo",
      "/youtubei/v1/player", "/youtubei/v1/browse", "/youtubei/v1/next/",
      "/youtubei/v1/next/../like/like", "/signin", "/upload",
    ]) post(path);
    for (const origin of [
      "https://youtube.com", "https://m.youtube.com", "https://youtubei.googleapis.com",
      "https://accounts.google.com", "https://upload.youtube.com",
      "https://www.youtube.com.example.org",
    ]) post(origin + "/youtubei/v1/next");
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      fetch("/youtubei/v1/next", { method, body }).catch(() => {});
    }
    post("/youtubei/v1/next", { body: JSON.stringify({ context: { client: {} }, videoId: "otherVideo1" }) });
    post("/youtubei/v1/next", { body: "like=1" });
    navigator.sendBeacon("/youtubei/v1/next", body);
  </script>`;
  const { sent, log, receipt } = await captureFixture((html) => `${html}${attempts}`);
  expect(summary(sent)).toEqual([
    "GET www.youtube.com/watch",
    "POST www.youtube.com/youtubei/v1/next",
  ]);
  expect(sent[1]!.body!.toString()).toContain('"continuation":"comments"');
  const mutations = log.filter(({ method }) => method !== "GET");
  expect(mutations.filter(({ outcome }) => outcome === "allowed")).toHaveLength(1);
  // 14 paths, 6 hosts, 3 methods, 2 bodies and the beacon.
  expect(mutations.filter(({ outcome }) => outcome === "blocked")).toHaveLength(26);
  expect(log.filter(({ outcome }) => outcome === "pending")).toEqual([]);
  expect(receipt.warnings).toContain("blocked_mutation_method");
}, 60_000);

it("measures the widest comment line that is in the picture, not one cut off below it", async () => {
  const { bounds } = await captureFixture(html => html
    .replace("</style>", "#content-text { height: 16px; overflow: hidden; font: 12px/16px Arial; } </style>")
    .replace("textContent = comment", 'innerText = comment + "\\n" + "a much wider line nobody sees ".repeat(3)'));
  // The hidden second line alone would reach past 1,000.
  expect(bounds!.topCommentTextRight).toBeGreaterThan(48 + 200);
  expect(bounds!.topCommentTextRight).toBeLessThan(48 + 600);
});

it("measures the comment line when the body scrolls and has no height, as on the live page", async () => {
  // The body's own height is what makes the fixture long enough to scroll, and
  // comments load on scroll. Keep it long through its content, as YouTube does.
  const { bounds } = await captureFixture(html => html
    .replace("</style>", "body { height: 0; min-height: 0; overflow-y: scroll; } #below { height: 400px; } </style>"));
  expect(bounds!.topCommentTextRight).toBeGreaterThan(48);
}, 60_000);

it("does not follow a redirect from the data endpoint", async () => {
  const { sent, transport } = await fixtureSite(undefined, 307);
  await expect(captureViewport(url, YOUTUBE_WATCH_CAPTURE_PROFILE, resolver, transport,
    youTubeWatchAdapter(videoId, () => undefined)))
    .rejects.toMatchObject({ code: "youtube_top_comment_unavailable" });
  expect(summary(sent)).toEqual([
    "GET www.youtube.com/watch",
    "POST www.youtube.com/youtubei/v1/next",
  ]);
}, 60_000);

it.each([
  ["fixed-viewport", CAPTURE_PROFILE_V1],
  ["tall", TALL_CAPTURE_PROFILE],
])("keeps the %s profile on GET and HEAD, even on a watch page", async (_name, profile) => {
  const { sent, transport } = await fixtureSite((html) => `${html}<script>
    fetch("/youtubei/v1/next", {
      method: "POST",
      body: JSON.stringify({ context: { client: {} }, continuation: "x" }),
    }).catch(() => {});
  </script>`);
  const { receipt } = await captureViewport(url, profile, resolver, transport);
  expect(summary(sent)).toEqual(["GET www.youtube.com/watch"]);
  expect(receipt.warnings).toEqual(["blocked_mutation_method"]);
}, 60_000);

it("refuses a consent wall", async () => {
  await expect(captureFixture((html) =>
    `${html}<ytd-consent-bump-v2-lightbox>Consent required</ytd-consent-bump-v2-lightbox>`))
    .rejects.toMatchObject({ code: "youtube_consent_required" });
}, 60_000);

it("refuses when the first comment is clipped by the raster", async () => {
  await expect(captureFixture((html) => html.replace("top: 1200px", "top: 1420px")))
    .rejects.toMatchObject({
      code: "youtube_profile_violation",
      safeMessage: "Required content extends outside the approved raster.",
    });
}, 60_000);

it("refuses a page whose description never appears", async () => {
  await expect(captureFixture((html) => html.replace('<button id="expand">…more</button>', "")))
    .rejects.toMatchObject({ code: "youtube_description_unavailable" });
}, 60_000);

async function withOutputDirectory(run: (directory: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "vera-1032-check-"));
  try {
    await run(join(root, "live-check"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("measures the drawn player in logical pixels without hiding it", async () => {
  const { bounds } = await captureFixture((html) => `${html}<div id="movie_player"
    style="position:absolute;left:0;top:56px;width:640px;height:300px"></div>`);
  expect(bounds?.playerRect).toEqual({ x: 0, y: 56, width: 640, height: 300 });
  const hidden = await captureFixture((html) => `${html}<div id="movie_player"
    style="visibility:hidden;position:absolute;left:0;top:56px;width:640px;height:300px"></div>`);
  expect(hidden.bounds?.playerRect).toBeNull();
}, 60_000);

it("gives a page clip and the printed PDF the same player", async () => {
  // YouTube nests the player in a wrapper of the same name, so the two readings
  // must also agree on which of the two elements they mean.
  const { transport } = await fixtureSite((html) => `${html}<div id="player"
    style="position:absolute;left:8px;top:56.5px;width:624px;height:360px"><div id="movie_player"
    style="position:absolute;left:32px;top:0;width:560px;height:315px"></div></div>`);
  const pageBox = { x: 0, y: 0, width: 480, height: 1080 };
  let bounds: YouTubeWatchBounds | undefined;
  let printed: YouTubeWatchBounds["playerRect"] | undefined;
  await captureViewport(url, YOUTUBE_WATCH_CAPTURE_PROFILE, resolver, transport,
    youTubeWatchAdapter(videoId, (found) => { bounds = found; }, {
      authorizeScope: () => Promise.resolve(true),
      inspect: ({ playerRect }) => {
        printed = playerRect;
        return Promise.resolve({ pageCount: 1, encrypted: false, rotation: 0, userUnit: 1, mediaBox: pageBox,
          cropBox: pageBox, scopeVerified: true, registrationVerified: true, textLayerVerified: true });
      },
    }));
  expect(printed).toBeDefined();
  expect(bounds?.playerRect).toEqual(printed);
}, 60_000);

it("the check records the capture and every request, once, without query strings", async () => {
  await withOutputDirectory(async (outputDirectory) => {
    const { transport } = await fixtureSite((html) =>
      `${html}<script>fetch("/youtubei/v1/log_event?q=hidden-value", { method: "POST" }).catch(() => {})</script>`);
    const options = {
      url: `https://youtu.be/${videoId}`,
      videoId,
      resolver,
      transport,
      outputDirectory,
    };
    const { result } = await runYouTubeWatchCheck(options);
    expect(result).toMatchObject({
      resultCode: "captured",
      bounds: { topComment: { x: 48, y: 3600, width: 1800, height: 144 } },
      image: { file: "capture.png", width: 1920, height: 4320, storedBytesMatch: true },
      requestCounts: { allowed: 2, blocked: 1, pending: 0 },
    });
    const png = await readFile(join(outputDirectory, "capture.png"));
    expect(sha256(png)).toBe(result.image!.sha256);
    expect(JSON.parse(await readFile(join(outputDirectory, "result.json"), "utf8")))
      .toMatchObject({ resultCode: "captured", image: { sha256: result.image!.sha256 } });
    const requests = await readFile(join(outputDirectory, "requests.json"), "utf8");
    expect(requests).not.toMatch(/\?|hidden-value|fixture-key|fixture-cookie|SAPISIDHASH|continuation/u);
    const { browser, network } = JSON.parse(requests) as {
      browser: CaptureRequestLogEntry[];
      network: { method: string; host: string; path: string }[];
    };
    expect(browser.map(({ method, path, outcome, reason }) => [method, path, outcome, reason]))
      .toEqual(expect.arrayContaining([
        ["GET", "/watch", "allowed", null],
        ["POST", "/youtubei/v1/next", "allowed", null],
        ["POST", "/youtubei/v1/log_event", "blocked", "youtube_post_endpoint_not_allowed"],
      ]));
    expect(network.map(({ method, host }) => `${method} ${host}`)).toEqual([
      "GET youtu.be", "GET www.youtube.com", "POST www.youtube.com",
    ]);
    await expect(runYouTubeWatchCheck(options)).rejects.toMatchObject({ code: "EEXIST" });
  });
}, 60_000);

it("the check still records the page, partial bounds and requests when content is missing", async () => {
  await withOutputDirectory(async (outputDirectory) => {
    const { transport } = await fixtureSite(undefined, 500);
    const { result } = await runYouTubeWatchCheck({ url, videoId, resolver, transport, outputDirectory });
    expect(result).toMatchObject({
      resultCode: "youtube_top_comment_unavailable",
      receipt: null,
      bounds: {
        viewCount: { x: 48, y: 1080, width: 360, height: 48 },
        description: { x: 48, y: 1128, width: 1800, height: 180 },
        topComment: null,
      },
      image: { file: "failure-snapshot.png", width: 1920, height: 4320, storedBytesMatch: true },
    });
    expect(result.elements?.commentThread).toMatchObject({ count: 0 });
    expect(await readFile(join(outputDirectory, "requests.json"), "utf8"))
      .toContain("/youtubei/v1/next");
  });
}, 60_000);

const MiB = 1024 * 1024;

/** The watch page plus one script of each given size under /s/. */
async function siteWithScripts(sizes: Record<string, number>) {
  const tags = Object.keys(sizes).map((path) => `<script src="${path}"></script>`).join("");
  const site = await fixtureSite((html) => `${html}${tags}`);
  const transport: PinnedTransport = {
    request: async (request) => {
      const size = sizes[request.url.pathname];
      if (size === undefined) return await site.transport.request(request);
      const response = await respond(request, 200, { "content-type": "text/javascript" }, "");
      site.sent.push(request);
      return { ...response, body: Buffer.alloc(size, " ") };
    },
  };
  return { sent: site.sent, transport };
}

it("the check loads a YouTube script over 8 MiB and records that a larger one passed 16 MiB", async () => {
  await withOutputDirectory(async (outputDirectory) => {
    const { transport } = await siteWithScripts({
      "/s/app.js": 8 * MiB + 1,
      "/s/huge.js": 16 * MiB + 1,
    });
    const { result } = await runYouTubeWatchCheck({ url, videoId, resolver, transport, outputDirectory });
    expect(result.resultCode).toBe("captured");
    const { browser, network } = JSON.parse(
      await readFile(join(outputDirectory, "requests.json"), "utf8"),
    ) as {
      browser: CaptureRequestLogEntry[];
      network: { path: string; maxBytes: number; bytes: number | null }[];
    };
    expect(browser.filter(({ path }) => path.startsWith("/s/")).map(
      ({ path, outcome, reason, bytes }) => [path, outcome, reason, bytes],
    )).toEqual([
      ["/s/app.js", "allowed", null, 8 * MiB + 1],
      ["/s/huge.js", "blocked", "response_too_large", null],
    ]);
    expect(network.filter(({ path }) => path.startsWith("/s/")).map(({ maxBytes }) => maxBytes))
      .toEqual([16 * MiB, 16 * MiB]);
    expect(network.find(({ path }) => path === "/watch")).toMatchObject({ maxBytes: 8 * MiB });
  });
}, 60_000);

it("keeps the same script at 8 MiB in a capture without the adapter", async () => {
  const { sent, transport } = await siteWithScripts({ "/s/app.js": 8 * MiB + 1 });
  const { receipt } = await captureViewport(url, TALL_CAPTURE_PROFILE, resolver, transport);
  expect(sent.find(({ url: requested }) => requested.pathname === "/s/app.js"))
    .toMatchObject({ maxBytes: 8 * MiB });
  expect(receipt.warnings).toContain("blocked_subresource");
}, 60_000);

it.each([
  ["allows 35 MiB in all with the adapter", 5, 7 * MiB, true, "captured"],
  ["stops 35 MiB in all without the adapter", 5, 7 * MiB, false, "resource_limit"],
  ["stops above 64 MiB in all with the adapter", 4, 16 * MiB, true, "resource_limit"],
])("%s", async (_name, count, size, withAdapter, expected) => {
  const { transport } = await siteWithScripts(Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`/s/part${index}.js`, size]),
  ));
  const outcome = await captureViewport(url, YOUTUBE_WATCH_CAPTURE_PROFILE, resolver, transport,
    withAdapter ? youTubeWatchAdapter(videoId, () => undefined) : undefined,
  ).then(() => "captured", (error: { code?: string }) => error.code);
  expect(outcome).toBe(expected);
}, 60_000);

it("gives an attempt more than 30 seconds only with the adapter", async () => {
  const { transport } = await fixtureSite();
  const slow: PinnedTransport = {
    request: async (request) => {
      if (request.url.pathname === "/watch") {
        await delay(31_000, undefined, request.signal ? { signal: request.signal } : {});
      }
      return await transport.request(request);
    },
  };
  const [watch, plain] = await Promise.allSettled([
    captureViewport(url, YOUTUBE_WATCH_CAPTURE_PROFILE, resolver, slow,
      youTubeWatchAdapter(videoId, () => undefined)),
    captureViewport(url, TALL_CAPTURE_PROFILE, resolver, slow),
  ]);
  expect(watch.status).toBe("fulfilled");
  expect(plain).toMatchObject({ status: "rejected", reason: { code: "attempt_deadline" } });
}, 75_000);
