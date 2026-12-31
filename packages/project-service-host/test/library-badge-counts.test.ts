import { expect, it, vi } from "vitest";
import { createResearchClipOccurrenceV2 } from "@vera/contracts/authoring-v2";
import type { ResearchQuoteRecord } from "@vera/contracts/research-clip-client";
import { ProjectAuthError } from "@vera/project-authorization";
import { plainLibraryClip, plainPlayerClip, researchCandidate, researchId } from "../../contracts/test/issue-367-fixture.js";
import { documentFor } from "../../project-documents/test/helpers.js";
import type { AuthoringResearchAccess, AuthoringResearchCatalog } from "../src/authoring.js";
import { handleLibraryBadgeCounts } from "../src/library-badge-counts.js";

const candidate = researchCandidate();
const first = candidate.projectId;
const second = researchId(900002);
const bearer = "Bearer synthetic";
const quote = (n: number, projectId = first): ResearchQuoteRecord => ({
  itemId: researchId(n), researchProjectId: projectId, sourceId: researchId(900003),
  itemVersion: 1, text: "Synthetic words", displayText: "Synthetic words",
  citationText: "Synthetic citation", italicSpan: null,
});

function fixture(timeline = researchId(900001), selected = first) {
  const pin = (projectId: string) => createResearchClipOccurrenceV2({
    rowId: researchId(910001), payloadId: researchId(910002), orderKey: "selected",
    candidate: { ...candidate, projectId },
  });
  const document = documentFor(timeline);
  document.activeDraft.blocks = [pin(selected)];
  const head = { projectId: timeline, revision: 7, digest: "sha256:" + "a".repeat(64), document };
  const catalog = {
    projects: vi.fn<AuthoringResearchCatalog["projects"]>(() => Promise.resolve([
      { id: first, name: "First" }, { id: second, name: "Second" },
    ])),
    clips: vi.fn<AuthoringResearchCatalog["clips"]>(id => Promise.resolve(id === first
      ? [candidate, { ...candidate, id: researchId(900004) }]
      : [{ ...candidate, projectId: second, id: researchId(900008) }])),
    clip: vi.fn<AuthoringResearchCatalog["clip"]>(() => Promise.reject(new Error("Unexpected detail read"))),
    quotes: vi.fn<NonNullable<AuthoringResearchCatalog["quotes"]>>((id, offset) => Promise.resolve(id === first
      ? offset === 0 ? { quotes: [quote(900005)], nextOffset: 1 }
        : { quotes: [quote(900006), quote(900007)], nextOffset: null }
      : { quotes: [quote(900009, second)], nextOffset: null })),
    quotePicture: vi.fn<NonNullable<AuthoringResearchCatalog["quotePicture"]>>(() => Promise.resolve(null)),
    retainedQuotePicture: vi.fn<NonNullable<AuthoringResearchCatalog["retainedQuotePicture"]>>(() => Promise.resolve(null)),
    quoteThumbnail: vi.fn<NonNullable<AuthoringResearchCatalog["quoteThumbnail"]>>(() => Promise.resolve(null)),
  };
  const authorizeTimelineProject = vi.fn<AuthoringResearchAccess["authorizeTimelineProject"]>(() => Promise.resolve());
  const access: AuthoringResearchAccess = { catalog, authorizeTimelineProject };
  const read = vi.fn<(request: Request) => Promise<Response>>(() => Promise.resolve(Response.json(head)));
  const controller = new AbortController();
  // The fixture contains only the public-shaped candidate fields; no transport metadata.
  const run = () => handleLibraryBadgeCounts(new Request(
    "https://synthetic.test/authoring/research/" + timeline + "/library-counts",
    { signal: controller.signal, headers: { authorization: "Bearer browser-forgery" } },
  ), timeline.toUpperCase(), access, read, bearer, clip => clip);
  return { head, catalog, authorizeTimelineProject, access, read, controller, run, pin };
}

async function exact(response: Response, status: number, body: unknown) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual(body);
}

const unavailable = { error: "library_counts_unavailable" };

it("counts full selected catalogs independently across Timeline projects, including unplaced and paginated items", async () => {
  for (const [timeline, selected, counts, offsets] of [
    [researchId(900001), first, { quotes: 3, clips: 2 }, [0, 1]],
    [researchId(900010), second, { quotes: 1, clips: 1 }, [0]],
  ] as const) {
    const h = fixture(timeline, selected);
    const before = structuredClone(h.head);
    await exact(await h.run(), 200, counts);
    expect(h.catalog.clips.mock.calls).toEqual([[selected, expect.any(AbortSignal)]]);
    expect(h.catalog.quotes.mock.calls).toEqual(offsets.map(offset => [selected, offset]));
    expect(h.catalog.projects).toHaveBeenCalledTimes(2);
    expect(h.authorizeTimelineProject).toHaveBeenCalledExactlyOnceWith(timeline.toUpperCase());
    expect(h.read).toHaveBeenCalledTimes(2);
    for (const [request] of h.read.mock.calls) {
      expect(request.method).toBe("GET");
      expect(request.url).toBe("https://synthetic.test/v1/projects/" + timeline + "/document");
      expect(request.headers.get("authorization")).toBe(bearer);
    }
    expect(h.catalog.clip).not.toHaveBeenCalled();
    expect(h.head).toEqual(before);
  }
});

it("counts Library-only and hand-marked clips, which the Library panel lists as cards (#1015)", async () => {
  const h = fixture();
  h.access.catalog.placementCatalog = id => Promise.resolve({ clips: [candidate],
    plainClips: [plainLibraryClip(), plainPlayerClip()].map(clip => ({ ...clip, researchProjectId: id })) });
  await exact(await h.run(), 200, { quotes: 3, clips: 3 });
});

it("counts the script's own project for a person in several before it uses any clip", async () => {
  const h = fixture(first);
  h.head.document.activeDraft.blocks = [];
  await exact(await h.run(), 200, { quotes: 3, clips: 2 });
});

it("distinguishes known zero, missing visibility, ambiguous selection and missing quote port", async () => {
  const h = fixture();
  h.head.document.activeDraft.blocks = [];
  h.catalog.projects.mockResolvedValue([{ id: first, name: "First" }]);
  h.catalog.clips.mockResolvedValue([]);
  h.catalog.quotes.mockResolvedValue({ quotes: [], nextOffset: null });
  await exact(await h.run(), 200, { quotes: 0, clips: 0 });
  h.catalog.projects.mockResolvedValue([]);
  await exact(await h.run(), 503, unavailable);
  h.catalog.projects.mockResolvedValue([{ id: first, name: "First" }, { id: second, name: "Second" }]);
  await exact(await h.run(), 503, unavailable);
  delete h.access.catalog.quotes;
  await exact(await h.run(), 503, unavailable);
  expect(h.catalog.clips).toHaveBeenCalledTimes(1);
});

it("refuses malformed, foreign and unauthorized saved heads before catalog reads", async () => {
  const h = fixture();
  for (const invalid of [
    null, [], { ...h.head, projectId: second },
    { ...h.head, document: { ...h.head.document, projectId: second } },
    { ...h.head, document: { ...h.head.document, schemaVersion: "invalid" } },
    { ...h.head, revision: -1 }, { ...h.head, revision: 1.5 },
    { ...h.head, revision: Number.MAX_SAFE_INTEGER + 1 }, { ...h.head, digest: "wrong" },
  ]) {
    h.read.mockResolvedValueOnce(Response.json(invalid));
    await exact(await h.run(), 503, unavailable);
  }
  h.read.mockResolvedValueOnce(new Response("not JSON"));
  await exact(await h.run(), 503, unavailable);
  for (const status of [401, 403, 404, 500]) {
    h.read.mockResolvedValueOnce(new Response("private upstream detail", { status }));
    await exact(await h.run(), status === 500 ? 503 : status, { error: "saved_script_unavailable" });
  }
  expect(h.catalog.projects).not.toHaveBeenCalled();
  expect(h.catalog.clips).not.toHaveBeenCalled();
  expect(h.catalog.quotes).not.toHaveBeenCalled();
});

it("rejects foreign, duplicate and malformed catalog cards rather than returning partial totals", async () => {
  const h = fixture();
  for (const invalid of [
    { ...candidate, id: researchId(900011), projectId: second },
    { ...candidate, id: candidate.id.toUpperCase() },
    { ...candidate, id: researchId(900004), version: 0 },
  ]) {
    h.catalog.clips.mockResolvedValueOnce([candidate, invalid]);
    await exact(await h.run(), 503, unavailable);
  }
  expect(h.catalog.quotes).not.toHaveBeenCalled();
  for (const invalid of [
    quote(900006, second), { ...quote(900005), itemId: quote(900005).itemId.toUpperCase() },
    { ...quote(900006), text: "" },
  ]) {
    h.catalog.quotes.mockResolvedValueOnce({ quotes: [quote(900005)], nextOffset: 1 })
      .mockResolvedValueOnce({ quotes: [invalid], nextOffset: null });
    await exact(await h.run(), 503, unavailable);
  }
  expect(h.authorizeTimelineProject).not.toHaveBeenCalled();
});

it("refuses nonadvancing, empty advancing and unbounded quote pages without partial results", async () => {
  const h = fixture();
  for (const nextOffset of [0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    h.catalog.quotes.mockResolvedValueOnce({ quotes: [quote(900005)], nextOffset });
    await exact(await h.run(), 503, unavailable);
  }
  h.catalog.quotes.mockResolvedValueOnce({ quotes: [], nextOffset: 1 });
  await exact(await h.run(), 503, unavailable);
  h.catalog.quotes.mockClear().mockImplementation((_id, offset) =>
    Promise.resolve({ quotes: [quote(920000 + offset)], nextOffset: offset + 1 }));
  await exact(await h.run(), 503, unavailable);
  expect(h.catalog.quotes).toHaveBeenCalledTimes(100);
  expect(h.authorizeTimelineProject).not.toHaveBeenCalled();
});

it("rechecks authorization, visibility and selected project after the final page", async () => {
  const h = fixture();
  h.authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
  await exact(await h.run(), 403, { error: "action_not_allowed" });
  expect(h.read).toHaveBeenCalledTimes(1);
  h.catalog.projects.mockResolvedValueOnce([{ id: first, name: "First" }, { id: second, name: "Second" }])
    .mockResolvedValueOnce([{ id: second, name: "Second" }]);
  await exact(await h.run(), 403, { error: "research_project_forbidden" });
  expect(h.read).toHaveBeenCalledTimes(2);
  h.read.mockImplementationOnce(() => Promise.resolve(Response.json(h.head)))
    .mockImplementationOnce(() => Promise.resolve(Response.json({
      ...h.head, document: { ...h.head.document, activeDraft: { blocks: [h.pin(second)], supportingItems: [] } },
    })));
  await exact(await h.run(), 409, { error: "library_counts_stale" });
  h.read.mockImplementationOnce(() => Promise.resolve(Response.json(h.head)))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  await exact(await h.run(), 403, { error: "saved_script_unavailable" });
  h.read.mockImplementationOnce(() => Promise.resolve(Response.json(h.head)))
    .mockImplementationOnce(() => Promise.resolve(Response.json({
      ...h.head, revision: 8, digest: "sha256:" + "b".repeat(64),
      document: { ...h.head.document, title: "Unrelated edit" },
    })));
  await exact(await h.run(), 200, { quotes: 3, clips: 2 });
});

it("redacts unexpected upstream errors and propagates cancellation during pagination", async () => {
  const h = fixture();
  h.catalog.clips.mockRejectedValueOnce(new Error("private catalog secret"));
  await exact(await h.run(), 503, unavailable);
  let started!: () => void;
  const startedPromise = new Promise<void>(resolve => { started = resolve; });
  let finish!: (page: { quotes: ResearchQuoteRecord[]; nextOffset: number | null }) => void;
  const pending = new Promise<{ quotes: ResearchQuoteRecord[]; nextOffset: number | null }>(resolve => { finish = resolve; });
  h.catalog.quotes.mockImplementationOnce(() => { started(); return pending; });
  const result = h.run();
  await startedPromise;
  const reason = new Error("synthetic cancellation");
  h.controller.abort(reason);
  finish({ quotes: [quote(900005)], nextOffset: 1 });
  await expect(result).rejects.toBe(reason);
  expect(h.read.mock.calls.at(-1)?.[0].signal.aborted).toBe(true);
  expect(h.catalog.quotes).toHaveBeenCalledTimes(1);
  expect(h.authorizeTimelineProject).not.toHaveBeenCalled();
});
