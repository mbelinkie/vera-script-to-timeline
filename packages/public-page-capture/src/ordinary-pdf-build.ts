/** Frozen Build entry point for ordinary PDF Spotlight pictures (#1871).
 *
 * A trusted local agent starts this in its own process with one job. Every
 * current-access question and every authorized read goes back to that agent
 * over the private pipe: no token, database, URL or project authority lives
 * here. Only the requested exact Pages are visited, so nothing in this process
 * can start a web capture. No Resolve write lives here. */
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { PrincipalRef } from "@vera/contracts";
import type { CompilerDependenciesV2, OrdinaryPdfDeliveryV1, ScriptDocumentV2 } from "@vera/contracts/v2";
import { createResearchClient } from "@vera/contracts/research-clip-client";
import { readResearchPdfPagePin, type ResearchPdfPagePinV1 } from "@vera/contracts/pdf-page-representation";
import type { EvaluatedRasterGeometry, FrameGeometry, RasterPlannerInput } from "@vera/contracts/pdf-spotlight-raster-planner";
import type { ResearchPdfInspector } from "./authoring-capture.js";
import { sha256 } from "./crypto.js";
import type { OrdinaryPdfMatteSpan } from "./ordinary-pdf-spotlight.js";
import { checkCropUsage, PdfCropRefusal, type PdfCropSandbox } from "./pdf-crop-sandbox.js";
import { PDF_CROP_RENDERER_VERSION, validatePdfBytes, type PdfCropAuthority } from "./pdf-crop-worker.js";
import { PdfSequenceBuildBudget, PdfSequenceRefusal } from "./pdf-spotlight-sequence.js";
import { bindVerifiedOrdinaryPdfOccurrence, preparePublicWebpageVisuals, type WebpagePrepMediaOptions } from "./prep-media.js";

export const ORDINARY_PDF_BUILD_SCHEMA = "vera.ordinary-pdf-build.v1";

export interface OrdinaryPdfBuildRequest {
  readonly payloadId: string;
  readonly source: { readonly kind: "research"; readonly pin: ResearchPdfPagePinV1; readonly mode: "online" | "offline" } |
    { readonly kind: "local"; readonly saved: PdfCropAuthority["saved"] } |
    /** The script itself names the exact saved page. */
    { readonly kind: "saved_page"; readonly mode: "online" | "offline" };
  /** Exact evaluated camera and confirmed words from the trusted host. This
   * module never invents a camera, a word box or a clock. */
  readonly plan: { readonly plannerInput: RasterPlannerInput; readonly cameraFrames: readonly FrameGeometry[];
    readonly mattes: readonly OrdinaryPdfMatteSpan[] };
}
export interface OrdinaryPdfBuildJob {
  readonly schema: typeof ORDINARY_PDF_BUILD_SCHEMA;
  readonly projectRoot: string;
  readonly principal: PrincipalRef;
  readonly document: ScriptDocumentV2;
  readonly occurrenceResolutions: CompilerDependenciesV2["occurrenceResolutions"];
  readonly requests: readonly OrdinaryPdfBuildRequest[];
}
/** One question for the trusted agent. It must throw to refuse. */
export type OrdinaryPdfBuildCall = (method: string, params: readonly unknown[]) => Promise<unknown>;

/** Reads the actual page boxes with the same isolated, pinned parser that draws
 * the crops. A manifest is never evidence of its own geometry. */
export function sandboxPdfInspector(sandbox: PdfCropSandbox, signal?: AbortSignal): ResearchPdfInspector {
  const measured = new Map<string, Awaited<ReturnType<ResearchPdfInspector>>>();
  return async (bytes, pageIndex) => {
    const key = `${sha256(bytes)}:${pageIndex}`;
    const known = measured.get(key);
    if (known) return structuredClone(known);
    // Refuses /UserUnit and concealed object streams, so the default unit holds.
    validatePdfBytes(bytes);
    const { result: info, usage } = await sandbox.run(async session => {
      const version = await session.execute({ tool: "pdfinfo", args: ["-v"], input: Buffer.alloc(0), outputLimit: 8192 });
      if (Buffer.concat([version.stderr, version.stdout]).toString("utf8").split(/\r?\n/u)[0] !==
          `pdfinfo version ${PDF_CROP_RENDERER_VERSION}`) throw new PdfCropRefusal("renderer_version_mismatch");
      const page = String(pageIndex);
      const output = await session.execute({ tool: "pdfinfo", args: ["-f", page, "-l", page, "-box", "-"],
        input: bytes, outputLimit: 64 * 1024 });
      if (output.stderr.length !== 0) throw new PdfCropRefusal("unsupported_pdf");
      return output.stdout.toString("utf8");
    }, signal);
    checkCropUsage(usage);
    const field = (name: string) => new RegExp(`^${name}:[ \\t]*(.*?)[ \\t]*$`, "mu").exec(info)?.[1] ?? "";
    const page = (name: string) => field(`Page[ \\t]+${pageIndex}[ \\t]+${name}`);
    const box = (name: string) => {
      const values = page(name).split(/\s+/u).map(Number);
      if (page(name) === "" || values.length !== 4 || !values.every(Number.isFinite)) throw new PdfCropRefusal("unsupported_pdf_geometry");
      const [left, bottom, right, top] = values as [number, number, number, number];
      return { x: left, y: bottom, width: right - left, height: top - bottom };
    };
    if (!/^\d+$/u.test(field("Pages")) || !/^\d+$/u.test(page("rot"))) throw new PdfCropRefusal("unsupported_pdf_geometry");
    const result = { pageIndex, pageCount: Number(field("Pages")), encrypted: field("Encrypted") !== "no",
      rotation: Number(page("rot")), userUnit: 1, mediaBox: box("MediaBox"), cropBox: box("CropBox") };
    measured.set(key, result);
    return structuredClone(result);
  };
}

const CAPTURE_READS = ["getRevision", "readRasterArtifact", "readRestrictedProvenance",
  "verifyAuthoringUseDecision", "validateAuthoringReference", "readPinnedPdfArtifact"] as const;

export async function buildOrdinaryPdfDeliveries(job: OrdinaryPdfBuildJob, sandbox: PdfCropSandbox | undefined,
  call: OrdinaryPdfBuildCall, signal?: AbortSignal): Promise<{ deliveries: OrdinaryPdfDeliveryV1[]; mediaPaths: Record<string, string> }> {
  const { document, projectRoot, principal } = job;
  const ids = job.requests.map(request => request.payloadId);
  if (job.schema !== ORDINARY_PDF_BUILD_SCHEMA || ids.length === 0 || new Set(ids).size !== ids.length)
    throw new Error("Invalid ordinary PDF Build job.");
  const inspect: ResearchPdfInspector = sandbox ? sandboxPdfInspector(sandbox, signal)
    : () => Promise.reject(new PdfCropRefusal("renderer_unavailable"));
  const captures = Object.fromEntries(CAPTURE_READS.map(method =>
    [method, (...params: unknown[]) => call(`capture.${method}`, params)])) as unknown as PdfCropAuthority["service"];
  // The agent performs each GET with its own credential and exact origin. The
  // placeholder bearer never leaves this process. Every address names an exact
  // revision and manifest digest, so one successful answer serves this whole job:
  // the adapter still verifies the bytes and asks for current access each time.
  const answers = new Map<string, { status: number; contentType: string; body: Buffer }>();
  const researchPages = createResearchClient({ bearer: "held-by-the-build-agent", request: async input => {
    const url = new URL(input instanceof Request ? input.url : input);
    const address = url.pathname + url.search;
    const answer = answers.get(address) ?? await call("research.get", [address]) as { status: number; contentType: string; body: Buffer };
    if (answer.status === 200) answers.set(address, answer);
    return new Response(new Uint8Array(answer.body), { status: answer.status, headers: { "content-type": answer.contentType } });
  } });
  const budget = new PdfSequenceBuildBudget();
  const deliveries: OrdinaryPdfDeliveryV1[] = [];
  const mediaPaths: Record<string, string> = {};
  const never = () => Promise.reject(new Error("A frozen PDF Build cannot capture a web page."));
  for (const { payloadId, source, plan } of job.requests) {
    const frames = new Map<number, EvaluatedRasterGeometry>(plan.cameraFrames.map(sample => [sample.frame, sample.geometry]));
    const evaluateFrame = (_seconds: number, frame: number) => {
      const geometry = frames.get(frame);
      if (!geometry) throw new Error("Ordinary PDF Build has no evaluated camera for a delivered frame.");
      return geometry;
    };
    const options: WebpagePrepMediaOptions = {
      projectId: document.projectId, projectRoot, principal, only: new Set([payloadId]),
      reference: { kind: "draft_occurrence", projectId: document.projectId, resourceId: document.id,
        occurrenceId: payloadId, resourceVersionDigest: document.liveContentHash },
      service: { createCapture: never, getCapture: never, requestCaptureJob: never, getRevision: never,
        selectRevision: never, readRasterArtifact: never },
      ordinaryPdf: { enabled: true, ...(sandbox && { sandbox }), budget, ...(signal && { signal }), requests: new Map([[payloadId, { selection: "new",
        plan: { plannerInput: plan.plannerInput, evaluateFrame, mattes: plan.mattes },
        ...(source.kind === "local" ? { local: { saved: source.saved, service: captures } } : {}) }]]) },
      ...(source.kind === "local" ? { pinnedLocal: captures } : source.kind === "saved_page" ? {
        savedPages: { mode: source.mode, ...(source.mode === "online" && { client: researchPages }), ...(signal && { signal }),
          authorize: async (...params) => { await call("research.authorize", params); } } } : {
        ...(source.mode === "online" ? { researchPages } : {}),
        researchPdf: { pins: new Map([[payloadId, readResearchPdfPagePin(source.pin)]]), mode: source.mode, inspect, ...(signal && { signal }),
          authorize: async (...params) => { await call("research.authorize", params); } } }),
    };
    const { captures: prepared } = await preparePublicWebpageVisuals(document, options);
    const descriptors = job.occurrenceResolutions.filter(item => item.payloadId === payloadId);
    if (prepared.length !== 1 || descriptors.length !== 1) throw new Error("Ordinary PDF Build needs one exact Page occurrence.");
    const bound = await bindVerifiedOrdinaryPdfOccurrence(prepared[0]!, descriptors[0]!);
    deliveries.push(bound.delivery);
    Object.assign(mediaPaths, bound.mediaPaths);
  }
  return { deliveries, mediaPaths };
}

/** Fixed codes only. An error message can hold a path, an address or page text. */
function refusalCode(error: unknown): string {
  return error instanceof PdfCropRefusal || error instanceof PdfSequenceRefusal ? error.code : "preparation_refused";
}
const encode = (value: unknown) => JSON.stringify(value);
const decode = (line: string): unknown => JSON.parse(line, (_key, value: unknown) =>
  value !== null && typeof value === "object" && Object.keys(value).length === 1 && "$bytes" in value &&
    typeof value.$bytes === "string" ? Buffer.from(value.$bytes, "base64") : value);

/** One job per process, one JSON object per line. The first line is the job;
 * later input lines answer this process's numbered questions. */
export async function serveOrdinaryPdfBuild(input: Readable, output: Writable,
  createSandbox: () => PdfCropSandbox, signal?: AbortSignal): Promise<boolean> {
  const lines = createInterface({ input, crlfDelay: Infinity })[Symbol.asyncIterator]();
  const next = async () => {
    const line = await lines.next();
    if (line.done) throw new Error("The Build agent closed the PDF preparation pipe.");
    return decode(line.value);
  };
  const send = (value: unknown) => new Promise<void>((resolve, reject) =>
    output.write(encode(value) + "\n", error => { if (error) reject(error); else resolve(); }));
  let id = 0;
  // The adapter awaits every read, so questions are strictly one at a time.
  const call: OrdinaryPdfBuildCall = async (method, params) => {
    const asked = ++id;
    await send({ id: asked, method, params });
    const reply = await next() as { id?: unknown; result?: unknown; refused?: unknown };
    if (reply.id !== asked || reply.refused !== undefined) throw new Error("The Build agent refused PDF access.");
    return reply.result;
  };
  try {
    const job = await next() as OrdinaryPdfBuildJob;
    // Only a PDF needs the isolated renderer. A saved page is already a picture.
    const sandbox = job.requests.some(({ source }) => source.kind !== "saved_page") ? createSandbox() : undefined;
    await send({ done: await buildOrdinaryPdfDeliveries(job, sandbox, call, signal) });
    return true;
  } catch (error) {
    await send({ refused: refusalCode(error) });
    return false;
  }
}
