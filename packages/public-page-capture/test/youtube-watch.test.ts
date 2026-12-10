import { createServer } from "node:http";
import { gzipSync } from "node:zlib";

import type { Request } from "playwright";
import { expect, it, vi } from "vitest";

import { NodePinnedTransport, PublicEgressGuard } from "../src/policy.js";
import { youTubeWatchReadAdmission } from "../src/youtube-watch.js";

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
