import { expect, it } from "vitest";
import { createCardPictures } from "../browser/next/card-pictures.js";
import { researchClipPicture, stillPicturePath } from "../browser/next/clip-pictures.js";
import { paintStillPicture } from "../browser/next/z32-card-renderer.js";
import { z32CardData } from "../browser/next/z32-card-model.js";
import { paintLibraryPicture } from "../browser/next/z41-library-footage.js";
import { footageCatalogCards } from "../browser/next/z41-library-data.js";

const timeline = "00000000-0000-4000-8000-000000000001";
const project = "00000000-0000-4000-8000-000000000002";
const id = "00000000-0000-4000-8000-000000000003";
const video = "aaaaaaaaaaa";
const thumbnail = `https://i.ytimg.com/vi/${video}/mqdefault.jpg`;
const clip = { researchProjectId: project, clipId: id, clipVersion: 2, youtubeVideoId: video };

function reader(status: number, shows = true) {
  const asked: string[] = [];
  const pictures = createCardPictures({ headers: {}, decode: () => Promise.resolve(true),
    probe: url => { asked.push(url); return Promise.resolve(shows); },
    request: path => {
      asked.push(path);
      return Promise.resolve(new Response(new Uint8Array([1]), { status, headers: { "Content-Type": "image/png" } }));
    } });
  return { asked, pictures };
}

it("shows the verified cut's frame, and asks YouTube only when there is none", async () => {
  const path = `/authoring/research/${timeline}/projects/${project}/clips/${id}/picture?version=2`;
  const cut = reader(200);
  expect(await researchClipPicture(cut.pictures, timeline, clip)).toBe("data:image/png;base64,AQ==");
  expect(cut.asked).toEqual([path]);
  const missing = reader(404);
  expect(await researchClipPicture(missing.pictures, timeline, clip)).toBe(thumbnail);
  expect(missing.asked).toEqual([path, thumbnail]);
});

it("does not ask the host for a hand-marked clip's frame", async () => {
  const marked = reader(200);
  expect(await researchClipPicture(marked.pictures, timeline, { ...clip, plain: true })).toBe(thumbnail);
  expect(marked.asked).toEqual([thumbnail]);
});

it("keeps the text tile when neither picture exists", async () => {
  expect(await researchClipPicture(reader(404, false).pictures, timeline, clip)).toBeNull();
  expect(await researchClipPicture(reader(404).pictures, timeline, { ...clip, youtubeVideoId: "../x" })).toBeNull();
});

it("reads a kept still through the host's own still route", async () => {
  const path = stillPicturePath(timeline, { researchProjectId: project, itemId: id, itemVersion: 3 })!;
  expect(path).toBe(`/authoring/research/${timeline}/projects/${project}/stills/${id}/thumbnail?version=3`);
  const kept = reader(200);
  expect(await kept.pictures.loadStillPicture(path)).toBe("data:image/png;base64,AQ==");
  expect(await kept.pictures.loadStillPicture("/authoring/elsewhere")).toBeNull();
  expect(kept.asked).toEqual([path]);
});

it("carries the still's saved identity to its card and the video's to its Library card", () => {
  const still = z32CardData({ payloadId: id, kind: "visual", pictureKind: "image", source: { kind: "media_reference", mediaReferenceId: id },
    researchStill: { researchProjectId: project, itemId: id, itemVersion: 3, title: "Pier" } }, undefined);
  expect(still?.stillPin).toEqual({ researchProjectId: project, itemId: id, itemVersion: 3 });
  const cards = footageCatalogCards(project, [{ id, projectId: project, version: 1, video: { youtubeVideoId: video } }]);
  expect(cards?.[0]?.youtubeVideoId).toBe(video);
});

function tile() {
  const attributes = new Map<string, string>();
  return { attributes, style: {} as Record<string, string>, children: ["Pier"],
    setAttribute: (name: string, value: string) => { attributes.set(name, value); },
    replaceChildren() { this.children = []; } };
}

it("draws the picture into the design's tile, and leaves it alone without one", () => {
  for (const paint of [paintStillPicture, paintLibraryPicture]) {
    const node = tile();
    const card = { isConnected: true, ownerDocument: {}, querySelector: () => node, setAttribute: () => undefined };
    paint(card, null);
    expect(node.style).toEqual({});
    paint(card, thumbnail);
    expect(node.style).toMatchObject({ backgroundImage: `url("${thumbnail}")`, backgroundSize: "cover" });
  }
});

it("asks for a missing cut again when its view is reopened, and keeps an unreadable picture", async () => {
  let status = 404, reads = 0, decodes = false;
  const pictures = createCardPictures({ headers: {}, probe: () => Promise.resolve(true), decode: () => Promise.resolve(decodes),
    request: () => { reads++; return Promise.resolve(new Response(new Uint8Array([1]), { status, headers: { "Content-Type": "image/png" } })); } });
  expect(await researchClipPicture(pictures, timeline, clip, true)).toBe(thumbnail);
  status = 200;
  // A redraw does not ask again; reopening does, until the host answers.
  expect(await researchClipPicture(pictures, timeline, clip)).toBe(thumbnail);
  expect(reads).toBe(1);
  expect(await researchClipPicture(pictures, timeline, clip, true)).toBe(thumbnail);
  expect(await researchClipPicture(pictures, timeline, clip, true)).toBe(thumbnail);
  expect(reads).toBe(2);
  decodes = true;
  const next = { ...clip, clipVersion: 3 };
  status = 404;
  await researchClipPicture(pictures, timeline, next, true);
  status = 200;
  expect(await researchClipPicture(pictures, timeline, next, true)).toBe("data:image/png;base64,AQ==");
  expect(await researchClipPicture(pictures, timeline, next)).toBe("data:image/png;base64,AQ==");
  expect(reads).toBe(4);
});
