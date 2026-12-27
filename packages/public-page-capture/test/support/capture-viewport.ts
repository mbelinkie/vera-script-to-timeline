import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";

import type { CaptureProfileV1, LeaseAssignment } from "@vera/contracts";

import {
  CaptureDenied,
  inspectPublicUrl,
  PublicEgressGuard,
  type DnsResolver,
  type PinnedTransport,
} from "../../src/policy.js";
import { verifyPng } from "../../src/raster.js";
import {
  launchCaptureBrowser,
  newCaptureContext,
  PublicPageBrowserCapture,
  type CapturePageAdapter,
} from "../../src/worker.js";

function outputSize(profile: CaptureProfileV1) {
  const { viewportWidth, viewportHeight, deviceScaleFactor } = profile.render;
  return {
    width: viewportWidth * deviceScaleFactor,
    height: viewportHeight * deviceScaleFactor,
  };
}

export function verifyViewportRaster(raster: Buffer, profile: CaptureProfileV1) {
  const { width, height } = outputSize(profile);
  return verifyPng(raster, {
    expectedWidth: width,
    expectedHeight: height,
    maxBytes: profile.limits.rasterBytes,
    maxPixels: profile.limits.outputPixels,
  });
}

export async function captureViewport(
  url: string,
  profile: CaptureProfileV1,
  resolver: DnsResolver,
  transport: PinnedTransport,
  adapter?: CapturePageAdapter,
  regionIntent?: LeaseAssignment["regionIntent"],
) {
  const started = performance.now();
  const deadline = attemptDeadline(profile, adapter);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = attemptDeadlineExceeded();
      reject(error);
      controller.abort(error);
    }, deadline);
  });
  try {
    // DNS can remain pending after abort. Refuse the attempt at the deadline,
    // and let the guard discard any late DNS answer before opening a socket.
    return await Promise.race([
      captureWithinDeadline(url, profile, resolver, transport, controller.signal, started, adapter, regionIntent),
      timedOut,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function attemptDeadline(profile: CaptureProfileV1, adapter?: CapturePageAdapter): number {
  return adapter?.attemptMilliseconds ?? profile.stability.hardDeadlineMilliseconds;
}

function attemptDeadlineExceeded(): CaptureDenied {
  return new CaptureDenied("attempt_deadline", "The capture exceeded its hard deadline.", "response");
}

async function captureWithinDeadline(
  url: string,
  profile: CaptureProfileV1,
  resolver: DnsResolver,
  transport: PinnedTransport,
  signal: AbortSignal,
  started: number,
  adapter?: CapturePageAdapter,
  regionIntent?: LeaseAssignment["regionIntent"],
) {
  const deadline = attemptDeadline(profile, adapter);
  const elapsed = () => Math.round(performance.now() - started);
  const guard = new PublicEgressGuard(resolver, transport, {
    maxDnsAnswers: profile.limits.dnsAnswers,
    maxRedirects: profile.limits.redirects,
    maxResponseBytes: profile.limits.responseBytes,
    timeoutMilliseconds: profile.limits.navigationMilliseconds,
  });
  let browser: Awaited<ReturnType<typeof launchCaptureBrowser>> | undefined;
  const closeBrowser = () => { void browser?.close().catch(() => undefined); };
  try {
    const topLevel = await guard.fetch(url, "GET", { signal });
    if (topLevel.status < 200 || topLevel.status >= 300) {
      throw new CaptureDenied(
        topLevel.status === 401 || topLevel.status === 403
          ? "origin_capture_refused"
          : "unexpected_http_status",
        `The public page returned HTTP ${topLevel.status}.`,
        "response",
      );
    }
    signal.throwIfAborted();
    browser = await launchCaptureBrowser(undefined, Math.max(1, deadline - elapsed()));
    signal.addEventListener("abort", closeBrowser, { once: true });
    signal.throwIfAborted();
    const context = await newCaptureContext(browser, profile);
    const { observation, network } = await new PublicPageBrowserCapture(
      profile,
      (milliseconds) => delay(milliseconds, undefined, { signal }),
      signal,
      adapter,
    ).capture(context, guard, topLevel, regionIntent, () => Promise.resolve());
    const output = Object.freeze(verifyViewportRaster(observation.raster, profile));
    if (performance.now() - started >= deadline) {
      throw attemptDeadlineExceeded();
    }
    return {
      raster: observation.raster,
      highlightRects: observation.highlightRects,
      ...(observation.pdfObservation && { pdfObservation: observation.pdfObservation }),
      receipt: Object.freeze({
        schemaVersion: "capture-viewport-qualification/v1",
        profileId: profile.profileId,
        profileVersion: profile.profileVersion,
        profileDigest: profile.profileDigest,
        adapterVersion: profile.adapterVersion,
        securityPolicyVersion: profile.securityPolicyVersion,
        browserVersion: browser.version(),
        capturedAt: new Date().toISOString(),
        requestedUrl: inspectPublicUrl(url).redactedUrl,
        finalUrl: topLevel.redactedFinalUrl,
        status: topLevel.status,
        responseCount: network.responses.length,
        durationMilliseconds: elapsed(),
        viewport: Object.freeze({
          width: profile.render.viewportWidth,
          height: profile.render.viewportHeight,
          deviceScaleFactor: profile.render.deviceScaleFactor,
        }),
        capturedRegion: Object.freeze({ x: 0, y: 0, width: output.width, height: output.height }),
        output,
        warnings: Object.freeze(observation.warnings),
      }),
    };
  } catch (error) {
    if (signal.aborted || elapsed() >= deadline) {
      throw attemptDeadlineExceeded();
    }
    throw error;
  } finally {
    signal.removeEventListener("abort", closeBrowser);
    await browser?.close();
  }
}
