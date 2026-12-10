import { readFile } from "node:fs/promises";

import { PNG } from "pngjs";
import { expect, it } from "vitest";

import { sha256 } from "../src/crypto.js";
import type { DnsResolver, PinnedTransport } from "../src/policy.js";
import { TALL_CAPTURE_PROFILE } from "../src/profile.js";
import { prepareYouTubeWatchPage, type YouTubeWatchBounds } from "../src/youtube-watch.js";
import { captureViewport } from "./support/capture-viewport.js";

const videoId = "fixture0123";
const url = `https://www.youtube.com/watch?v=${videoId}`;
const fixture = new URL("./fixtures/youtube-watch.html", import.meta.url);
const resolver: DnsResolver = {
  resolve: () => Promise.resolve([{ address: "8.8.8.8", family: 4 }]),
};

async function captureFixture(change: (html: string) => string = (html) => html) {
  const html = change(await readFile(fixture, "utf8"));
  const transport: PinnedTransport = {
    request: ({ pinnedAddress, url: requestUrl, method }) => {
      expect(requestUrl.href).toBe(url);
      expect(method).toBe("GET");
      return Promise.resolve({
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: Buffer.from(html),
        remoteAddress: pinnedAddress,
        tls: {
          availability: "not_applicable",
          protocol: null,
          cipher: null,
          peerCertificateSha256: null,
          unavailableReason: "The controlled fixture opens no network socket.",
        },
      });
    },
  };
  let bounds: YouTubeWatchBounds | undefined;
  const result = await captureViewport(url, TALL_CAPTURE_PROFILE, resolver, transport, async (page) => {
    bounds = await prepareYouTubeWatchPage(page, videoId);
  });
  return { ...result, bounds };
}

it("expands the description, loads the first comment, and retains all three regions in the PNG", async () => {
  const { bounds, raster, receipt } = await captureFixture();
  expect(bounds).toEqual({
    viewCount: { x: 160, y: 1080, width: 120, height: 24 },
    description: { x: 160, y: 1104, width: 640, height: 96 },
    topComment: { x: 160, y: 4220, width: 640, height: 48 },
  });
  expect(receipt.output).toMatchObject({ width: 1920, height: 4320, digest: sha256(raster) });
  const png = PNG.sync.read(raster);
  for (const [y, color] of [[1103, [240, 192, 96, 255]], [1199, [24, 100, 171, 255]], [4267, [150, 216, 170, 255]]] as const) {
    const offset = (y * png.width + 161) * 4;
    expect([...png.data.subarray(offset, offset + 4)]).toEqual(color);
  }
}, 35_000);

it("refuses a consent wall without expanding the description", async () => {
  await expect(captureFixture((html) =>
    `${html}<ytd-consent-bump-v2-lightbox>Consent required</ytd-consent-bump-v2-lightbox>`))
    .rejects.toMatchObject({ code: "youtube_consent_required" });
}, 35_000);

it("refuses when the first comment is clipped by the raster", async () => {
  await expect(captureFixture((html) => html.replace("top: 4220px", "top: 4300px")))
    .rejects.toMatchObject({ code: "youtube_profile_violation" });
}, 35_000);
