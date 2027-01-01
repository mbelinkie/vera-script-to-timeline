import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  createResearchClient, researchOrigin, resolveProjectName, matchingResearchClipCues, matchingResearchCutTranscript, publicResearchQuote,
  type ResearchProject,
} from "../src/research-clip-client.js";
import { MAX_RESEARCH_AUDIO_BYTES } from "../src/research-music-records.js";
import { snapshotResearchCandidateV2 } from "../src/authoring-v2-research-snapshot.js";
import { noSpeechResearchCandidate, playerResearchCandidate, researchCandidate, researchId } from "./issue-367-fixture.js";

const SECRET = "private-dev-credential-do-not-print";
const PROJECT = researchId(710002);
const CLIP = researchId(710001);

const catalogPage = (clips: unknown, nextCursor: string | null = null) =>
  ({ projectId: PROJECT, clips, nextCursor, syncCursor: "123" });

function fakeService(handler: (url: URL) => Response | Promise<Response>) {
  const calls: { url: URL; init: RequestInit | undefined }[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push({ url, init });
    return handler(url);
  };
  return { request, calls };
}

function client(request: typeof fetch) {
  return createResearchClient({ bearer: SECRET, request });
}

const serviceError = (status: number) => new Response(JSON.stringify({
  error: { code: "upstream", message: SECRET },
}), { status, headers: { "content-type": "application/json" } });

const importedFrom = {
  originProjectId: researchId(720010), originItemId: researchId(720011), originVersion: 7,
  originProjectName: "Stored project", importedBy: researchId(720012),
  importedAt: "2026-08-09T23:30:00Z", operationId: researchId(720013),
};

describe("target catalog import metadata", () => {
  it("preserves optional transcript metadata without changing the immutable snapshot or making origin reads", async () => {
    const native = researchCandidate();
    const imported = { ...native, importProvenance: { ...importedFrom, hidden: SECRET } };
    const fake = fakeService(url => Response.json(url.pathname.endsWith("/clip-catalog") ? catalogPage([imported]) : imported));
    const api = client(fake.request);
    const [listed] = await api.clips(PROJECT);
    expect(listed).toEqual({ ...native, importProvenance: importedFrom });
    expect(await api.clip(PROJECT, CLIP)).toEqual(listed);
    expect(snapshotResearchCandidateV2(listed!)).toEqual(snapshotResearchCandidateV2(native));
    expect(fake.calls.map(({ url }) => url.pathname)).toEqual([
      "/api/authoring/projects/" + PROJECT + "/clip-catalog", "/api/projects/" + PROJECT + "/clips/" + CLIP,
    ]);
    const bad = { ...native, importProvenance: { ...importedFrom, originProjectId: PROJECT } };
    const invalid = client(fakeService(() => Response.json(catalogPage([bad]))).request);
    expect(await invalid.clips(PROJECT)).toEqual([native]);
    const foreign = client(fakeService(() => Response.json(catalogPage([{ ...imported, projectId: importedFrom.originProjectId }]))).request);
    await expect(foreign.clips(PROJECT)).rejects.toThrow("another project");
  });
});

describe("Research project member names", () => {
  const owner = "abcdef12-0000-0000-0000-000000000001";
  const viewer = "abcdef12-0000-0000-0000-000000000002";
  const row = (id: string, displayName: string) => ({
    projectId: PROJECT, userId: id, role: "viewer", version: 1,
    user: { id, handle: SECRET, displayName },
  });

  it("projects viewer and Owner wire rows to only validated ids and names", async () => {
    const fake = fakeService(() => Response.json([
      { ...row(owner.toUpperCase(), "  Dana Pell  "), role: "owner",
        displayName: "Ignored flat name", verifiedEmail: SECRET },
      row(viewer, "Jo O’Neil"),
      row(researchId(710011), "x".repeat(81)),
      row(researchId(710012), "\u202eNo"),
    ]));
    expect(await client(fake.request).members(PROJECT.toUpperCase())).toEqual([
      { userId: owner, displayName: "Dana Pell" },
      { userId: viewer, displayName: "Jo O’Neil" },
    ]);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.url.pathname).toBe("/api/projects/" + PROJECT + "/members");
    expect(fake.calls[0]!.init).toMatchObject({ method: "GET", redirect: "manual",
      headers: { Accept: "application/json", Authorization: "Bearer " + SECRET } });
    expect(fake.calls[0]!.init?.body).toBeUndefined();
  });

  it("omits unsafe or blank names without dropping valid other members", async () => {
    const invalid = ["", "   ", "x".repeat(81), "\tName", "Name\r", "a\nb", "a\u007fb",
      "a\u0085b", "a\u200bb", "a\u202eb", "a\u2028b", "a\u2029b", "a\ud800b", "\ufeffName"];
    const fake = fakeService(() => Response.json([
      ...invalid.map((name, i) => row(researchId(710100 + i), name)),
      row(owner, "  " + "x".repeat(80) + "  "),
      row(viewer, "Élodie 山田 😀"),
    ]));
    expect(await client(fake.request).members(PROJECT)).toEqual([
      { userId: owner, displayName: "x".repeat(80) },
      { userId: viewer, displayName: "Élodie 山田 😀" },
    ]);
  });

  it("rejects structurally malformed rosters atomically and invalid input before transport", async () => {
    const good = row(owner, "Dana Pell");
    for (const body of [null, {}, [good, null], [good, good],
      [good, row(owner.toUpperCase(), "Other")],
      [good, { ...good, userId: viewer }],
      [good, { ...good, user: { ...good.user, id: "invalid" } }],
      [good, { ...good, userId: 7 }], [good, { ...good, projectId: viewer }],
      [good, { ...good, user: { ...good.user, displayName: 7 } }],
      [good, { ...good, user: undefined, displayName: "Flat only" }]]) {
      const fake = fakeService(() => Response.json(body));
      await expect(client(fake.request).members(PROJECT)).rejects.toThrow("invalid member list");
    }
    const fake = fakeService(() => Response.json([]));
    await expect(client(fake.request).members("../elsewhere")).rejects.toThrow("must be a UUID");
    expect(fake.calls).toHaveLength(0);
    expect(await client(fake.request).members(PROJECT)).toEqual([]);
  });

  it("bounds an optional member read even when the transport does not settle", async () => {
    const fake = fakeService(() => new Promise<Response>(() => undefined));
    await expect(client(fake.request).members(PROJECT)).rejects.toThrow("Research is unavailable");
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.init?.signal?.aborted).toBe(true);
  });

  it("keeps transport failures sanitized and never follows redirects", async () => {
    for (const handler of [
      () => serviceError(403), () => serviceError(404), () => serviceError(500),
      () => new Response(SECRET, { status: 302, headers: { Location: "https://example.invalid/" } }),
      () => new Response(SECRET), () => Promise.reject(new Error(SECRET)),
    ]) {
      const fake = fakeService(handler);
      const error = await client(fake.request).members(PROJECT).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain(SECRET);
      expect(fake.calls).toHaveLength(1);
      expect(fake.calls[0]!.init?.redirect).toBe("manual");
    }
  });
});

describe("authorized Research quote records", () => {
  const sourceId = researchId(730000);
  const quoteId = researchId(730001);
  const quote = { id: quoteId, projectId: PROJECT, sourceId, version: 3, kind: "quote",
    createdBy: researchId(730002), topics: ["Engines"], content: {
      text: "The whole original quotation.", latestDisplayText: "The shortened quotation.",
      speaker: "Sam Writer", location: "11", hidden: "upstream-only",
    } };
  const source = { id: sourceId, projectId: PROJECT, kind: "offline",
    bibliography: { title: { value: "The Reference Book" }, authors: { value: ["Jo Author"] } }, details: {} };

  it("loads a bounded page, looks up a shared source once and preserves exact and display text", async () => {
    const fake = fakeService((url) => {
      if (url.pathname.endsWith("/items")) {
        expect([...url.searchParams]).toEqual([["kind", "quote"], ["limit", "21"], ["offset", "40"]]);
        return Response.json(Array.from({ length: 21 }, (_, i) => ({ ...quote, id: researchId(740000 + i) })));
      }
      expect(url.pathname).toBe(`/api/projects/${PROJECT}/sources/${sourceId}`);
      return Response.json(source);
    });
    const page = await client(fake.request).quotes(PROJECT, 40);
    expect(page.nextOffset).toBe(60);
    expect(page.quotes).toHaveLength(20);
    expect(page.quotes[0]).toMatchObject({ researchProjectId: PROJECT, itemVersion: 3,
      sourceTitle: "The Reference Book", speakerName: "Sam Writer", text: quote.content.text,
      displayText: quote.content.latestDisplayText, topics: ["Engines"] });
    expect(page.quotes[0]!.citationText).toContain("Author");
    expect(JSON.stringify(page)).not.toContain("upstream-only");
    expect(fake.calls).toHaveLength(2);
  });

  it("projects only the safe citation styling and actual source subtype", async () => {
    for (const [kind, subtype, expected] of [["offline", "book", "book"], ["offline", "interview", "interview"],
      ["web_page", "book", undefined], ["offline", "unrecognized", undefined]] as const) {
      const fake = fakeService(url => Response.json(url.pathname.includes("/items/") ? quote :
        { ...source, kind, details: { subtype, hidden: SECRET } }));
      const record = await client(fake.request).quote(PROJECT, quoteId);
      const dto = publicResearchQuote(record);
      expect(dto.sourceKind).toBe(kind);
      expect(dto.sourceSubtype).toBe(expected);
      expect(dto.italicSpan).toEqual(record.italicSpan);
      if (expected === "book") expect(dto.italicSpan).not.toBeNull();
      expect(JSON.stringify(dto)).not.toContain(SECRET);
      expect(dto).not.toHaveProperty("details");
    }
  });

  it("refuses a wrong item or source before using it to build a quotation", async () => {
    const wrongId = client(fakeService(() => Response.json({ ...quote, id: sourceId })).request);
    await expect(wrongId.quote(PROJECT, quoteId)).rejects.toThrow("different Library item");
    const wrongSource = client(fakeService((url) =>
      Response.json(url.pathname.includes("/items/") ? quote : { ...source, projectId: sourceId })).request);
    await expect(wrongSource.quote(PROJECT, quoteId)).rejects.toThrow("different Library source");
    const wrongProject = client(fakeService(() => Response.json([{ ...quote, projectId: sourceId }])).request);
    await expect(wrongProject.quotes(PROJECT, 0)).rejects.toThrow("different Library item");
  });

  it.each(["extension", "strip", "pdf"])("reads the exact saved %s passage for this quote", async kind => {
    const captureId = researchId(730003), revisionId = researchId(730004);
    const savedPage = JSON.parse(readFileSync(new URL("./fixtures/research-saved-page-v1.json", import.meta.url), "utf8")) as {
      strips: [string, string]; details: { strips: [{ width: number; height: number }] };
    };
    const bytes = kind === "strip" ? Buffer.from(savedPage.strips[0], "base64") : Buffer.from("synthetic passage bytes");
    const { width, height } = kind === "strip" ? savedPage.details.strips[0] : { width: 80, height: 50 };
    const original = { versionId: "kept-passage-version", sha256: createHash("sha256").update(bytes).digest("hex"),
      byteCount: bytes.length, mimeType: kind === "strip" ? "image/jpeg" : "image/png", width, height };
    const rectangles = [{ x: 1, y: 6, width: 19, height: 23 }, { x: 1, y: 30, width: 12, height: 5 }];
    const project = `/api/projects/${PROJECT}`;
    const query = new URLSearchParams({ quoteId, versionId: original.versionId, sha256: original.sha256 });
    const path = kind === "extension" ? `${project}/extension-captures/${captureId}/assets/passage?revisionId=${revisionId}`
      : kind === "strip" ? `${project}/saved-pages/${captureId}/strips/1?${query}`
        : `${project}/pdfs/${sourceId}/pages/2/picture?${query}`;
    const asset = { ...original, state: "available", path, pixelRectangles: rectangles,
      normalizedRectangles: rectangles.map(rect => ({ x: rect.x / width, y: rect.y / height, width: rect.width / width, height: rect.height / height })),
      ...(kind === "extension" ? { revisionId } : {}) };
    const record = { researchProjectId: PROJECT, sourceId, itemId: quoteId, itemVersion: 3,
      text: quote.content.text, displayText: quote.content.text, citationText: "", italicSpan: null, sourceKind: "web_page" as const };
    const fake = fakeService(url => {
      if (url.pathname.endsWith("/extension-captures")) {
        expect(url.pathname + url.search).toBe(`${project}/sources/${sourceId}/extension-captures?role=top`);
        return Response.json({ captures: [], passagePicture: asset });
      }
      expect(url.pathname + url.search).toBe(path);
      return new Response(bytes, { headers: { "Content-Type": original.mimeType } });
    });
    const kept = await client(fake.request).readQuotePassage(PROJECT, record);
    expect(new Headers(fake.calls[0]?.init?.headers).get("x-vera-quote-id")).toBe(quoteId);
    expect(kept).toMatchObject({ passage: { picture: { ownerId: quoteId, ownerKind: "quote",
      researchProjectId: PROJECT, original }, rectangles }, bytes: new Uint8Array(bytes) });
    if (kind === "extension") expect(kept?.passage.picture.revisionId).toBe(revisionId);
    expect(fake.calls).toHaveLength(2);

    for (const discovery of [[], { captures: [], passagePicture: { state: "none" } },
      { captures: [], passagePicture: { ...asset, pixelRectangles: [] } },
      { captures: [], passagePicture: { ...asset, pixelRectangles: [{ x: width - 1, y: 0, width: 2, height: 1 }] } },
      { captures: [], passagePicture: { ...asset, path: path.replace(project, project + "/other") } }]) {
      const unavailable = fakeService(() => Response.json(discovery));
      expect(await client(unavailable.request).readQuotePassage(PROJECT, record)).toBeNull();
      expect(unavailable.calls).toHaveLength(1);
    }
  });

  it("reads only the exact article top revision from the quote's authorized source", async () => {
    const captureId = researchId(730003);
    const revisionId = researchId(730004);
    const bytes = Buffer.from("kept synthetic bytes");
    const original = { versionId: "kept-object-version",
      sha256: createHash("sha256").update(bytes).digest("hex"), byteCount: bytes.length,
      mimeType: "image/png", width: 8, height: 6 };
    const fake = fakeService((url) => {
      if (url.pathname.endsWith("/extension-captures")) {
        expect(url.pathname).toContain(sourceId);
        return Response.json([{ sourceId, captureId, assets: [
          { role: "passage", revisionId: quoteId, ...original },
          { role: "top", revisionId, ...original, provenance: { kind: "user_supplied", source: "browser_extension" } },
        ] }]);
      }
      expect(url.pathname).toBe(`/api/projects/${PROJECT}/extension-captures/${captureId}/assets/top`);
      expect(url.searchParams.get("revisionId")).toBe(revisionId);
      return new Response(bytes, { headers: { "Content-Type": original.mimeType } });
    });
    const record = { researchProjectId: PROJECT, sourceId, itemId: quoteId, itemVersion: 3,
      text: quote.content.text, displayText: quote.content.text, citationText: "", italicSpan: null, sourceKind: "web_page" as const };
    const kept = await client(fake.request).readQuotePicture(PROJECT, record);
    expect(kept?.picture).toEqual({ researchProjectId: PROJECT, ownerKind: "web_capture", ownerId: captureId, revisionId, original });
    expect(kept?.bytes).toEqual(new Uint8Array(bytes));
    expect(fake.calls).toHaveLength(2);
  });

  it("checks attached picture bytes and rechecks its revision before accepting the pin", async () => {
    const bytes = Buffer.from("kept synthetic bytes");
    const original = { versionId: "kept-object-version",
      sha256: createHash("sha256").update(bytes).digest("hex"), byteCount: bytes.length,
      mimeType: "image/png", width: 8, height: 6 };
    const choice = { researchProjectId: PROJECT, sourceId, itemId: quoteId, itemVersion: 3,
      text: quote.content.text, displayText: quote.content.text, citationText: "", italicSpan: null };
    const revisionId = researchId(730004);
    for (const issue of ["none", "changed-bytes", "changed-revision", "denied"] as const) {
      let reads = 0;
      const fake = fakeService((url) => {
        if (!url.pathname.includes(`/source/${sourceId}`)) return serviceError(404);
        if (url.pathname.endsWith("/original")) {
          if (issue === "denied") return serviceError(403);
          return new Response(issue === "changed-bytes" ? Buffer.alloc(bytes.length) : bytes,
            { headers: { "Content-Type": original.mimeType } });
        }
        reads++;
        return Response.json({ revisionId: issue === "changed-revision" && reads > 1 ? quoteId : revisionId,
          assets: { original } });
      });
      const operation = client(fake.request).readQuotePicture(PROJECT, choice);
      if (issue === "denied") await expect(operation).rejects.toThrow("refused");
      else if (issue !== "none") expect(await operation).toBeNull();
      else expect((await operation)?.picture).toEqual({
        researchProjectId: PROJECT, ownerKind: "source", ownerId: sourceId, revisionId, original,
      });
    }
  });

  it("distinguishes exhausted thumbnail reads from absence, retaining verified fallback and original pins", async () => {
    const choice = { researchProjectId: PROJECT, sourceId, itemId: quoteId, itemVersion: 3,
      text: quote.content.text, displayText: quote.content.text, citationText: "", italicSpan: null };
    const bytes = Buffer.from("synthetic verified thumbnail");
    const original = { versionId: "original", sha256: createHash("sha256").update(bytes).digest("hex"),
      byteCount: bytes.length, mimeType: "image/png", width: 8, height: 6 };
    const thumbnail = { ...original, versionId: "thumbnail" };
    const revisionId = researchId(730004);
    for (const issue of ["absent", "outage", "offline", "advertised-missing", "recheck-missing",
      "changed-revision", "changed-thumbnail", "corrupt", "fallback", "denied-401", "denied-403"] as const) {
      let manifests = 0;
      const fake = fakeService((url) => {
        if (url.pathname.includes(`/source/${sourceId}`)) {
          if (!["fallback", "denied-401", "denied-403"].includes(issue)) return serviceError(404);
          return url.pathname.endsWith("/thumbnail")
            ? new Response(bytes, { headers: { "Content-Type": thumbnail.mimeType } })
            : Response.json({ revisionId, assets: { original, thumbnail } });
        }
        expect(url.pathname).toContain(`/quote/${quoteId}`);
        if (issue === "absent") return serviceError(404);
        if (issue === "outage" || issue === "fallback") return serviceError(503);
        if (issue === "offline") throw new Error(SECRET);
        if (issue === "denied-401") return serviceError(401);
        if (url.pathname.endsWith("/thumbnail") || url.pathname.endsWith("/original")) {
          if (issue === "denied-403") return serviceError(403);
          if (issue === "advertised-missing") return serviceError(404);
          return new Response(issue === "corrupt" ? Buffer.alloc(bytes.length) : bytes,
            { headers: { "Content-Type": thumbnail.mimeType } });
        }
        manifests++;
        if (manifests > 1 && issue === "recheck-missing") return serviceError(404);
        return Response.json({ revisionId: manifests > 1 && issue === "changed-revision" ? quoteId : revisionId,
          assets: { original, thumbnail: manifests > 1 && issue === "changed-thumbnail"
            ? { ...thumbnail, versionId: "replaced" } : thumbnail } });
      });
      const operation = client(fake.request).readQuotePicture(PROJECT, choice, true);
      if (issue === "absent") expect(await operation).toBeNull();
      else if (issue === "fallback") {
        expect(await operation).toMatchObject({ picture: { ownerKind: "source", ownerId: sourceId, revisionId, original },
          bytes: new Uint8Array(bytes) });
      } else if (issue === "denied-401" || issue === "denied-403") {
        await expect(operation).rejects.toMatchObject({ status: issue === "denied-401" ? 401 : 403 });
        expect(fake.calls.some(({ url }) => url.pathname.includes(`/source/${sourceId}`))).toBe(false);
      } else {
        await expect(operation).rejects.toThrow("Research quote picture is unavailable.");
      }
      if (issue === "outage" || issue === "offline" || issue === "corrupt") {
        expect(await client(fake.request).readQuotePicture(PROJECT, choice)).toBeNull();
      }
      expect(fake.calls.every(({ init }) => init?.method === "GET" && init.redirect === "manual")).toBe(true);
    }
  });

  it("bounds stalled thumbnail discovery under the browser deadline and stops fallback", async () => {
    const choice = { researchProjectId: PROJECT, sourceId, itemId: quoteId, itemVersion: 3,
      text: quote.content.text, displayText: quote.content.text, citationText: "", italicSpan: null };
    const fake = fakeService(() => new Promise<Response>(() => undefined));
    await expect(client(fake.request).readQuotePicture(PROJECT, choice, true))
      .rejects.toThrow("Research quote picture is unavailable.");
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.init?.signal?.aborted).toBe(true);
  }, 11_000);

  it("cancels stalled thumbnail manifest, image and recheck bodies without another fallback", async () => {
    const choice = { researchProjectId: PROJECT, sourceId, itemId: quoteId, itemVersion: 3,
      text: quote.content.text, displayText: quote.content.text, citationText: "", italicSpan: null };
    const bytes = Buffer.from("synthetic thumbnail");
    const original = { versionId: "original", sha256: createHash("sha256").update(bytes).digest("hex"),
      byteCount: bytes.length, mimeType: "image/png", width: 8, height: 6 };
    const manifest = { revisionId: researchId(730004), assets: { original, thumbnail: original } };
    for (const stallAt of [1, 2, 3]) {
      const controller = new AbortController();
      let calls = 0;
      let cancelled = false;
      const fake = fakeService((url) => {
        calls++;
        if (calls === stallAt) {
          const stream = new ReadableStream<Uint8Array>({
            pull() { setTimeout(() => controller.abort(new Error(SECRET)), 20); },
            cancel() { cancelled = true; return new Promise<void>(() => undefined); },
          });
          return new Response(stream, { headers: { "Content-Type":
            url.pathname.endsWith("/thumbnail") ? "image/png" : "application/json" } });
        }
        return url.pathname.endsWith("/thumbnail")
          ? new Response(bytes, { headers: { "Content-Type": "image/png" } }) : Response.json(manifest);
      });
      await expect(client(fake.request).readQuotePicture(PROJECT, choice, true, controller.signal))
        .rejects.toThrow("Research quote picture is unavailable.");
      expect(fake.calls).toHaveLength(stallAt);
      expect(fake.calls.every(({ init }) => init?.signal?.aborted)).toBe(true);
      expect(cancelled).toBe(true);
    }
  });

  it("preserves article-top fallback while distinguishing discovery 404 from advertised top failure", async () => {
    const captureId = researchId(730003);
    const revisionId = researchId(730004);
    const bytes = Buffer.from("synthetic article top");
    const original = { versionId: "top", sha256: createHash("sha256").update(bytes).digest("hex"),
      byteCount: bytes.length, mimeType: "image/png", width: 8, height: 6 };
    const choice = { researchProjectId: PROJECT, sourceId, itemId: quoteId, itemVersion: 3,
      text: quote.content.text, displayText: quote.content.text, citationText: "", italicSpan: null, sourceKind: "web_page" as const };
    for (const issue of ["absent", "discovery-outage", "top-missing", "fallback", "top-denied", "valid"] as const) {
      const fake = fakeService((url) => {
        if (url.pathname.endsWith("/extension-captures")) {
          if (issue === "absent") return serviceError(404);
          if (issue === "discovery-outage") return serviceError(503);
          return Response.json([{ sourceId, captureId, assets: [{ role: "top", revisionId, ...original,
            provenance: { kind: "user_supplied", source: "browser_extension" } }] }]);
        }
        if (url.pathname.endsWith("/assets/top")) {
          expect(url.searchParams.get("revisionId")).toBe(revisionId);
          if (issue === "top-denied") return serviceError(403);
          if (issue !== "valid") return serviceError(404);
          return new Response(bytes, { headers: { "Content-Type": original.mimeType } });
        }
        if (issue !== "fallback" && issue !== "top-denied") return serviceError(404);
        return url.pathname.endsWith("/thumbnail") ? new Response(bytes, { headers: { "Content-Type": original.mimeType } })
          : Response.json({ revisionId, assets: { original, thumbnail: original } });
      });
      const operation = client(fake.request).readQuotePicture(PROJECT, choice, true);
      if (issue === "absent") expect(await operation).toBeNull();
      else if (issue === "valid" || issue === "fallback") expect(await operation).toMatchObject({
        picture: { ownerKind: issue === "valid" ? "web_capture" : "quote", revisionId }, bytes: new Uint8Array(bytes),
      });
      else if (issue === "top-denied") {
        await expect(operation).rejects.toMatchObject({ status: 403 });
        expect(fake.calls).toHaveLength(2);
      } else await expect(operation).rejects.toThrow("Research quote picture is unavailable.");
    }
  });
});

describe("Research GET-only transport", () => {
  it("accepts bare loopback origins and rejects remote, embedded credentials, paths and other schemes", () => {
    expect(researchOrigin()).toBe("http://127.0.0.1:43111");
    expect(researchOrigin("http://localhost:43111/")).toBe("http://localhost:43111");
    expect(researchOrigin("http://[::1]:43111")).toBe("http://[::1]:43111");
    expect(researchOrigin("https://127.0.0.1:43111")).toBe("https://127.0.0.1:43111");
    for (const invalid of [
      "https://research.example.com", "http://192.168.1.2:43111", "http://127.0.0.2",
      "http://localhost.evil.test", "http://[::2]:43111", "file:///etc/passwd",
      "ftp://127.0.0.1:43111", "http://user:secret@localhost:43111",
      "http://localhost:43111/api", "http://localhost:43111/?q=1", "http://localhost:43111/#fragment",
      "not a URL", "",
    ]) {
      expect(() => researchOrigin(invalid)).toThrow("Research URL must be a bare loopback HTTP origin.");
    }
  });

  it("requires a well-formed dev bearer and never includes it in setup errors", () => {
    for (const bearer of [undefined, "", " \t ", `abc\r\n${SECRET}`]) {
      expect(() => createResearchClient({ bearer })).toThrow("Set VERA_RESEARCH_BEARER");
    }
    expect(() => createResearchClient({ bearer: SECRET, url: `http://${SECRET}.example.org` }))
      .toThrow("bare loopback HTTP origin");
  });

  it("fetches visible project summaries via GET with manual redirects and auth only to loopback", async () => {
    const visible = [{ id: PROJECT, name: "Field Research", currentUserRole: "viewer", memberCount: 1 }];
    const fake = fakeService(() => Response.json(visible));
    expect(await client(fake.request).projects()).toEqual(visible);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.url.toString()).toBe("http://127.0.0.1:43111/api/projects");
    expect(fake.calls[0]!.init?.method).toBe("GET");
    expect(fake.calls[0]!.init?.redirect).toBe("manual");
    expect(fake.calls[0]!.init?.headers).toEqual({
      Accept: "application/json", Authorization: `Bearer ${SECRET}`,
    });
    expect(fake.calls[0]!.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("resolves exact case-insensitive names or UUIDs, and lists choices for no/ambiguous match", () => {
    const visible: ResearchProject[] = [
      { id: PROJECT, name: "Field Research" },
      { id: researchId(710010), name: "Other" },
      { id: researchId(710011), name: "FIELD RESEARCH" },
    ];
    expect(resolveProjectName(PROJECT.toUpperCase(), [])).toBe(PROJECT);
    expect(resolveProjectName("other", visible)).toBe(researchId(710010));
    expect(() => resolveProjectName("Field Research", visible)).toThrow(/Several Research projects.*Field Research/);
    expect(() => resolveProjectName("missing", visible)).toThrow(/No visible Research project.*Other/);
    expect(() => resolveProjectName("missing", [])).toThrow(/\(none\)/);
    expect(() => resolveProjectName("field", visible)).toThrow(/No visible Research project/);
    const tainted = [{ id: PROJECT, name: "Other\n\u001b[31m" }];
    expect(() => resolveProjectName("missing", tainted)).toThrow(/Other {2}\[31m/);
    const misleading = [{ id: PROJECT, name: "Other\u202e\u2028Name" }];
    expect(() => resolveProjectName("missing", misleading)).toThrow("Other  Name");
  });

  it("rejects invalid project-list DTOs rather than trusting the response", async () => {
    for (const body of [null, {}, { projects: [] }, [{ id: "not-a-uuid", name: "X" }],
      [{ id: PROJECT, name: "" }], [{ id: PROJECT, name: 123 }], [null],
    ]) {
      await expect(client(fakeService(() => Response.json(body)).request).projects())
        .rejects.toThrow("Research returned an invalid project list.");
    }
  });

  it("fetches a clip list and a selected clip with exact project/clip identity", async () => {
    const candidate = researchCandidate();
    const initial = structuredClone(candidate);
    const fake = fakeService((url) => {
      if (url.pathname.endsWith("/clip-catalog")) return Response.json(catalogPage([candidate]));
      return Response.json(candidate);
    });
    const api = client(fake.request);
    expect(await api.clips(PROJECT)).toEqual([candidate]);
    expect(await api.clip(PROJECT, CLIP)).toEqual(candidate);
    expect(candidate).toEqual(initial);
    expect(fake.calls.map(({ url }) => url.pathname)).toEqual([
      `/api/authoring/projects/${PROJECT}/clip-catalog`,
      `/api/projects/${PROJECT}/clips/${CLIP}`,
    ]);
    expect(fake.calls.every(({ init }) => init?.method === "GET" && init.redirect === "manual"))
      .toBe(true);
  });

  it("keeps the supported list and reports player-marked overlap as unsupported (#1832)", async () => {
    const valid = researchCandidate();
    const explicit = { ...valid, selection: { ...valid.selection, selectionType: "transcript_range" } };
    const player = playerResearchCandidate();
    const noSpeech = { ...noSpeechResearchCandidate(), id: researchId(710031) };
    const speech = { ...player, id: researchId(710032), selection: { ...player.selection, speechStatus: "speech" } };
    const attached = { ...speech, id: researchId(710033), selection: { ...speech.selection,
      transcriptAttachment: { ...valid.selection, transcriptStartMs: 1300, transcriptEndMs: 1700,
        exportStartMs: 1000, exportEndMs: 2000, selectionType: "transcript_range" } } };
    for (const rows of [[valid, player], [player, explicit], [noSpeech, speech, attached], [player], []]) {
      const api = client(fakeService(() => Response.json(catalogPage(rows))).request);
      const supported = rows.filter(row => row === valid || row === explicit);
      expect(await api.clips(PROJECT)).toEqual(supported);
      expect(await api.countCandidates(PROJECT)).toEqual(rows.map(row =>
        row === valid || row === explicit ? { kind: "transcript", candidate: row } :
          { kind: "unsupported", clipId: row.id, clipVersion: row.version }));
    }
    for (const row of [player, noSpeech, speech, attached,
      { ...valid, selection: { ...valid.selection, selectionType: "player_time_range" } },
      { ...valid, selection: { ...valid.selection, selectionType: "other" } }]) {
      await expect(client(fakeService(() => Response.json(row)).request).clip(PROJECT, row.id))
        .rejects.toThrow("Research returned an invalid logged clip.");
    }
  });

  it("fails the entire list and count on malformed, foreign, unknown or duplicate rows", async () => {
    const valid = researchCandidate();
    const player = playerResearchCandidate();
    const noSpeech = noSpeechResearchCandidate();
    const attachment = { ...valid.selection, transcriptStartMs: 1300, transcriptEndMs: 1700,
      exportStartMs: 1000, exportEndMs: 2000 };
    for (const bad of [
      { ...player, projectId: researchId(710031) },
      { ...player, id: "nope" }, { ...player, version: 0 },
      { ...player, catalogVideoId: "nope" },
      { ...player, video: { ...player.video, canonicalUrl: "not a URL" } },
      { ...player, id: valid.id.toUpperCase() },
      { ...player, selection: { ...player.selection, sourceEndMs: 1 } },
      { ...player, selection: { ...player.selection, exportStartMs: 1300 } },
      { ...player, selection: { ...player.selection, exportEndMs: 1700 } },
      { ...player, selection: { ...player.selection, sourceStartMs: 1.5 } },
      { ...player, selection: { ...player.selection, origin: "other" } },
      { ...player, selection: { ...player.selection, speechStatus: "unknown" } },
      { ...player, selection: { ...player.selection, speechStatus: "no_speech" } },
      { ...noSpeech, selection: { ...noSpeech.selection, speechStatus: "speech" } },
      { ...noSpeech, selection: { ...noSpeech.selection, noSpeechAttestation: {
        ...noSpeech.selection.noSpeechAttestation, actor: { ...noSpeech.selection.noSpeechAttestation.actor, handle: "!!" },
      } } },
      { ...noSpeech, selection: { ...noSpeech.selection, noSpeechAttestation: {
        ...noSpeech.selection.noSpeechAttestation, attestedAt: "not a timestamp",
      } } },
      { ...player, selection: { ...player.selection, trackId: valid.selection.trackId } },
      { ...player, selection: { ...player.selection, transcriptAttachment: attachment } },
      { ...player, selection: { ...player.selection, speechStatus: "speech",
        transcriptAttachment: { ...attachment, transcriptStartMs: 1100 } } },
      { ...player, selection: { ...player.selection, speechStatus: "speech",
        transcriptAttachment: { ...attachment, exportEndMs: 2100 } } },
      { ...player, selection: { ...player.selection, speechStatus: "speech",
        transcriptAttachment: { ...attachment, endTiming: "derived" } } },
      { ...valid, selection: { ...valid.selection, selectionType: "other" } },
      { ...valid, englishText: undefined }, null,
      { ...valid, id: researchId(710033), projectId: researchId(710032) },
    ]) {
      const api = client(fakeService(() => Response.json(catalogPage([valid, bad]))).request);
      await expect(api.clips(PROJECT)).rejects.toThrow();
      await expect(api.countCandidates(PROJECT)).rejects.toThrow();
    }
    for (const rows of [[player, { ...player, id: player.id.toUpperCase() }], [valid, valid], {}]) {
      const api = client(fakeService(() => Response.json(catalogPage(rows))).request);
      await expect(api.clips(PROJECT)).rejects.toThrow();
      await expect(api.countCandidates(PROJECT)).rejects.toThrow();
    }
  });

  it("reads all compact pages sequentially, including the oldest supported identity", async () => {
    for (const size of [0, 1, 49, 50, 51, 500, 502]) {
      const rows = Array.from({ length: size }, (_, i) => ({
        ...researchCandidate(), id: researchId(900000 + size - i),
        createdAt: "2026-12-01T12:00:00Z",
      }));
      const fake = fakeService(url => {
        expect(url.pathname).toBe(`/api/authoring/projects/${PROJECT}/clip-catalog`);
        expect(url.searchParams.get("limit")).toBe("50");
        const cursor = url.searchParams.get("cursor");
        const offset = cursor ? Number(cursor.slice("pageoffset".length)) : 0;
        const next = offset + 50;
        return Response.json(catalogPage(rows.slice(offset, next), next < size ? "pageoffset" + next : null));
      });
      expect(await client(fake.request).clips(PROJECT)).toEqual(rows);
      expect(fake.calls).toHaveLength(Math.max(1, Math.ceil(size / 50)));
      expect(await client(fake.request).countCandidates(PROJECT)).toEqual(rows.map(candidate => ({ kind: "transcript", candidate })));
    }
  });

  it("rejects every late-page failure for both list and count, and never follows cursor URLs", async () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ ...researchCandidate(), id: researchId(900100 + i) }));
    const player = playerResearchCandidate();
    const cursor = "pageoffset50";
    for (const invalidFirst of [
      { ...catalogPage([]), syncCursor: "0123" },
      { ...catalogPage([]), syncCursor: "-1" },
      { ...catalogPage([]), syncCursor: undefined },
      catalogPage([], cursor),
    ]) {
      const api = client(fakeService(() => Response.json(invalidFirst)).request);
      await expect(api.clips(PROJECT)).rejects.toThrow();
      await expect(api.countCandidates(PROJECT)).rejects.toThrow();
    }
    for (const late of [
      { ...catalogPage([player]), projectId: researchId(900001) },
      catalogPage([{ ...player, projectId: researchId(900002) }]),
      catalogPage([{ ...player, selection: { ...player.selection, sourceEndMs: 0 } }]),
      catalogPage([{ ...rows[0], id: rows[0]!.id.toUpperCase() }]),
      { ...catalogPage([player]), nextCursor: undefined },
      catalogPage([], "pageoffset100"),
      catalogPage([]),
      catalogPage(Array.from({ length: 51 }, (_, i) => ({ ...researchCandidate(), id: researchId(901000 + i) }))),
      [player],
      catalogPage(rows.map((r, i) => ({ ...r, id: researchId(900200 + i) })), cursor),
      catalogPage([player], "pageoffset100"),
      catalogPage(rows.map((r, i) => ({ ...r, id: researchId(902000 + i) })), "https://example.invalid"),
      { ...catalogPage([player]), syncCursor: "124" },
      { ...catalogPage([player]), syncCursor: "0123" },
      { ...catalogPage([player]), syncCursor: 123 },
      { ...catalogPage([player]), extra: true },
      403, 404, 409,
    ]) {
      const fake = fakeService(url => !url.searchParams.has("cursor")
        ? Response.json(catalogPage(rows, cursor))
        : typeof late === "number" ? serviceError(late) : Response.json(late));
      const api = client(fake.request);
      await expect(api.clips(PROJECT)).rejects.toThrow();
      await expect(api.countCandidates(PROJECT)).rejects.toThrow();
      expect(fake.calls).toHaveLength(4);
    }
    const fake = fakeService(url => Response.json(url.searchParams.has("cursor")
      ? catalogPage([player]) : catalogPage(rows, cursor)));
    expect(await client(fake.request).clips(PROJECT)).toEqual(rows);
    expect(await client(fake.request).countCandidates(PROJECT)).toHaveLength(51);
  });

  it("rejects an oversized catalog body before JSON parsing", async () => {
    let cancelled = false;
    const chunk = new Uint8Array(1024 * 1024).fill(32);
    let chunks = 0;
    // Valid JSON with leading whitespace, not a never-ending invalid stream.
    // Without the byte guard the body would parse as an empty catalog.
    const fake = fakeService(() => new Response(new ReadableStream({
      pull(stream) {
        if (chunks++ < 33) stream.enqueue(chunk);
        else {
          stream.enqueue(new TextEncoder().encode(JSON.stringify(catalogPage([]))));
          stream.close();
        }
      },
      cancel() { cancelled = true; },
    })));
    await expect(client(fake.request).clips(PROJECT)).rejects.toThrow("Research returned invalid JSON.");
    expect(cancelled).toBe(true);
    expect(fake.calls).toHaveLength(1);
  });

  it("cancels a noncooperative later page without exposing the first page", async () => {
    for (const method of ["clips", "countCandidates"] as const) {
      const controller = new AbortController();
      const rows = Array.from({ length: 50 }, (_, i) => ({ ...researchCandidate(), id: researchId(900300 + i) }));
      const fake = fakeService(url => {
        if (!url.searchParams.has("cursor")) return Response.json(catalogPage(rows, "pageoffset50"));
        controller.abort();
        return new Promise<Response>(() => {});
      });
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      try {
        const outcome = await Promise.race([
          client(fake.request)[method](PROJECT, controller.signal).then(
            () => "resolved", () => "rejected"),
          new Promise<string>(resolve => { watchdog = setTimeout(() => resolve("stalled"), 1000); }),
        ]);
        expect(outcome).toBe("rejected");
      } finally {
        clearTimeout(watchdog);
      }
      expect(fake.calls).toHaveLength(2);
      expect(fake.calls[1]?.init?.signal?.aborted).toBe(true);
      expect(fake.calls[1]?.init?.signal?.reason).toMatchObject({ name: "AbortError" });
    }
  });

  it("refuses invalid IDs before sending a request", async () => {
    const fake = fakeService(() => Response.json([]));
    const api = client(fake.request);
    await expect(api.clips("../another-project")).rejects.toThrow("Research project ID must be a UUID");
    await expect(api.countCandidates("../another-project")).rejects.toThrow("Research project ID must be a UUID");
    await expect(api.clip(PROJECT, "not-a-uuid")).rejects.toThrow("Research project and clip IDs");
    await expect(api.clip("bad-id", CLIP)).rejects.toThrow("Research project and clip IDs");
    expect(fake.calls).toHaveLength(0);
  });

  it("refuses malformed clips and cross-project or cross-clip identities", async () => {
    const valid = researchCandidate();
    for (const malformed of [null, {}, { ...valid, projectId: "bad" },
      { ...valid, selection: { ...valid.selection, transcriptVersion: 0 } },
      { ...valid, englishText: undefined },
    ]) {
      await expect(client(fakeService(() => Response.json(catalogPage([malformed]))).request).clips(PROJECT))
        .rejects.toThrow("Research returned an invalid logged clip.");
    }
    const wrongProject = { ...valid, projectId: researchId(710020) };
    await expect(client(fakeService(() => Response.json(catalogPage([wrongProject]))).request).clips(PROJECT))
      .rejects.toThrow("Research returned a clip from another project.");
    await expect(client(fakeService(() => Response.json(wrongProject)).request).clip(PROJECT, CLIP))
      .rejects.toThrow("Research returned a different clip identity.");
    await expect(client(fakeService(() => Response.json({ ...valid, id: researchId(710021) })).request)
      .clip(PROJECT, CLIP)).rejects.toThrow("Research returned a different clip identity.");
    await expect(client(fakeService(() => Response.json({ clips: [valid] })).request).clips(PROJECT))
      .rejects.toThrow("Research returned an invalid clip list.");
  });

  it("refuses 302/307/308 without following Location, and translates 401/403/404/500 safely", async () => {
    for (const status of [302, 307, 308]) {
      const fake = fakeService(() => new Response(null, {
        status, headers: { Location: `https://${SECRET}.example.net/redirect` },
      }));
      await expect(client(fake.request).projects()).rejects.toThrow("no redirect was followed");
      expect(fake.calls).toHaveLength(1);
      expect(fake.calls[0]!.init?.redirect).toBe("manual");
    }
    for (const [status, message] of [
      [401, "refused the credential or project access"],
      [403, "refused the credential or project access"],
      [404, "project or clip was not found"],
      [500, "could not complete this read-only request"],
    ] as const) {
      await expect(client(fakeService(() => serviceError(status)).request).clips(PROJECT))
        .rejects.toThrow(message);
    }
  });

  it("translates outages, invalid JSON and hostile upstream errors without revealing the bearer", async () => {
    const outage: typeof fetch = () => Promise.reject(new Error(`fetch failed: Authorization: Bearer ${SECRET}`));
    const responses: Array<Promise<unknown>> = [
      client(outage).projects(),
      client(fakeService(() => new Response(`broken JSON with ${SECRET}`)).request).projects(),
      client(fakeService(() => serviceError(403)).request).projects(),
      client(fakeService(() => Response.json([{ id: "wrong", name: SECRET }])).request).projects(),
      client(fakeService(() => Response.json({ ...researchCandidate(), selection: { trackId: SECRET } })).request)
        .clip(PROJECT, CLIP),
    ];
    const results = await Promise.allSettled(responses);
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    const messages = results.map((r) => r.status === "rejected" ? String(r.reason) : "");
    expect(messages.join(" | ")).not.toContain(SECRET);
    expect(messages[0]).toContain("Research is unavailable");
    expect(messages[1]).toContain("Research returned invalid JSON");
  });
});

describe("published transcript cue read", () => {
  const pin = snapshotResearchCandidateV2(researchCandidate());
  function workspace() {
    return {
      schemaVersion: 1, catalogState: "active_verified", projectId: pin.researchProjectId,
      catalogVideoId: pin.catalogVideoId, youtubeVideoId: pin.video.youtubeVideoId,
      english: { track: { id: pin.loggedSelection.trackId, version: pin.loggedSelection.transcriptVersion,
        videoId: pin.video.youtubeVideoId, kind: "english", language: "en", timingPrecision: "word" },
        segments: [
          { id: pin.loggedSelection.firstSegmentId, trackId: pin.loggedSelection.trackId,
            startMs: 1000, endMs: 2000, text: "First" },
          { id: pin.loggedSelection.lastSegmentId, trackId: pin.loggedSelection.trackId,
            startMs: 2000, endMs: 4000, text: "Last" },
          { id: researchId(710025), trackId: pin.loggedSelection.trackId,
            startMs: 4000, endMs: 5000, text: "Not logged" },
        ], tokens: [{ text: "not returned" }],
      },
    };
  }
  it("returns minimal caption intervals only, even from word-timed tracks", async () => {
    const fake = fakeService(() => Response.json(workspace()));
    expect(await client(fake.request).matchedClipCues(pin)).toEqual([
      { startMs: 1000, endMs: 2000, text: "First" }, { startMs: 2000, endMs: 4000, text: "Last" },
    ]);
    expect(fake.calls[0]!.url.pathname).toBe(`/api/projects/${pin.researchProjectId}/videos/${pin.catalogVideoId}/transcript`);
    expect(fake.calls[0]!.url.searchParams.get("preferredLanguage")).toBe("en");
    expect(fake.calls[0]!.init?.method).toBe("GET");
  });
  it("falls back on each identity mismatch, offline/estimated tracks or malformed segments", () => {
    for (const change of [
      (w: ReturnType<typeof workspace>) => { w.projectId = researchId(1); },
      (w: ReturnType<typeof workspace>) => { w.catalogVideoId = researchId(2); },
      (w: ReturnType<typeof workspace>) => { w.youtubeVideoId = "different"; },
      (w: ReturnType<typeof workspace>) => { w.english.track.id = researchId(3); },
      (w: ReturnType<typeof workspace>) => { w.english.track.version++; },
      (w: ReturnType<typeof workspace>) => { w.english.track.videoId = "different"; },
      (w: ReturnType<typeof workspace>) => { w.english.track.language = "es"; },
      (w: ReturnType<typeof workspace>) => { w.english.track.kind = "translation"; },
      (w: ReturnType<typeof workspace>) => { w.english.track.timingPrecision = "estimated"; },
      (w: ReturnType<typeof workspace>) => { w.catalogState = "offline_cached"; },
      (w: ReturnType<typeof workspace>) => { w.english.segments[0]!.trackId = researchId(4); },
      (w: ReturnType<typeof workspace>) => { w.english.segments[0]!.endMs = 1000; },
      (w: ReturnType<typeof workspace>) => { w.english.segments.shift(); },
    ]) {
      const changed = workspace();
      change(changed);
      expect(matchingResearchClipCues(changed, pin)).toBeNull();
    }
  });
  it("bounds the response and refuses invalid JSON", async () => {
    for (const body of ["not JSON", JSON.stringify({ large: "x".repeat(4 * 1024 * 1024) })]) {
      expect(await client(fakeService(() => new Response(body)).request).matchedClipCues(pin)).toBeNull();
    }
  });
});

describe("digest-bound Research cut transcript", () => {
  const pin = snapshotResearchCandidateV2(researchCandidate());
  const version = researchId(710099);
  const clock = {
    schemaVersion: 1 as const,
    transcriptVersionId: version,
    trackId: pin.loggedSelection.trackId,
    trackVersion: pin.loggedSelection.transcriptVersion,
    mediaSha256: "1".repeat(64),
    trackContentSha256: "2".repeat(64),
    alignmentFingerprint: "3".repeat(64),
    alignmentAudioSha256: `sha256:${"4".repeat(64)}`,
    firstFrame: { numerator: 1, denominator: 1 },
    frameDuration: { numerator: 1001, denominator: 24000 },
    frameCount: 96,
  };
  function workspace() {
    const { trackId, transcriptVersion, firstSegmentId, lastSegmentId } = pin.loggedSelection;
    return {
      schemaVersion: 1, catalogState: "active_verified", transcriptVersionId: version,
      projectId: pin.researchProjectId, catalogVideoId: pin.catalogVideoId, youtubeVideoId: pin.video.youtubeVideoId,
      english: {
        track: { id: trackId, version: transcriptVersion, videoId: pin.video.youtubeVideoId,
          contentSha256: clock.trackContentSha256, alignment: { fingerprint: clock.alignmentFingerprint,
            audio: { hash: clock.alignmentAudioSha256, sampleRate: 16000, durationSamples: 120000 } } },
        segments: [
          { id: firstSegmentId, trackId, startMs: 1000, endMs: 1500, text: "First cue" },
          { id: lastSegmentId, trackId, startMs: 1500, endMs: 3000, text: "Second cue" },
        ],
        tokens: [
          { id: researchId(100), segmentId: firstSegmentId, startMs: 1041, endMs: 1084,
            text: "First", alignmentStatus: "acoustic" },
          { id: researchId(101), segmentId: lastSegmentId, startMs: 1510, endMs: 1600,
            text: "Second", alignmentStatus: "acoustic" },
        ],
      },
    };
  }
  it("quantizes acoustic words against the rational cut clock", async () => {
    const service = fakeService(() => Response.json(workspace()));
    expect(await client(service.request).matchedCutTranscript(pin, clock)).toEqual({
      precision: "word", entries: [
        { startFrame: 0, activeStartFrame: 1, endFrame: 3, text: "First" },
        { startFrame: 12, activeStartFrame: 13, endFrame: 15, text: "Second" },
      ],
      sourceTrackRole: "english_only",
      wordEvidence: {
        transcriptVersionId: version, trackId: clock.trackId, trackVersion: clock.trackVersion,
        firstFrame: clock.firstFrame, frameDuration: clock.frameDuration, frameCount: clock.frameCount,
        words: [
          { tokenId: researchId(100), segmentId: pin.loggedSelection.firstSegmentId,
            text: "First", startMs: 1041, endMs: 1084 },
          { tokenId: researchId(101), segmentId: pin.loggedSelection.lastSegmentId,
            text: "Second", startMs: 1510, endMs: 1600 },
        ],
      },
    });
  });
  it("aborts a stalled fetch without exposing the caller's abort reason", async () => {
    const controller = new AbortController();
    const service = fakeService(() => new Promise<Response>(() => {}));
    const pending = client(service.request).matchedCutTranscript(pin, clock, controller.signal);
    controller.abort(new Error(SECRET));
    await expect(pending).rejects.toThrow("Research is unavailable");
    expect(service.calls[0]?.init?.signal?.aborted).toBe(true);
  });

  it("cancels a stalled response body even when an injected fetch ignores its signal", async () => {
    const controller = new AbortController();
    let cancelled = false;
    let started!: () => void;
    const reading = new Promise<void>(resolve => { started = resolve; });
    const stream = new ReadableStream<Uint8Array>({
      pull() { started(); return new Promise<void>(() => {}); },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    const service = fakeService(() => new Response(stream));
    const pending = client(service.request).matchedCutTranscript(pin, clock, controller.signal);
    await reading;
    controller.abort();
    expect(await pending).toBeNull();
    expect(cancelled).toBe(true);
    expect(service.calls[0]?.init?.signal?.aborted).toBe(true);
  });

  it.each([401, 403])("preserves transcript access refusal %s under a live signal", async status => {
    const service = fakeService(() => serviceError(status));
    await expect(client(service.request).matchedCutTranscript(pin, clock, new AbortController().signal))
      .rejects.toMatchObject({ status });
  });

  it("reads the transcript version the cut was made from, not only the video's current one", async () => {
    const service = fakeService(url => Response.json(url.searchParams.get("transcriptVersionId") === clock.transcriptVersionId
      ? workspace() : { ...workspace(), transcriptVersionId: researchId(998) }));
    expect(await client(service.request).matchedCutTranscript(pin, clock)).toMatchObject({ precision: "word" });
    expect(service.calls.map(call => call.url.search))
      .toEqual([`?preferredLanguage=en&transcriptVersionId=${clock.transcriptVersionId}`]);
  });

  it.each([400, 404])("asks an older Research again without the version after %s, and never uses another version's words", async status => {
    let current: object = workspace();
    const service = fakeService(url => url.searchParams.has("transcriptVersionId") ? serviceError(status) : Response.json(current));
    expect(await client(service.request).matchedCutTranscript(pin, clock)).toMatchObject({ precision: "word" });
    expect(service.calls.map(call => call.url.searchParams.has("transcriptVersionId"))).toEqual([true, false]);
    current = { ...workspace(), transcriptVersionId: researchId(998) };
    expect(await client(service.request).matchedCutTranscript(pin, clock)).toBeNull();
  });

  it("does not repeat the read when Research is failing", async () => {
    const service = fakeService(() => serviceError(503));
    await expect(client(service.request).matchedCutTranscript(pin, clock)).rejects.toThrow("could not complete");
    expect(service.calls).toHaveLength(1);
  });

  it("falls back to verified cues for unaligned words or full text for a mismatched identity", () => {
    const partial = workspace();
    partial.english.tokens[0]!.alignmentStatus = "unaligned";
    expect(matchingResearchCutTranscript(partial, pin, clock)).toMatchObject({ precision: "cue" });
    expect(matchingResearchCutTranscript(partial, pin, clock)).not.toHaveProperty("wordEvidence");
    for (const different of [
      { ...clock, transcriptVersionId: researchId(105) },
      { ...clock, trackVersion: clock.trackVersion + 1 },
      { ...clock, trackId: researchId(106) },
      { ...clock, trackContentSha256: "5".repeat(64) },
      { ...clock, alignmentAudioSha256: `sha256:${"6".repeat(64)}` },
      { ...clock, frameCount: 1000 },
    ]) expect(matchingResearchCutTranscript(workspace(), pin, different)).toBeNull();
  });
  it("uses the pinned original track rather than a preferred but different English track", () => {
    const original = workspace();
    const other = workspace().english;
    other.track.id = researchId(999);
    expect(matchingResearchCutTranscript({ ...original, english: other, original: original.english }, pin, clock))
      .toEqual({ ...matchingResearchCutTranscript(original, pin, clock), sourceTrackRole: "original" });
    expect(matchingResearchCutTranscript({ ...original, english: other }, pin, clock)).toBeNull();
    expect(matchingResearchCutTranscript({ ...original, transcriptVersionId: researchId(998) }, pin, clock))
      .toBeNull();
  });
  it("preserves repeated word identity, rejects missing or duplicate IDs and does not estimate timing", () => {
    const repeated = workspace();
    repeated.english.tokens[1]!.text = "First";
    const result = matchingResearchCutTranscript(repeated, pin, clock);
    expect(result?.precision === "word" && result.wordEvidence.words.map(w => [w.tokenId, w.text]))
      .toEqual([[researchId(100), "First"], [researchId(101), "First"]]);
    for (const id of ["", " ", researchId(100)]) {
      const invalid = workspace();
      invalid.english.tokens[1]!.id = id;
      expect(matchingResearchCutTranscript(invalid, pin, clock)).toBeNull();
    }
    // Membership alone is not proof of a stable segment identity.
    const blankSegment = workspace();
    blankSegment.english.segments[0]!.id = " ";
    blankSegment.english.tokens[0]!.segmentId = " ";
    expect(matchingResearchCutTranscript(blankSegment, { ...pin,
      loggedSelection: { ...pin.loggedSelection, firstSegmentId: " " } }, clock)).toBeNull();
    const derived = workspace();
    Object.assign(derived.english.tokens[0]!, { endTiming: "derived" });
    expect(matchingResearchCutTranscript(derived, pin, clock)?.precision).toBe("cue");
    const missing = workspace();
    missing.english.tokens.pop();
    expect(matchingResearchCutTranscript(missing, pin, clock)?.precision).toBe("cue");
    const malformed = workspace();
    malformed.english.tokens[0]!.startMs = 1041.5;
    expect(matchingResearchCutTranscript(malformed, pin, clock)?.precision).toBe("cue");
  });
  it("keeps acoustic words with a shared frame boundary and falls back for overlapping acoustic times", () => {
    const shared = workspace();
    const previous = shared.english.tokens[1]!;
    previous.endMs = 1530;
    shared.english.tokens.push({
      ...previous, id: researchId(102), startMs: 1530, endMs: 1566, text: "Next",
    });
    expect(matchingResearchCutTranscript(shared, pin, clock)).toMatchObject({
      precision: "word", entries: [
        { startFrame: 0, activeStartFrame: 1, endFrame: 3, text: "First" },
        { startFrame: 12, activeStartFrame: 13, endFrame: 13, text: "Second" },
        { startFrame: 12, activeStartFrame: 13, endFrame: 14, text: "Next" },
      ],
      wordEvidence: { words: [
        { tokenId: researchId(100), startMs: 1041 },
        { tokenId: researchId(101), startMs: 1510 },
        { tokenId: researchId(102), startMs: 1530 },
      ] },
    });
    shared.english.tokens[2]!.startMs = 1529;
    expect(matchingResearchCutTranscript(shared, pin, clock)).toMatchObject({ precision: "cue" });
  });
});

describe("kept still catalog metadata", () => {
  const sourceId = researchId(750000);
  const still = { id: researchId(750001), projectId: PROJECT, sourceId, kind: "still", version: 3,
    createdAt: "2026-11-15T12:00:00Z", createdBy: researchId(750002), topics: ["Transport"],
    content: { title: " Harbor still ", credit: "Archive collection", licence: "Test licence", hidden: SECRET } };
  const asset = { versionId: "synthetic-kept", sha256: "a".repeat(64), byteCount: 12,
    width: 8, height: 8, mimeType: "image/png" };
  const manifest = { assets: { original: asset, thumbnail: asset }, provenance: { kind: "file", inputSha256: asset.sha256 } };
  const source = { id: sourceId, projectId: PROJECT, kind: "image", details: {},
    bibliography: { title: { value: "Coastal photographs" } } };

  it("returns validated list metadata and caches shared source titles within the raw page", async () => {
    const entries = Array.from({ length: 13 }, (_, i) => ({ ...still, id: researchId(751000 + i) }));
    const fake = fakeService((url) => {
      if (url.pathname.endsWith("/items")) {
        expect([...url.searchParams]).toEqual([["kind", "still"], ["limit", "13"], ["offset", "24"]]);
        return Response.json(entries);
      }
      if (url.pathname.endsWith("/assets")) {
        if (url.pathname.includes(entries[0]!.id)) return serviceError(404);
        return Response.json(manifest);
      }
      expect(url.pathname).toBe(`/api/projects/${PROJECT}/sources/${sourceId}`);
      return Response.json(source);
    });
    const page = await client(fake.request).stills(PROJECT, 24);
    expect(page.nextOffset).toBe(36);
    expect(page.stills).toHaveLength(11);
    expect(page.stills[0]).toEqual({ researchProjectId: PROJECT, itemId: entries[1]!.id, itemVersion: 3,
      title: "Harbor still", credit: "Archive collection", licence: "Test licence",
      createdAt: still.createdAt, logger: still.createdBy, topics: ["Transport"], sourceTitle: "Coastal photographs" });
    expect(fake.calls.filter(({ url }) => url.pathname.includes("/sources/"))).toHaveLength(1);
    expect(JSON.stringify(page)).not.toContain(SECRET);
  });

  it("keeps list-only metadata out of the saved snapshot and tolerates a missing source title", async () => {
    const fake = fakeService((url) => {
      if (url.pathname.endsWith("/items")) return Response.json([still]);
      if (url.pathname.endsWith("/assets")) return Response.json(manifest);
      if (url.pathname.includes("/sources/")) return serviceError(404);
      return Response.json(still);
    });
    const api = client(fake.request);
    expect((await api.stills(PROJECT, 0)).stills[0]).not.toHaveProperty("sourceTitle");
    const saved = await api.still(PROJECT, still.id, 3);
    expect(saved).toEqual({ researchProjectId: PROJECT, itemId: still.id, itemVersion: 3, sourceId,
      title: "Harbor still", credit: "Archive collection", licence: "Test licence",
      original: asset, provenance: manifest.provenance });
  });

  it("keeps import metadata on the still choice but not its kept asset pin", async () => {
    const imported = { ...still, importProvenance: importedFrom };
    const fake = fakeService(url => Response.json(url.pathname.endsWith("/items") ? [imported] :
      url.pathname.endsWith("/assets") ? manifest : url.pathname.includes("/sources/") ? source : imported));
    const api = client(fake.request);
    expect((await api.stills(PROJECT, 0)).stills[0]).toMatchObject({
      researchProjectId: PROJECT, itemId: still.id, itemVersion: still.version, importProvenance: importedFrom,
    });
    expect(await api.still(PROJECT, still.id, still.version)).not.toHaveProperty("importProvenance");
    expect(fake.calls.every(({ url }) => url.pathname.startsWith("/api/projects/" + PROJECT + "/"))).toBe(true);
  });

  it("keeps valid stills on a page with malformed records and refuses authorization failures", async () => {
    const badAssets = { ...still, id: researchId(752000) };
    const entries = [
      { ...still, id: researchId(752001), createdBy: "invalid" },
      { ...still, id: researchId(752002), createdAt: "invalid" },
      { ...still, id: researchId(752003), topics: [123] },
      badAssets,
      still,
    ];
    const fake = fakeService((url) => {
      if (url.pathname.endsWith("/items")) return Response.json(entries);
      if (url.pathname.includes("/sources/")) return serviceError(503);
      if (url.pathname.includes(badAssets.id)) return Response.json({ assets: {} });
      return Response.json(manifest);
    });
    const page = await client(fake.request).stills(PROJECT, 0);
    expect(page.stills.map(({ itemId }) => itemId)).toEqual([still.id]);
    expect(page.stills[0]).not.toHaveProperty("sourceTitle");
    for (const status of [403, 429, 503]) {
      const unavailable = fakeService((url) => url.pathname.endsWith("/items")
        ? Response.json([still]) : serviceError(status));
      const page = client(unavailable.request).stills(PROJECT, 0);
      if (status === 403) await expect(page).rejects.toMatchObject({ status });
      else await expect(page).rejects.toThrow("Research could not complete this read-only request.");
    }
  });
});

describe("verified Research #83 Audio selections", () => {
  const sourceId = researchId(780000);
  const itemId = researchId(780001);
  const wav = Buffer.alloc(44 + 8000 * 2);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
  const bytes = new Uint8Array(wav);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const content = { title: "Named excerpt", startMs: 100, endMs: 400 };
  const item = { id: itemId, projectId: PROJECT, sourceId, version: 3, kind: "audio", content };
  const source = { id: sourceId, projectId: PROJECT, version: 2, kind: "audio", bibliography: {}, details: {} };
  const manifest = { durationMs: 1000, playbackDurationMs: 1000, mimeType: "audio/wav",
    playbackSha256: hash, origin: { kind: "url" }, peaks: Array(256).fill(0.2) };
  const base = { researchProjectId: PROJECT, sourceId, itemId, itemVersion: 3, ...content };

  function fixture(options: {
    entry?: unknown; entries?: unknown[]; asset?: unknown; sourceRecord?: unknown;
    playback?: () => Response; denied?: string; afterPlayback?: unknown;
  } = {}) {
    let played = false;
    return fakeService((url) => {
      const path = url.pathname;
      if (options.denied && path.endsWith(options.denied)) return serviceError(403);
      if (path.endsWith("/items")) return Response.json(options.entries ?? [options.entry ?? item]);
      if (path.includes("/items/")) {
        const listed = options.entries?.find((entry) => typeof entry === "object" && entry !== null &&
          "id" in entry && typeof entry.id === "string" && path.endsWith("/" + entry.id));
        return Response.json(played && options.afterPlayback ? options.afterPlayback : options.entry ?? listed ?? item);
      }
      if (path.includes("/sources/")) return Response.json(options.sourceRecord ?? source);
      if (path.endsWith("/playback")) {
        played = true;
        return options.playback?.() ?? new Response(bytes, { headers: { "Content-Type": manifest.mimeType } });
      }
      return Response.json(options.asset ?? manifest);
    });
  }

  it("keeps import metadata on the audio choice, never on its placement selection", async () => {
    const native = { ...item, content: { ...content, role: "speech" } };
    const imported = { ...native, importProvenance: importedFrom };
    const original = await client(fixture({ entry: native }).request).audioSelection(PROJECT, itemId);
    const fake = fixture({ entry: imported });
    const api = client(fake.request);
    const choice = await api.audioSelection(PROJECT, itemId);
    expect(choice).toEqual({ ...original, importProvenance: importedFrom });
    expect(choice.selection).toEqual(original.selection);
    expect((await api.audioSelections(PROJECT, 0)).audio).toEqual([choice]);
    expect(fake.calls.every(({ url }) => url.pathname.startsWith("/api/projects/" + PROJECT + "/"))).toBe(true);
  });

  it("refuses audio playback above the byte limit in headers or in a streamed body", async () => {
    const entry = { ...item, content: { ...content, role: "music" } };
    expect(MAX_RESEARCH_AUDIO_BYTES).toBe(50 * 1024 * 1024);
    const advertised = fixture({ entry, playback: () => new Response(bytes, {
      headers: { "Content-Type": manifest.mimeType, "Content-Length": String(MAX_RESEARCH_AUDIO_BYTES + 1) },
    }) });
    await expect(client(advertised.request).audioSelection(PROJECT, itemId)).rejects.toMatchObject({ status: 422,
      message: "Invalid kept Research audio headers." });
    // Reuse one chunk so the test does not allocate an oversized media fixture.
    const chunk = new Uint8Array(1024 * 1024);
    let remaining = MAX_RESEARCH_AUDIO_BYTES / chunk.length + 1;
    const streamed = fixture({ entry, playback: () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        if (remaining-- > 0) controller.enqueue(chunk);
        else controller.close();
      },
    }), { headers: { "Content-Type": manifest.mimeType } }) });
    await expect(client(streamed.request).audioSelection(PROJECT, itemId)).rejects.toMatchObject({ status: 422,
      message: "Kept Research audio exceeds its size limit." });
  });

  it.each(["sound_effect", "ambience", "music", "speech"] as const)("verifies a saved %s range and original", async (role) => {
    const fake = fixture({ entry: { ...item, content: { ...content, role } } });
    expect(await client(fake.request).audioSelection(PROJECT, itemId, 3)).toEqual({
      status: "candidate", selection: { ...base, role, sourceVersion: 2, playbackHash: "sha256:" + hash },
    });
    expect(fake.calls.filter(({ url }) => url.pathname.endsWith("/playback"))).toHaveLength(1);
  });

  it("retains only a supplied Speech excerpt and real creation timestamp in the generic reader", async () => {
    const createdAt = "2026-11-28T12:00:00Z";
    const entry = { ...item, createdAt, content: { ...content, role: "speech", text: "Saved spoken words" } };
    expect(await client(fixture({ entry }).request).audioSelection(PROJECT, itemId)).toMatchObject({
      selection: { speechExcerpt: "Saved spoken words", createdAt, role: "speech" },
    });
    const music = { ...entry, content: { ...entry.content, role: "music" } };
    expect(await client(fixture({ entry: music }).request).musicSelections(PROJECT, 0)).toEqual({
      music: [{ status: "candidate", selection: { ...base, sourceVersion: 2, playbackHash: "sha256:" + hash } }], nextOffset: null,
    });
  });

  it("describes an unassigned selection without inferring a role or fetching its original", async () => {
    const fake = fixture();
    const catalog = client(fake.request);
    const unassigned = { ...base, sourceVersion: 2 };
    expect(await catalog.audioSelection(PROJECT, itemId)).toEqual({ status: "unassigned", selection: unassigned });
    expect(await catalog.audioSelections(PROJECT, 0)).toEqual({
      audio: [{ status: "unassigned", selection: unassigned }], nextOffset: null,
    });
    expect(fake.calls.some(({ url }) => url.pathname.endsWith("/playback"))).toBe(false);
    expect(await catalog.audioSelection(PROJECT, itemId, 3, { verifyUnassignedPlayback: true })).toEqual({
      status: "unassigned", selection: { ...unassigned, playbackHash: "sha256:" + hash },
    });
    expect(fake.calls.filter(({ url }) => url.pathname.endsWith("/playback"))).toHaveLength(1);
  });

  it("keeps preview and incomplete or malformed manifests ineligible", async () => {
    for (const [asset, status] of [
      [{ ...manifest, playbackDurationMs: 500, origin: { kind: "file", originalSha256: hash } }, "relink_required"],
      [{ ...manifest, playbackDurationMs: 500 }, "unavailable"],
      [{ ...manifest, durationMs: 300 }, "unavailable"],
      [{ ...manifest, peaks: [] }, "unavailable"],
      [{ ...manifest, playbackSha256: "invalid" }, "unavailable"],
    ] as const) {
      const fake = fixture({ asset, entry: { ...item, content: { ...content, role: "speech" } } });
      expect(await client(fake.request).audioSelection(PROJECT, itemId)).toEqual({
        status, selection: { ...base, role: "speech" },
      });
      expect(fake.calls.some(({ url }) => url.pathname.endsWith("/playback"))).toBe(false);
    }
  });

  it("distinguishes stale revisions, mismatched records and denied reads", async () => {
    const entry = { ...item, content: { ...content, role: "ambience" } };
    await expect(client(fixture({ entry }).request).audioSelection(PROJECT, itemId, 2)).rejects.toMatchObject({ status: 409 });
    await expect(client(fixture({ entry: { ...entry, projectId: sourceId } }).request).audioSelection(PROJECT, itemId)).rejects.toThrow("different Library item");
    await expect(client(fixture({ entry: { ...entry, id: sourceId } }).request).audioSelection(PROJECT, itemId)).rejects.toThrow("different Library item");
    await expect(client(fixture({ entry, sourceRecord: { ...source, projectId: itemId } }).request).audioSelection(PROJECT, itemId)).rejects.toThrow("different Library source");
    await expect(client(fixture({ entry, afterPlayback: { ...entry, version: 4 } }).request).audioSelection(PROJECT, itemId)).rejects.toMatchObject({ status: 409 });
    await expect(client(fixture({ entry, denied: "/playback" }).request).audioSelection(PROJECT, itemId)).rejects.toMatchObject({ status: 403 });
    await expect(client(fixture({ entry, playback: () => new Response("wrong", { headers: { "Content-Type": "audio/wav" } }) }).request)
      .audioSelection(PROJECT, itemId)).rejects.toMatchObject({ status: 422 });
  });

  it("preserves the Music DTO and raw-page offset, including empty filtered pages", async () => {
    const entries = Array.from({ length: 13 }, (_, i) => ({ ...item, id: researchId(780100 + i) }));
    const fake = fixture({ entries });
    expect(await client(fake.request).musicSelections(PROJECT, 24)).toEqual({ music: [], nextOffset: 36 });
    expect(fake.calls[0]?.url.search).toBe("?kind=audio&limit=13&offset=24");
    const named = fixture({ entry: { ...item, content: { ...content, role: "music" } } });
    expect(await client(named.request).musicSelections(PROJECT, 0)).toEqual({ music: [{
      status: "candidate", selection: { ...base, sourceVersion: 2, playbackHash: "sha256:" + hash },
    }], nextOffset: null });
    expect(named.calls.some(({ url }) => url.pathname.endsWith("/playback"))).toBe(false);
  });

  it("isolates an ordinary asset error within a generic page but propagates upstream denial", async () => {
    const entry = { ...item, content: { ...content, role: "music" } };
    const other = { ...item, id: researchId(780002), content: { ...content, role: "speech" } };
    let count = 0;
    const pageFake = fixture({ entries: [entry, other], playback: () => new Response(++count === 1 ? "corrupt" : bytes,
      { headers: { "Content-Type": "audio/wav" } }) });
    expect((await client(pageFake.request).audioSelections(PROJECT, 0)).audio.map(({ status }) => status)).toEqual(["unavailable", "candidate"]);
    await expect(client(fixture({ entries: [entry], denied: "/playback" }).request).audioSelections(PROJECT, 0)).rejects.toMatchObject({ status: 403 });
  });
});

describe("versioned Research clip labels (#2227)", () => {
  it("round trips full canonical notes and tags and verifies one exact inverse", async () => {
    const notes = "Long canonical note ".repeat(80).trim();
    const tags = Array.from({ length: 45 }, (_, i) => "Tag " + i);
    let saved = { ...researchCandidate(), notes, tags };
    const calls: { method: string | undefined; body: unknown }[] = [];
    const research = client((_input, init) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) as unknown : undefined;
      calls.push({ method: init?.method, body });
      if (init?.method === "PATCH") {
        if (typeof init.body !== "string") throw new Error("Expected a JSON request body");
        const edit = body as { expectedVersion: number; notes: string; tags: string[] };
        if (edit.expectedVersion !== saved.version) return Promise.resolve(serviceError(409));
        saved = { ...saved, version: saved.version + 1, notes: edit.notes,
          tags: edit.tags.map(tag => tag === "harbor" ? "Harbor" : tag).sort() };
      }
      return Promise.resolve(Response.json(saved));
    });
    const before = saved.version;
    expect(await research.setClipLabel(PROJECT, CLIP, before, "add", "harbor")).toEqual({ version: before + 1, label: "Harbor" });
    expect(calls.map(call => call.method)).toEqual(["GET", "PATCH", "GET"]);
    expect(calls[1]?.body).toEqual({ expectedVersion: before, notes, tags: [...tags, "harbor"] });
    await expect(research.setClipLabel(PROJECT, CLIP, before, "remove", "Harbor")).rejects.toMatchObject({ status: 409 });
    await expect(research.setClipLabel(PROJECT, CLIP, before + 1, "remove", "harbor")).rejects.toMatchObject({ status: 409 });
    expect(await research.setClipLabel(PROJECT, CLIP, before + 1, "remove", "Harbor")).toEqual({ version: before + 2, label: "Harbor" });
    expect(saved.notes).toBe(notes);
    expect([...saved.tags].sort()).toEqual([...tags].sort());
    expect(calls.filter(call => call.method === "PATCH")).toHaveLength(2);
  });

  it("refuses malformed or missing metadata, duplicate normalized labels and changed readback without retry", async () => {
    const candidate = { ...researchCandidate(), notes: "Keep this", tags: ["Ｈarbor"] };
    const fake = fakeService(() => Response.json(candidate));
    await expect(client(fake.request).setClipLabel(PROJECT, CLIP, candidate.version, "add", "Harbor")).rejects.toMatchObject({ status: 409 });
    await expect(client(fake.request).setClipLabel(PROJECT, CLIP, candidate.version, "add", "\u0000")).rejects.toMatchObject({ status: 400 });
    expect(fake.calls).toHaveLength(1);
    const missing = fakeService(() => Response.json(researchCandidate()));
    await expect(client(missing.request).setClipLabel(PROJECT, CLIP, candidate.version, "add", "New")).rejects.toMatchObject({ status: 422 });
    expect(missing.calls).toHaveLength(1);
    let reads = 0, writes = 0;
    const raced = client((_input, init) => {
      if (init?.method === "PATCH") {
        writes++;
        return Promise.resolve(Response.json({ ...candidate, version: candidate.version + 1, tags: [...candidate.tags, "New"] }));
      }
      return Promise.resolve(Response.json(reads++ ? { ...candidate, version: candidate.version + 2, tags: ["Other"] } : candidate));
    });
    // Written, then changed again before the readback: unconfirmed, not "nothing changed".
    const unconfirmed = await raced.setClipLabel(PROJECT, CLIP, candidate.version, "add", "New").catch((error: unknown) => error);
    expect(unconfirmed).toBeInstanceOf(Error);
    expect(unconfirmed).not.toHaveProperty("status");
    expect(writes).toBe(1);
  });
});
