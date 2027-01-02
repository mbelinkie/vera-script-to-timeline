import { expect, it, vi } from "vitest";
import type { PreviewPictureV2, PreviewSoundV2 } from "@vera/contracts/preview-plan-v2";
import { createPreviewMedia } from "../browser/next/script-preview-media.js";

// #1921: how the preview panel asks the media service of #1919 for files.
const clip = { id: "picture", payloadId: "clip-1", kind: "clip" } as PreviewPictureV2;
const sound = { kind: "clip", pictureId: "picture" } as PreviewSoundV2;
const signal = new AbortController().signal;
interface Asked { action?: string; expectedRevision?: number; handle?: string }

function service(answers: (body: Asked, handle: string) => object | number, bytes: (url: string) => number = () => 206) {
  const asked: Asked[] = [], read: string[] = [];
  let made = 0, revision = 1;
  const problems: string[] = [];
  const media = createPreviewMedia({ projectId: "project", headers: () => ({ "X-VERA-Authoring": "1" }), head: () => ({ revision, digest: `sha256:${revision}`, rowEditRevision: 0 }),
    onProblem: code => { problems.push(code); },
    request: (url, init) => {
      if (typeof init?.body !== "string") { read.push(url); return Promise.resolve(new Response("sound", { status: bytes(url) })); }
      const body = JSON.parse(init.body) as Asked;
      asked.push(body);
      const answer = answers(body, body.handle ?? `h${made += 1}`);
      return Promise.resolve(typeof answer === "number" ? Response.json({ error: "preview_unconfigured" }, { status: answer }) : Response.json(answer));
    } });
  return { media, asked, read, problems, save: () => { revision += 1; } };
}
const ready = (_body: Asked, handle: string) => ({ handle, status: "ready", videoUrl: `/${handle}/video`, photoUrl: null, audioUrl: `/${handle}/sound`, startSeconds: 1.5 });

it("asks for one file per picture, and for a new one after a save", async () => {
  const { media, asked, save } = service(ready);
  expect(await media.picture({ picture: clip, signal })).toMatchObject({ url: "/h1/video", startSeconds: 1.5 });
  await media.picture({ picture: clip, signal });
  expect(asked.map(body => body.action)).toEqual(["prepare"]);
  save();
  expect(await media.picture({ picture: clip, signal })).toMatchObject({ url: "/h2/video", startSeconds: 1.5 });
  await vi.waitFor(() => { expect(asked.map(body => [body.action, body.expectedRevision ?? body.handle])).toEqual([["prepare", 1], ["cancel", "h1"], ["prepare", 2]]); });
});

it("preserves the verified source frame rate for the clip sound clock", async () => {
  const { media } = service((body, handle) => ({
    ...ready(body, handle), sourceFrameRate: { numerator: 24, denominator: 1 },
  }));
  expect(await media.sound({ sound, picture: clip, signal })).toMatchObject({
    url: "preview-clip-sound:clip-1", startSeconds: 1.5, sourceFrameRate: { numerator: 24, denominator: 1 },
  });
});

it("keeps a clip's sound playing when its file has been renewed", async () => {
  const { media, read } = service(ready, url => url.startsWith("/h1/") ? 409 : 206);
  const file = await media.sound({ sound, picture: clip, signal });
  expect(file).toMatchObject({ url: "preview-clip-sound:clip-1", startSeconds: 1.5 });
  expect((await media.fetchSound(file!.url, { signal, headers: { Range: "bytes=0-9" } })).status).toBe(206);
  expect(read).toEqual(["/h1/sound", "/h2/sound"]);
});

it("leaves both video and sound on the plan's in point when the host offers whole-source media", async () => {
  const { media } = service((_body, handle) => ({
    handle, status: "ready", videoUrl: `/${handle}/video`, photoUrl: null, audioUrl: `/${handle}/sound`,
  }));
  expect(await media.picture({ picture: clip, signal })).not.toHaveProperty("startSeconds");
  expect(await media.sound({ sound, picture: clip, signal })).not.toHaveProperty("startSeconds");
});

it("plays a clip from its original while its copy is made, and waits for the sound", async () => {
  vi.useFakeTimers();
  try {
    let polls = 0;
    const { media } = service((body, handle) => body.action === "describe" && (polls += 1) === 2 ? ready(body, handle)
      : { handle, status: "preparing", videoUrl: "/original", photoUrl: null, audioUrl: null, startSeconds: 1.5 });
    expect(await media.picture({ picture: clip, signal })).toMatchObject({ url: "/original", startSeconds: 1.5 });
    const heard = media.sound({ sound, picture: clip, signal });
    await vi.advanceTimersByTimeAsync(4000);
    expect(await heard).toMatchObject({ url: "preview-clip-sound:clip-1" });
  } finally { vi.useRealTimers(); }
});

it("tells a clip with no sound from one that failed, and says why the service refused", async () => {
  const quiet = service((_body, handle) => ({ handle, status: "ready", videoUrl: "/v", photoUrl: null, audioUrl: null }));
  expect(await quiet.media.sound({ sound, picture: clip, signal })).toBeNull();
  expect(quiet.media.silent("picture")).toBe(true);
  const refused = service(() => 404);
  await expect(refused.media.picture({ picture: clip, signal })).rejects.toThrow();
  expect(refused.problems).toEqual(["preview_unconfigured"]);
  await expect(refused.media.picture({ picture: clip, signal })).rejects.toThrow();
  expect(refused.asked).toHaveLength(2);
});

it("waits for the copy when the browser can't show the original, and opens a finished copy again when its address fails", async () => {
  vi.useFakeTimers();
  try {
    const { media, asked } = service((body, handle) => body.action === "describe" ? ready(body, handle)
      : { handle, status: "preparing", videoUrl: "/original", photoUrl: null, audioUrl: null, startSeconds: 1.5 });
    expect(await media.picture({ picture: clip, attempt: 0, signal })).toMatchObject({ url: "/original" });
    const copy = media.picture({ picture: clip, attempt: 1, signal });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await copy).toMatchObject({ url: "/h1/video" });
    const again = media.picture({ picture: clip, attempt: 2, signal });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await again).toMatchObject({ url: "/h2/video" });
    expect(asked.filter(body => body.action === "prepare")).toHaveLength(2);
  } finally { vi.useRealTimers(); }
});

it("never closes a file the player holds, however many copies it makes ahead", async () => {
  const { media, asked } = service(ready);
  const held = await media.picture({ picture: clip, signal });
  await media.warm(Array.from({ length: 80 }, (_, at) => ({ ...clip, payloadId: `later-${at}` })));
  expect(asked.filter(body => body.action === "prepare")).toHaveLength(81);
  await vi.waitFor(() => { expect(asked.filter(body => body.action === "cancel").length).toBeGreaterThanOrEqual(50); });
  expect(asked.some(body => body.action === "cancel" && body.handle === "h1")).toBe(false);
  held!.release!();
});

it("reads an article's pinned raster even for the still fallback and refuses a substituted pin", async () => {
  const hash = "sha256:" + "a".repeat(64);
  const source = { kind: "research_page_revision" as const, researchProjectId: "research", sourceId: "source",
    pageId: "page", revision: 1, revisionHash: hash, captureId: "capture", rasterDigest: hash, width: 1280, height: 4800 };
  const picture = { ...clip, kind: "capture" as const, source, articleNotice: "Cue word was removed" };
  const answer = { pin: { captureId: source.captureId, captureVersion: hash, rasterDigest: hash },
    width: source.width, height: source.height, mimeType: "image/png", base64: "cGljdHVyZQ==" };
  const request = vi.fn(() => Promise.resolve(Response.json(answer)));
  const media = createPreviewMedia({ projectId: "project", headers: () => ({}),
    head: () => ({ revision: 1, digest: hash, rowEditRevision: 0 }), request });
  const file = await media.picture({ picture, signal });
  expect(file?.url).toMatch(/^blob:/);
  expect(request).toHaveBeenCalledWith("/authoring/projects/project/document/page-authoring/article-raster",
    expect.objectContaining({ body: JSON.stringify({ occurrenceId: picture.payloadId, expectedRevision: 1, expectedDigest: hash }) }));
  expect(await (await fetch(file!.url)).text()).toBe("picture");
  file!.release!();
  await expect(fetch(file!.url)).rejects.toThrow();
  answer.pin.captureId = "other";
  expect(await media.picture({ picture, signal })).toBeNull();
  media.close();
});

it("asks for music by its cue, and opens it again after a save without stopping it", async () => {
  const { media, asked, read, save } = service((_body, handle) => ({ handle, status: "ready", videoUrl: null, photoUrl: null, audioUrl: `/${handle}/original` }));
  const music = { kind: "music", id: "cue-1", startFrame: 48 } as PreviewSoundV2;
  const file = await media.sound({ sound: music, picture: null, signal });
  expect(file).toMatchObject({ url: "preview-clip-sound:cue-1" });
  expect(file).not.toHaveProperty("startSeconds");
  expect(asked).toEqual([expect.objectContaining({ action: "prepare", payloadId: "cue-1" })]);
  await media.fetchSound(file!.url, { signal });
  save();
  await media.fetchSound(file!.url, { signal });
  expect(read).toEqual(["/h1/original", "/h2/original"]);
});
