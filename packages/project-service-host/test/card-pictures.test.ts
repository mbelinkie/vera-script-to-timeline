import { expect, it } from "vitest";
import { createCardPictures } from "../browser/next/card-pictures.js";

// Research #890: one page sends a request for every footage card in the script.
// Six at once is what a browser does by itself on a direct connection, but not
// through the tunnel, where a long script would fill the person's whole allowance.
it("asks for at most six pictures at once, and still loads every one", async () => {
  let now = 0, most = 0, asked = 0;
  const waiting: (() => void)[] = [];
  const pictures = createCardPictures({ headers: {}, decode: () => Promise.resolve(true), request: async () => {
    asked++;
    most = Math.max(most, ++now);
    await new Promise<void>(resolve => { waiting.push(resolve); });
    now--;
    // One refused and one broken picture must each give their place back.
    if (asked === 3) throw new TypeError("network");
    return new Response(new Uint8Array([1]), { status: asked === 5 ? 429 : 200, headers: { "Content-Type": "image/png" } });
  } });
  const all = Array.from({ length: 40 }, (_, n) => pictures.load("/authoring/research-media", { n }));
  let done = false;
  const finished = Promise.all(all).then(urls => { done = true; return urls; });
  while (!done) {
    waiting.shift()?.();
    await new Promise(resolve => setImmediate(resolve));
  }
  expect(await finished).toHaveLength(40);
  expect((await finished).filter(Boolean).length).toBeGreaterThanOrEqual(38);
  expect({ asked, most }).toEqual({ asked: 40, most: 6 });
});

it("asks for nothing more once the page has let go of the script", async () => {
  let asked = 0;
  const pictures = createCardPictures({ headers: {}, request: (_path, { signal }) => {
    asked++;
    return new Promise<Response>((_, reject) => { signal!.addEventListener("abort", () => { reject(new Error("gone")); }); });
  } });
  const all = Array.from({ length: 10 }, (_, n) => pictures.load("/authoring/research-media", { n }));
  await new Promise(resolve => setImmediate(resolve));
  pictures.dispose();
  expect(await Promise.all(all)).toEqual(Array.from({ length: 10 }, () => null));
  expect(asked).toBe(6);
});

it("retries a refused or dropped quote picture and caches the successful read", async () => {
  const path = "/authoring/research/00000000-0000-4000-8000-000000000001/quote-pictures/00000000-0000-4000-8000-000000000002?revision=00000000-0000-4000-8000-000000000003";
  let reads = 0;
  const pictures = createCardPictures({ headers: {}, decode: () => Promise.resolve(true), request: () => {
    reads++;
    if (reads === 1) return Promise.resolve(new Response(null, { status: 404 }));
    if (reads === 2) return Promise.reject(new TypeError("connection dropped"));
    return Promise.resolve(new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/jpeg" } }));
  } });
  expect(await pictures.loadQuotePicture(path)).toBeNull();
  expect(await pictures.loadQuotePicture(path)).toBeNull();
  expect(await pictures.loadQuotePicture(path)).toBe("data:image/jpeg;base64,AQ==");
  expect(await pictures.loadQuotePicture(path)).toBe("data:image/jpeg;base64,AQ==");
  expect(reads).toBe(3);
});
