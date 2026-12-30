import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { chromium } from "playwright";
import type { DraftOccurrenceReference } from "@vera/contracts";
import type { DocumentView, YouTubePresentationSave } from "@vera/project-documents";
import { researchCandidate } from "../../contracts/test/issue-367-fixture.js";
import { watchPage, watchService, watchTransport, watchUrl, watchWorker } from "../../public-page-capture/test/support/watch-service.js";
import { createPageAuthoringReferencePort } from "../src/page-authoring.js";
import type { YouTubePresentationProjection } from "../src/youtube-presentation-projection.js";
import { accountFixture } from "./account-fixture.js";
import { createPresentationSeed } from "./youtube-presentation-seed-fixture.js";

const cleanup: (() => Promise<void>)[] = [];
export const addCleanup = (close: () => Promise<void>): void => { cleanup.push(close); };
/** Every file that uses the fixture runs this after each test. */
export async function closeWatchAuthoring(): Promise<void> {
  for (const close of cleanup.splice(0).reverse()) await close();
}

/** Authoring with a synthetic watch page's capture service behind it, and no saved capture. */
export async function watchAuthoringFixture(mode: "account" | "qa" = "account", enabled = true) {
  const root = await mkdtemp(join(tmpdir(), "vera-authoring-watch-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const candidate = researchCandidate();
  candidate.video.youtubeVideoId = new URL(watchUrl).searchParams.get("v")!;
  candidate.video.canonicalUrl = watchUrl;
  const { document, infrastructure: { researchCatalog, researchMedia } } = await createPresentationSeed(root, candidate);
  if (!researchCatalog || !researchMedia) throw new Error("The synthetic clip needs a catalog and verified media.");
  const stored = await watchService({
    youtubeWatchCaptureEnabled: enabled,
    authorization: { authorize: (...args) => h.auth.authorize(...args) },
    references: { validate: (...args) => createPageAuthoringReferencePort(h.documents).validate(...args) },
  });
  cleanup.push(() => stored.db.close());
  const { service } = stored;
  // Supply the capture infrastructure only. Authoring selects and reads the page itself.
  const h = await accountFixture(false, undefined, undefined,
    mode === "qa" ? { catalog: researchCatalog, media: () => researchMedia } : undefined,
    undefined, { capture: service }, undefined, undefined, false, undefined, undefined,
    mode === "account" ? { researchMedia, accountResearchCatalog: () => researchCatalog } : undefined, document);
  cleanup.push(h.stop);
  const principal = h.actors.editor!;
  const writeSession = await h.auth.openWriteSession(h.projectId, principal);
  const head = () => h.documents.getDocument(h.projectId, principal);
  const initial = await head();
  const row = initial.document.activeDraft.blocks.find(block => block.type === "visual_only")!;
  const { payloadId } = row.payload;
  const reference: DraftOccurrenceReference = { kind: "draft_occurrence", projectId: h.projectId,
    resourceId: initial.document.id, resourceVersionDigest: initial.document.liveContentHash, occurrenceId: payloadId };
  // The synthetic transport opens no socket. Root CI containers cannot run Chromium with its own sandbox.
  const browserType = process.getuid?.() !== 0 ? chromium : new Proxy(chromium, { get: (target, name) => name === "launch"
    ? (options: Parameters<typeof chromium.launch>[0]) => target.launch({ ...options, chromiumSandbox: false })
    : Reflect.get(target, name) as unknown });
  const runWorker = (html = watchPage({ css: "#player { left: 72px; width: 480px; height: 360px; }" }), pageStatus = 200) =>
    watchWorker(service, watchTransport(html, pageStatus), undefined, undefined, browserType).runOnce();

  const basis = (view: DocumentView) => ({ timelineProjectId: h.projectId, expectedRevision: view.revision,
    expectedDigest: view.digest, expectedRowEditRevision: view.document.rowEditRevision ?? 0 });
  const gesture = (view: DocumentView, enabled: boolean) => ({ ...basis(view), clientMutationId: randomUUID(),
    command: { kind: "edit_youtube_presentation", rowId: row.id, payloadId,
      expectedRowVersion: view.document.activeDraft.blocks.find(block => block.id === row.id)!.version,
      expectedSequenceVersion: null, expectedSlotVersion: null, edit: { kind: "set_enabled", enabled } },
  } satisfies Omit<YouTubePresentationSave, "evidence"> & { timelineProjectId: string });
  const authoringSession = async (): Promise<Record<string, string>> => {
    if (mode === "account") return {};
    const response = await h.request("/authoring/session", "editor", {
      method: "POST", headers: { "x-vera-launch": h.host.authoringLaunchCode! },
    });
    expect(response.status).toBe(200);
    const { sessionProof } = await response.json() as { sessionProof: string };
    return { "x-vera-session": sessionProof };
  };
  let sessionHeaders = await authoringSession();
  const restart = async () => {
    await h.restart();
    sessionHeaders = await authoringSession();
  };
  const post = (route: string, input: object, actor = "editor") => h.request(`/authoring/${route}`, actor,
    { method: "POST", headers: { "content-type": "application/json", "x-vera-write-session": writeSession, ...sessionHeaders },
      body: JSON.stringify(input) });
  const project = async (actor = "editor") => post("research-media",
    { ...basis(await head()), rowId: row.id, payloadId, action: "presentation" }, actor);
  const projection = async () => {
    const response = await project();
    const body = await response.json() as YouTubePresentationProjection;
    expect(response.status, JSON.stringify(body)).toBe(200);
    return body;
  };
  const enable = async (enabled: boolean) => {
    const response = await post("youtube-presentation", gesture(await head(), enabled));
    expect(response.status, await response.text()).toBe(200);
  };
  return { h, initial, head, row, reference, service, principal, gesture, post, project, projection, enable, restart, runWorker };
}
