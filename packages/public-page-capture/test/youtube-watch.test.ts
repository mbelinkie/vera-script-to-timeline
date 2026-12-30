import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import type { Request } from "playwright";
import { expect, it, vi } from "vitest";

import { CAPTURE_PROFILE_V1_DIGEST, CAPTURE_PROFILE_V2_DIGEST, YOUTUBE_WATCH_CAPTURE_PROFILE } from "../src/profile.js";
import { LocalPublicPageCaptureWorker, type CaptureWorkerProtocolPort } from "../src/worker.js";
import { NodePinnedTransport, PublicEgressGuard } from "../src/policy.js";
import { youTubeWatchAdapter, youTubeWatchReadAdmission } from "../src/youtube-watch.js";
import { nextLiveCheckDirectory } from "./support/youtube-watch-check.js";

it.each([
  ["live", "process", undefined, false],
  ["live", "process", true, true],
  ["live", "container", true, true],
  ["live", "synthetic_fixture", true, false],
  ["synthetic", "process", true, false],
  ["synthetic", "synthetic_fixture", undefined, true],
  ["synthetic", "synthetic_fixture", false, false],
] as const)("advertises the watch profile only for admitted %s/%s with flag %s", async (evidenceClass, sandbox, enabled, expected) => {
  const sentinel = new Error("no queued work");
  const claimLease = vi.fn(() => Promise.reject(sentinel));
  const worker = new LocalPublicPageCaptureWorker({
    protocol: { claimLease } as unknown as CaptureWorkerProtocolPort,
    ...(enabled === undefined ? {} : { youtubeWatchCaptureEnabled: enabled }),
    guardFactory: () => { throw new Error("unexpected network"); },
    runtime: { browserBuild: "fixture", evidenceClass, sandbox, installationId: "18181818-1818-4818-8818-181818181818",
      os: "fixture", resolverName: "fixture", workerBuildDigest: "sha256:" + "0".repeat(64), workerBuildId: "fixture" },
  });
  await expect(worker.runOnce()).rejects.toBe(sentinel);
  expect(claimLease).toHaveBeenCalledWith(expect.objectContaining({
    supportedProfileDigests: [CAPTURE_PROFILE_V1_DIGEST, CAPTURE_PROFILE_V2_DIGEST,
      ...(expected ? [YOUTUBE_WATCH_CAPTURE_PROFILE.profileDigest] : [])],
  }));
});

const videoId = "fixture0123";
const readUrl = "https://www.youtube.com/youtubei/v1/next?prettyPrint=false";
const context = { client: { clientName: "WEB" } };

function pageRequest(change: {
  method?: string;
  url?: string;
  resourceType?: string;
  navigation?: boolean;
  frameUrl?: string;
  subframe?: boolean;
  body?: Buffer | string | null;
  headers?: Record<string, string>;
} = {}): Request {
  const body = change.body === undefined
    ? JSON.stringify({ context, continuation: "comments" })
    : change.body;
  return {
    method: () => change.method ?? "POST",
    url: () => change.url ?? readUrl,
    resourceType: () => change.resourceType ?? "fetch",
    isNavigationRequest: () => change.navigation ?? false,
    frame: () => ({
      parentFrame: () => (change.subframe ? {} : null),
      url: () => change.frameUrl ?? `https://www.youtube.com/watch?v=${videoId}`,
    }),
    postDataBuffer: () => (body === null ? null : Buffer.from(body)),
    headers: () => change.headers ?? {},
  } as unknown as Request;
}

const json = (value: unknown) => JSON.stringify(value);

it.each([
  ["a comments continuation", {}],
  ["an XHR", { resourceType: "xhr" }],
  ["this video's watch-next data", { body: json({ context, videoId }) }],
  ["the page's own query, which is dropped", { url: "https://www.youtube.com/youtubei/v1/next?key=k" }],
  ["a gzip body", {
    body: gzipSync(json({ context, continuation: "comments" })),
    headers: { "content-encoding": "gzip" },
  }],
])("admits %s", (_name, change) => {
  const admission = youTubeWatchReadAdmission(videoId)(pageRequest(change));
  expect(admission).toMatchObject({ url: readUrl });
  expect(JSON.parse((admission as { body: Buffer }).body.toString())).toMatchObject({ context });
});

const endpoint = "youtube_post_endpoint_not_allowed";
const page = "youtube_post_page_not_allowed";
const body = "youtube_post_body_not_allowed";

it.each([
  ["PUT", { method: "PUT" }, endpoint],
  ["a form navigation", { navigation: true, resourceType: "document" }, endpoint],
  ["a beacon", { resourceType: "ping" }, endpoint],
  ["HTTP", { url: "http://www.youtube.com/youtubei/v1/next" }, endpoint],
  ["another port", { url: "https://www.youtube.com:444/youtubei/v1/next" }, endpoint],
  ["userinfo", { url: "https://user@www.youtube.com/youtubei/v1/next" }, endpoint],
  ["the bare domain", { url: "https://youtube.com/youtubei/v1/next" }, endpoint],
  ["the API host", { url: "https://youtubei.googleapis.com/youtubei/v1/next" }, endpoint],
  ["a lookalike host", { url: "https://www.youtube.com.example.org/youtubei/v1/next" }, endpoint],
  ["like", { url: "https://www.youtube.com/youtubei/v1/like/like" }, endpoint],
  ["comment", { url: "https://www.youtube.com/youtubei/v1/comment/create_comment" }, endpoint],
  ["a longer path", { url: "https://www.youtube.com/youtubei/v1/next/more" }, endpoint],
  ["an encoded path", { url: "https://www.youtube.com/youtubei/v1/ne%78t" }, endpoint],
  ["a subframe", { subframe: true }, page],
  ["another video's page", { frameUrl: "https://www.youtube.com/watch?v=otherVideo1" }, page],
  ["a non-watch page", { frameUrl: "https://www.youtube.com/feed/subscriptions" }, page],
  ["no body", { body: null }, body],
  ["a form body", { body: "like=1" }, body],
  ["a JSON array", { body: "[]" }, body],
  ["no client context", { body: json({ continuation: "x" }) }, body],
  ["neither video nor continuation", { body: json({ context }) }, body],
  ["another video", { body: json({ context, videoId: "otherVideo1", continuation: "x" }) }, body],
  ["an oversize body", { body: json({ context, continuation: "x".repeat(65_536) }) }, body],
  ["a gzip bomb", {
    body: gzipSync(json({ context, continuation: "x".repeat(1_000_000) })),
    headers: { "content-encoding": "gzip" },
  }, body],
  ["an unknown encoding", { headers: { "content-encoding": "br" } }, body],
])("refuses %s", (_name, change, code) => {
  expect(youTubeWatchReadAdmission(videoId)(pageRequest(change))).toEqual({ refused: code });
});

it("admits at most eight reads in one capture", () => {
  const admit = youTubeWatchReadAdmission(videoId);
  for (let index = 0; index < 8; index += 1) {
    expect(admit(pageRequest())).toMatchObject({ url: readUrl });
  }
  expect(admit(pageRequest())).toEqual({ refused: "youtube_post_limit" });
});

const jsonBody = Buffer.from("{}");

function guardWith(address: string) {
  const request = vi.fn(() => Promise.reject(new Error("unexpected connection")));
  return {
    request,
    guard: new PublicEgressGuard(
      { resolve: () => Promise.resolve([{ address, family: 4 as const }]) },
      { request },
    ),
  };
}

it("keeps the public-address check and requires HTTPS and a body for a POST", async () => {
  const local = guardWith("127.0.0.1");
  await expect(local.guard.fetch(readUrl, "POST", { jsonBody }))
    .rejects.toMatchObject({ code: "dns_not_public" });
  const open = guardWith("8.8.8.8");
  await expect(open.guard.fetch("http://www.youtube.com/youtubei/v1/next", "POST", { jsonBody }))
    .rejects.toMatchObject({ code: "post_not_allowed" });
  await expect(open.guard.fetch(readUrl, "POST"))
    .rejects.toMatchObject({ code: "post_not_allowed" });
  expect(local.request).not.toHaveBeenCalled();
  expect(open.request).not.toHaveBeenCalled();
});

it("sends the POST body on the pinned transport, with no cookie or authorization", async () => {
  let received: { method?: string; headers: Record<string, unknown>; body: string } | undefined;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received = {
        ...(request.method ? { method: request.method } : {}),
        headers: request.headers,
        body: Buffer.concat(chunks).toString(),
      };
      response.end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  try {
    // The transport alone, pinned to a local server; the guard would refuse this address.
    await new NodePinnedTransport().request({
      url: new URL(`http://fixture.test:${port}/youtubei/v1/next`),
      host: "fixture.test",
      port: port as 80,
      pinnedAddress: "127.0.0.1",
      family: 4,
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "2" },
      body: jsonBody,
      maxBytes: 1024,
      timeoutMilliseconds: 5000,
    });
  } finally {
    server.close();
  }
  expect(received).toMatchObject({ method: "POST", body: "{}" });
  expect(received!.headers).not.toHaveProperty("cookie");
  expect(received!.headers).not.toHaveProperty("authorization");
});

const MiB = 1024 * 1024;
const appScript = "https://www.youtube.com/s/_/ytmainappweb/_/js/k=app/m=late,app";

/** Fetches `bytes` through the guard (8 MiB by default) with the adapter's limit. */
function fetchSized(
  bytes: number,
  change: { method?: "GET" | "HEAD"; url?: string; resourceType?: string; redirectTo?: string } = {},
) {
  const request = pageRequest({
    method: change.method ?? "GET",
    url: change.url ?? appScript,
    resourceType: change.resourceType ?? "script",
  });
  const limit = youTubeWatchAdapter(videoId, () => undefined).maxResponseBytes!;
  const limits: number[] = [];
  const guard = new PublicEgressGuard(
    { resolve: () => Promise.resolve([{ address: "8.8.8.8", family: 4 as const }]) },
    {
      request: (sent) => {
        limits.push(sent.maxBytes);
        const redirect = limits.length === 1 ? change.redirectTo : undefined;
        return Promise.resolve({
          status: redirect ? 302 : 200,
          headers: redirect ? { location: redirect } : {},
          body: Buffer.alloc(redirect ? 0 : bytes),
          remoteAddress: sent.pinnedAddress,
          tls: {
            availability: "not_applicable" as const,
            protocol: null,
            cipher: null,
            peerCertificateSha256: null,
            unavailableReason: "The controlled fixture opens no network socket.",
          },
        });
      },
    },
  );
  const response = guard.fetch(request.url(), change.method ?? "GET", {
    maxResponseBytes: (url) => limit(request, url),
  });
  return { response, limits };
}

it("allows the whole capture 64 MiB, 60 seconds and 300 subresources", () => {
  expect(youTubeWatchAdapter(videoId, () => undefined)).toMatchObject({
    maxTotalBytes: 64 * MiB,
    attemptMilliseconds: 60_000,
    maxSubresourceRequests: 300,
    maxTotalRequests: 320,
  });
});

it.each([8 * MiB + 1, 16 * MiB])("allows YouTube's own script at %i bytes", async (bytes) => {
  const { response, limits } = fetchSized(bytes);
  expect((await response).body.byteLength).toBe(bytes);
  expect(limits).toEqual([16 * MiB]);
});

it("refuses YouTube's own script above 16 MiB", async () => {
  await expect(fetchSized(16 * MiB + 1).response)
    .rejects.toMatchObject({ code: "response_too_large" });
});

it.each([
  ["the bare domain", { url: "https://youtube.com/s/app.js" }],
  ["another YouTube host", { url: "https://m.youtube.com/s/app.js" }],
  ["an image host", { url: "https://i.ytimg.com/s/app.js" }],
  ["a lookalike host", { url: "https://www.youtube.com.example.org/s/app.js" }],
  ["HTTP", { url: "http://www.youtube.com/s/app.js" }],
  ["a script outside /s/", { url: "https://www.youtube.com/app.js" }],
  ["a path that only starts with s", { url: "https://www.youtube.com/sw.js" }],
  ["a path that leaves /s/", { url: "https://www.youtube.com/s/../app.js" }],
  ["a stylesheet", { resourceType: "stylesheet" }],
  ["a document", { resourceType: "document" }],
  ["an image", { resourceType: "image" }],
  ["a fetch", { resourceType: "fetch" }],
  ["an XHR", { resourceType: "xhr" }],
  ["a HEAD request", { method: "HEAD" as const }],
])("keeps the 8 MiB limit for %s", async (_name, change) => {
  const { response, limits } = fetchSized(8 * MiB + 1, change);
  await expect(response).rejects.toMatchObject({ code: "response_too_large" });
  expect(limits).toEqual([8 * MiB]);
});

it("drops back to 8 MiB when the script redirects somewhere else", async () => {
  const { response, limits } = fetchSized(8 * MiB + 1, {
    redirectTo: "https://example.org/s/app.js",
  });
  await expect(response).rejects.toMatchObject({ code: "response_too_large" });
  expect(limits).toEqual([16 * MiB, 8 * MiB]);
});

it("numbers live checks from 2 to 8 and then refuses", () => {
  const root = mkdtempSync(join(tmpdir(), "vera-1032-runs-"));
  try {
    // The first run's evidence does not count against the seven.
    mkdirSync(join(root, "live-check"));
    for (const run of [2, 3, 4, 5, 6, 7, 8]) {
      const directory = nextLiveCheckDirectory(root);
      expect(directory).toBe(join(root, `live-check-${run}`));
      mkdirSync(directory);
    }
    expect(() => nextLiveCheckDirectory(root)).toThrow("No approved live checks remain");
    // Removing an earlier folder does not allow another run.
    rmSync(join(root, "live-check-3"), { recursive: true });
    expect(() => nextLiveCheckDirectory(root)).toThrow("No approved live checks remain");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
