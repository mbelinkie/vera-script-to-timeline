import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createResearchClient } from "../src/research-clip-client.js";
import { verifySavedPage, verifySavedPageStrip, verifySavedPageWords, type SavedPage, type SavedPagePinV1 } from "../src/saved-page.js";

// Written by Research's own code, so a different digest rule here fails.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/research-saved-page-v1.json", import.meta.url), "utf8")) as
  { details: SavedPage; words: string; strips: string[] };
const words = Buffer.from(fixture.words), strips = fixture.strips.map(data => Buffer.from(data, "base64"));
const { details } = fixture;
const pin: SavedPagePinV1 = { researchProjectId: details.projectId, sourceId: details.sourceId,
  savedPageId: details.id, digest: "sha256:" + details.sha256 };
const other = "00000000-0000-4000-8000-000000000099";
const base = `/api/projects/${pin.researchProjectId}/saved-pages/${pin.savedPageId}`;

function client(change: Record<string, () => Response> = {}) {
  const bytes = (body: Buffer, type: string) => new Response(new Uint8Array(body), { headers: { "content-type": type } });
  const answers: Record<string, () => Response> = {
    [base]: () => Response.json(details),
    [base + "/words"]: () => bytes(words, "application/json; charset=utf-8"),
    [base + "/strips/0"]: () => bytes(strips[0]!, "image/jpeg"),
    [base + "/strips/1"]: () => bytes(strips[1]!, "image/png"), ...change };
  const asked: string[] = [];
  const request = vi.fn((url: URL | RequestInfo) => {
    const { pathname, search } = new URL(url instanceof Request ? url.url : url);
    asked.push(pathname + search);
    return Promise.resolve(answers[pathname]?.() ?? new Response(null, { status: 404 }));
  });
  return { api: createResearchClient({ bearer: "synthetic", request }), asked };
}

describe("reading a page saved in Research", () => {
  it("returns the exact words and strips, from the pinned page's own addresses", async () => {
    const { api, asked } = client();
    const read = await api.exactSavedPageWords(pin);
    expect(read.page).toEqual(details);
    expect(read.text.words.map(word => word.before + word.text).join("")).toBe("Café crosses\nthe join\n\nשלום עולם");
    for (const index of [0, 1]) expect((await api.exactSavedPageStrip(pin, index)).bytes).toEqual(strips[index]);
    expect(asked).toEqual([base, base + "/words", base, base + "/strips/0", base, base + "/strips/1"]);
  });

  it.each([["project", "researchProjectId"], ["source", "sourceId"], ["page", "savedPageId"]] as const)(
    "refuses another %s before reading any words", async (_name, key) => {
      const wrong = { ...pin, [key]: other };
      // Even a service that answers the wrong address with this page.
      const answers = Object.fromEntries([`/api/projects/${wrong.researchProjectId}/saved-pages/${wrong.savedPageId}`]
        .map(path => [path, () => Response.json(details)]));
      const { api, asked } = client(answers);
      await expect(api.exactSavedPageWords(wrong)).rejects.toThrow("exact pinned version");
      expect(asked).toHaveLength(1);
    });

  it("refuses another version of the same page", async () => {
    await expect(client().api.exactSavedPageWords({ ...pin, digest: "sha256:" + "a".repeat(64) })).rejects.toThrow("exact pinned version");
  });

  it("refuses changed words and changed strips", async () => {
    const changed = (bytes: Buffer, type: string) => () => {
      const copy = Uint8Array.from(bytes); copy[copy.length - 3]! ^= 1;
      return new Response(copy, { headers: { "content-type": type } });
    };
    const { api } = client({ [base + "/words"]: changed(words, "application/json"), [base + "/strips/0"]: changed(strips[0]!, "image/jpeg") });
    await expect(api.exactSavedPageWords(pin)).rejects.toThrow("exact pinned version");
    await expect(api.exactSavedPageStrip(pin, 0)).rejects.toThrow("exact pinned version");
    await expect(api.exactSavedPageStrip(pin, 2)).rejects.toThrow("no such strip");
  });

  it.each([401, 403, 404, 302, 500])("stops at a %i answer", async status => {
    const { api, asked } = client({ [base]: () => new Response(null, { status }) });
    await expect(api.exactSavedPageWords(pin)).rejects.toThrow();
    expect(asked).toEqual([base]);
  });
});

describe("a page's details", () => {
  const change = (edit: (page: { -readonly [K in keyof SavedPage]: unknown }) => void) => {
    const copy = structuredClone(details); edit(copy); return () => verifySavedPage(copy, pin);
  };
  const strip = (index: number, edit: object) => change(page => { page.strips = details.strips.map((s, i) => i === index ? { ...s, ...edit } : s); });
  it.each([
    ["scale", change(page => { page.scale = 1.2501; })],
    ["window width", change(page => { page.viewportWidth = 121; })],
    ["page height", change(page => { page.documentHeight = 4001; })],
    ["warnings", change(page => { page.warnings = []; })],
    ["words' digest", change(page => { page.words = { ...details.words, sha256: "b".repeat(64) }; })],
    ["a strip's digest", strip(1, { sha256: "b".repeat(64) })],
    ["a gap between strips", strip(1, { top: 91 })],
    ["an overlap", strip(1, { top: 89 })],
    ["a missing strip", change(page => { page.strips = details.strips.slice(0, 1); })],
    ["a strip too large", strip(0, { height: 200_000 })],
    ["an unknown field", change(page => { Object.assign(page, { latest: true }); })],
  ])("are refused when they change: %s", (_name, read) => { expect(read).toThrow("exact pinned version"); });

  it("never put the page's words in an error", () => {
    const bad = Buffer.from(fixture.words.replace("crosses", "crossed"));
    let message = "";
    try { verifySavedPageWords(bad, details); } catch (error) { message = String(error); }
    expect(message).toContain("exact pinned version");
    expect(message).not.toMatch(/cross|Café/u);
  });

  it("don't let a strip lie about its size", () => {
    const index = 1, bytes = Buffer.from(strips[index]!);
    const lying = { ...details, strips: details.strips.map((s, i) => i === index ? { ...s, height: 61 } : s) };
    expect(verifySavedPageStrip(bytes, details, index).height).toBe(60);
    expect(() => verifySavedPageStrip(bytes, lying, index)).toThrow("exact pinned version");
  });
});
