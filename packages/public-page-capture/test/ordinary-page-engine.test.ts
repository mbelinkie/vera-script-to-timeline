import { describe, expect, it, vi } from "vitest";
import { createOrdinaryPageEngineCapture } from "../src/ordinary-page-engine.js";
import { sha256 } from "../src/crypto.js";
import type { PdfObservationQualification } from "../src/pdf-observation.js";
import { verifyOptionalPdf } from "../src/pdf-representation-store.js";
import { ORDINARY_PAGE_ENGINE_PROFILE } from "../src/profile.js";
import { fakePageCaptureEngine } from "./fixtures/page-capture/engines/fake/index.js";
// Load the actual runtime schemas: a new profile must not break old validators.
import "../src/contracts.js";

const url = "https://fixture.example/long";
const request = { url, widthPoints: 1440 };
const inspect: PdfObservationQualification["inspect"] = ({ viewport }) => {
  const box = { x: 0, y: 0, width: viewport.width * .75, height: viewport.height * .75 };
  return Promise.resolve({ pageCount: 1, rotation: 0, userUnit: 1, encrypted: false, mediaBox: box, cropBox: box,
    scopeVerified: true, registrationVerified: true, textLayerVerified: true });
};
const qualify = () => Promise.resolve(true);

describe("replaceable ordinary page engine (synthetic qualification)", () => {
  it("keeps the top 8000 points, paired PNG and PDF with actual page geometry", async () => {
    const capture = createOrdinaryPageEngineCapture({ engine: fakePageCaptureEngine(), authorizeScope: qualify, inspect });
    const result = await capture(request);
    if (result.kind !== "engine") throw new Error(JSON.stringify(result));
    expect(result.geometry).toEqual({ viewport: { width: 1920, height: 8000 / .75 }, deviceScaleFactor: .375 });
    expect(result.pdfObservation).toMatchObject({ outcome: "pdf", rasterDigest: sha256(result.raster), pageBox: { height: 8000 } });
    expect(await verifyOptionalPdf(result.pdfObservation, result.raster, ORDINARY_PAGE_ENGINE_PROFILE, inspect, result.geometry)).toMatchObject({ outcome: "pdf" });
    expect(await verifyOptionalPdf(result.pdfObservation, Buffer.from("different PNG"), ORDINARY_PAGE_ENGINE_PROFILE, inspect, result.geometry)).toMatchObject({ outcome: "raster_only", reason: "unsupported_geometry" });
    if (result.pdfObservation.outcome !== "pdf") throw new Error("missing fixture PDF");
    expect(result.pdfObservation.words.map(w => w.text)).not.toContain("Middle");
  });
  it("extends to the chosen passage and keeps highlights in the same raster", async () => {
    const capture = createOrdinaryPageEngineCapture({ engine: fakePageCaptureEngine(), authorizeScope: qualify, inspect });
    const result = await capture({ ...request, quote: { text: "Middle marker" } });
    if (result.kind !== "engine") throw new Error(JSON.stringify(result));
    expect(result.geometry.viewport.height * .75).toBeGreaterThan(8000);
    expect(result.geometry.viewport.height * .75).toBeLessThanOrEqual(14400);
    expect(result.highlightRects).toHaveLength(2);
    expect(result.highlightRects[0]!.y).toBeGreaterThan(4000);
  });
  it("uses guarded Chrome when missing, but never after a policy denial", async () => {
    const capture = createOrdinaryPageEngineCapture({ authorizeScope: qualify, inspect });
    expect(await capture(request)).toEqual({ kind: "chrome", reason: "not_qualified" });
    const engine = fakePageCaptureEngine();
    const blocked = createOrdinaryPageEngineCapture({ engine, authorizeScope: qualify, inspect });
    expect(await blocked({ ...request, url: "https://fixture.example/blocked-frame" })).toEqual({ kind: "refused", reason: "blocked_address" });
    expect(await blocked({ ...request, url: "https://www.youtube.com/watch?v=fixture0123" })).toEqual({ kind: "refused", reason: "page_refused" });
  });
  it("refuses PDF when positive scope or independently checked text is absent", async () => {
    const verifier = vi.fn(inspect);
    const capture = createOrdinaryPageEngineCapture({ engine: fakePageCaptureEngine(), authorizeScope: () => Promise.resolve(false), inspect: verifier });
    expect(await capture({ ...request, url: "https://fixture.example/full-height" })).toMatchObject({ kind: "engine", pdfObservation: { outcome: "raster_only", reason: "scope_unproven" } });
    expect(verifier).not.toHaveBeenCalled();
    const refused = createOrdinaryPageEngineCapture({ engine: fakePageCaptureEngine(), authorizeScope: qualify,
      inspect: async input => ({ ...await inspect(input), textLayerVerified: false }) });
    expect(await refused({ ...request, url: "https://fixture.example/full-height" })).toMatchObject({ kind: "engine", pdfObservation: { outcome: "raster_only", reason: "layout_changed" } });
  });
});
