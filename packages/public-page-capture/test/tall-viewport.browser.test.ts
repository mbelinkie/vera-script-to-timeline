import { readFile } from "node:fs/promises";

import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";

import { sha256 } from "../src/crypto.js";
import type { DnsResolver, PinnedTransport } from "../src/policy.js";
import { CAPTURE_PROFILE_V1, TALL_CAPTURE_PROFILE } from "../src/profile.js";
import {
  captureViewport,
  verifyViewportRaster,
} from "./support/capture-viewport.js";

const articleUrl = "https://capture.example.org/tall-article";
const article = new URL("./fixtures/tall-article.html", import.meta.url);
const target = { x: 160, y: 3740, width: 640, height: 96 };
const blue = [24, 100, 171, 255];
const orange = [217, 72, 15, 255];
const white = [255, 255, 255, 255];

const resolver: DnsResolver = {
  resolve: () => Promise.resolve([{ address: "8.8.8.8", family: 4 }]),
};

function pixel(image: PNG, x: number, y: number): number[] {
  const index = (y * image.width + x) * 4;
  return [...image.data.subarray(index, index + 4)];
}

it("retains the below-fold target at output coordinates within a bounded immutable raster", async () => {
  const html = await readFile(article);
  const transport: PinnedTransport = {
    request: ({ pinnedAddress, url, method }) => {
      expect(url.href).toBe(articleUrl);
      expect(method).toBe("GET");
      return Promise.resolve({
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: html,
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

  const fixed = await captureViewport(articleUrl, CAPTURE_PROFILE_V1, resolver, transport);
  const tall = await captureViewport(articleUrl, TALL_CAPTURE_PROFILE, resolver, transport);
  expect(fixed.receipt).toMatchObject({
    profileVersion: 1,
    viewport: { width: 1920, height: 1080, deviceScaleFactor: 2 },
    output: { width: 3840, height: 2160 },
  });
  expect(2 * target.y).toBeGreaterThan(fixed.receipt.output.height);
  expect(PNG.sync.read(fixed.raster).data.includes(Buffer.from(blue))).toBe(false);
  expect(tall.receipt).toMatchObject({
    profileVersion: 3,
    profileDigest: TALL_CAPTURE_PROFILE.profileDigest,
    viewport: { width: 1920, height: 4320, deviceScaleFactor: 1 },
    capturedRegion: { x: 0, y: 0, width: 1920, height: 4320 },
    output: { width: 1920, height: 4320, digest: sha256(tall.raster) },
    warnings: [],
  });
  expect(tall.receipt.durationMilliseconds).toBeLessThan(30_000);
  const image = PNG.sync.read(tall.raster);
  expect(pixel(image, target.x, target.y)).toEqual(blue);
  expect(pixel(image, target.x + target.width - 1, target.y + target.height - 1)).toEqual(blue);
  expect(pixel(image, target.x - 1, target.y)).toEqual(white);
  expect(pixel(image, target.x + target.width, target.y)).toEqual(white);
  expect(pixel(image, target.x, target.y - 1)).toEqual(white);
  expect(pixel(image, target.x, target.y + target.height)).toEqual(white);
  const lastRow = image.data.subarray((image.height - 1) * image.width * 4);
  expect(lastRow.every((channel) => channel === 255)).toBe(true);
  expect(image.data.includes(Buffer.from(orange))).toBe(false);
  expect(image.height).toBeLessThan(4450);
}, 65_000);

it("refuses oversize, wrong-shape, and over-budget PNGs before evidence publication", () => {
  const tiny = PNG.sync.write(new PNG({ width: 1, height: 1 }));
  const extraRow = PNG.sync.write(new PNG({ width: 1920, height: 4321 }));
  expect(() => verifyViewportRaster(extraRow, TALL_CAPTURE_PROFILE))
    .toThrow(expect.objectContaining({ code: "dimension_limit_exceeded" }));
  expect(() => verifyViewportRaster(tiny, TALL_CAPTURE_PROFILE))
    .toThrow(expect.objectContaining({ code: "dimension_mismatch" }));
  const overBudget = Buffer.alloc(TALL_CAPTURE_PROFILE.limits.rasterBytes + 1);
  expect(() => verifyViewportRaster(overBudget, TALL_CAPTURE_PROFILE))
    .toThrow(expect.objectContaining({ code: "raster_too_large" }));
});

it("refuses at the attempt deadline while DNS is still pending", async () => {
  vi.useFakeTimers();
  try {
    const delayedDns: DnsResolver = {
      resolve: () => new Promise((resolve) => {
        setTimeout(() => resolve([{ address: "8.8.8.8", family: 4 }]), 60);
      }),
    };
    const transport = { request: vi.fn<PinnedTransport["request"]>() };
    const profile = {
      ...TALL_CAPTURE_PROFILE,
      stability: { ...TALL_CAPTURE_PROFILE.stability, hardDeadlineMilliseconds: 30 },
    };
    const settled = vi.fn();
    void captureViewport(articleUrl, profile, delayedDns, transport).then(settled, settled);

    await vi.advanceTimersByTimeAsync(30);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ code: "attempt_deadline" }));

    await vi.advanceTimersByTimeAsync(30);
    expect(transport.request).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
