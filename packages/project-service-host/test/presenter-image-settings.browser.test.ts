import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SettingsView } from "@vera/project-documents";
import jpeg from "jpeg-js";
import { chromium, type Browser, type Page } from "playwright";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

const launch = () => chromium.launch({ headless: true, ...(process.platform === "darwin" ? { channel: "chrome" } : {}) });

type Fixture = Awaited<ReturnType<typeof accountFixture>>;

async function signInPage(browser: Browser, h: Fixture, who: string, errors?: string[]) {
  const context = await browser.newContext();
  await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  if (errors) page.on("pageerror", error => errors.push(error.message));
  return page;
}

async function open(h: Fixture, page: Page) {
  await page.goto(h.origin + "/next/?project=" + h.projectId);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  return openScriptSettings(page);
}

async function openScriptSettings(page: Page) {
  await page.locator("[data-gear]").click();
  await page.locator('[data-set-nav="script"]').click();
  return page.locator('[data-sub="presenter"]');
}

const pickerButton = (onPage: Page, name: string | RegExp = /^(Upload|Replace) image…$/u) =>
  onPage.locator('[data-sub="presenter"]').getByRole("button", { name });
const pick = async (onPage: Page, file: { name: string; mimeType: string; buffer: Buffer }) => {
  const chooser = onPage.waitForEvent("filechooser");
  await pickerButton(onPage).click();
  await (await chooser).setFiles(file);
};

const photo = (color: number, type = "image/png") => {
  const image = new PNG({ width: 160, height: 90 });
  image.data.fill(color);
  for (let alpha = 3; alpha < image.data.length; alpha += 4) image.data[alpha] = 255;
  return { name: type === "image/png" ? "sample.png" : "sample.jpg", mimeType: type,
    buffer: type === "image/png" ? PNG.sync.write(image) : jpeg.encode(image).data };
};

it.each([
  { label: "accepts a 4032×3024 phone-sized JPEG", width: 4032, height: 3024, status: 200 },
  { label: "refuses a JPEG over 16 megapixels", width: 4000, height: 4001, status: 422 },
  { label: "stores the displayed dimensions of a rotated JPEG", width: 160, height: 90, status: 200, rotated: true },
])("$label", async ({ width, height, status, rotated }) => {
  // jpeg-js encodes 4:4:4, the more memory-intensive color sampling used by some cameras.
  let bytes = jpeg.encode({ width, height, data: Buffer.alloc(width * height * 4, 255) }).data;
  if (rotated) {
    // APP1 Exif segment with a big-endian Orientation tag of 6 (90° clockwise).
    const app1 = Buffer.from("ffe100224578696600004d4d002a00000008000101120003000000010006000000000000", "hex");
    bytes = Buffer.concat([bytes.subarray(0, 2), app1, bytes.subarray(2)]);
  }
  expect(bytes.length).toBeLessThan(8 * 1024 * 1024);
  const h = await accountFixture();
  try {
    const path = "/authoring/projects/" + h.projectId;
    const before = await (await h.request(path + "/settings")).json() as SettingsView;
    const response = await h.request(path + "/presenter-image", "owner", {
      method: "POST", body: new Uint8Array(bytes), headers: {
        "Content-Type": "image/jpeg",
        "X-VERA-Image-Name": "synthetic.jpg",
        "X-VERA-Settings-Revision": String(before.settingsRevision),
      },
    });
    expect(response.status).toBe(status);
    const after = await (await h.request(path + "/settings")).json() as SettingsView;
    if (status === 200) {
      expect(after.settings?.presenterStill).toMatchObject(rotated ? { width: height, height: width } : { width, height });
    } else {
      expect(await response.json()).toEqual({ error: "invalid_image" });
      expect(after.settingsRevision).toBe(before.settingsRevision);
    }
  } finally {
    await h.stop();
  }
}, 20_000);

it("saves and replaces the project presenter image, with two read-only retained previews for members", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  const path = "/authoring/projects/" + h.projectId;
  const first = photo(100);
  const second = photo(200, "image/jpeg");
  const read = async (): Promise<SettingsView> => {
    const response = await h.request(path + "/settings");
    expect(response.ok).toBe(true);
    return await response.json() as SettingsView;
  };
  const upload = (who: string, base: number, file = first) => h.request(path + "/presenter-image", who, {
    method: "POST", body: new Uint8Array(file.buffer),
    headers: { "Content-Type": file.mimeType, "X-VERA-Image-Name": file.name, "X-VERA-Settings-Revision": String(base) },
  });
  const errors: string[] = [];
  try {
    browser = await launch();
    const signIn = (who: string) => signInPage(browser!, h, who, errors);
    let page = await signIn("owner");
    let card = await open(h, page);
    expect(await pickerButton(page, "Upload image…").getAttribute("data-ps-na")).toBeNull();
    const previews = async (onPage: Page, expected: typeof first) => {
      const images = onPage.locator('[data-sub="presenter"] img');
      await expect.poll(() => images.evaluateAll(elements => elements.map(el => (el as HTMLImageElement).naturalWidth))).toEqual([160, 160]);
      const boxes = await images.evaluateAll(elements => elements.map(el => ({
        label: (el as HTMLImageElement).alt, src: (el as HTMLImageElement).src, width: el.getBoundingClientRect().width,
      })));
      expect(boxes.map(box => box.label)).toEqual(["Wide presenter preview", "Tight presenter preview"]);
      expect(boxes[1]!.src).toBe(boxes[0]!.src);
      expect(boxes[1]!.width).toBeGreaterThan(boxes[0]!.width);
      const displayed = await images.first().evaluate(image => {
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d")!;
        context.drawImage(image as HTMLImageElement, 0, 0);
        return context.getImageData(0, 0, 1, 1).data[0];
      });
      expect(displayed).toBe(expected.mimeType === "image/png" ? 100 : 200);
      const still = (await read()).settings!.presenterStill!;
      const bytes = await h.request(path + "/presenter-image/" + still.artifactId);
      expect(bytes.headers.get("content-type")).toBe(expected.mimeType);
      expect(Buffer.from(await bytes.arrayBuffer())).toEqual(expected.buffer);
      return still;
    };

    await card.getByRole("img", { name: /Neutral Wide silhouette/u }).waitFor();
    await pick(page, first);
    await card.getByText("Saved.", { exact: true }).waitFor();
    const saved = await previews(page, first);
    expect(saved).toMatchObject({ width: 160, height: 90, provenance: { origin: "local_import", originalFilename: first.name } });
    await page.context().close();
    await h.restart();
    const framing = { wide: { zoomPercent: 110, centerX: 0.51, centerY: 0.53 },
      tight: { zoomPercent: 200, centerX: 0.42, centerY: 0.28 } };
    const beforeFraming = await read();
    await h.documents.patchSetting(h.projectId, h.actors.owner!, {
      clientMutationId: randomUUID(), baseSettingsRevision: beforeFraming.settingsRevision,
      setting: "presenterImage", value: { presenterStill: saved, framingProfile: { ...framing, stillContentHash: saved.contentHash } },
    });
    page = await signIn("owner");
    card = await open(h, page);
    expect(await previews(page, first)).toEqual(saved);
    await pickerButton(page, "Replace image…").waitFor();

    const oversized = { ...first, buffer: Buffer.alloc(8 * 1024 * 1024 + 1) };
    const uploadUrl = h.origin + path + "/presenter-image";
    let attemptedUpload = false;
    await page.route(uploadUrl, route => {
      attemptedUpload = true;
      return route.abort();
    });
    await pick(page, oversized);
    await card.getByRole("alert").getByText("Choose an image no larger than 8 MB.").waitFor();
    expect(attemptedUpload).toBe(false);
    await page.unroute(uploadUrl);
    expect(await previews(page, first)).toEqual(saved);

    await pick(page, { ...first, buffer: Buffer.from("This is not a PNG") });
    await card.getByRole("alert").getByText(/valid PNG or JPEG/u).waitFor();
    expect(await previews(page, first)).toEqual(saved);
    const revision = (await read()).settingsRevision;
    expect((await upload("owner", revision, { ...first, mimeType: "image/svg+xml" })).status).toBe(415);
    expect((await upload("owner", revision, oversized)).status).toBe(413);
    expect((await read()).settingsRevision).toBe(revision);

    await h.addResearcher();
    for (const who of ["editor", "researcher", "viewer", "outsider"]) {
      expect((await upload(who, revision)).status).toBe(403);
    }
    await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.outsider!.principalId, "producer");
    const otherPage = await signIn("outsider");
    const otherCard = await open(h, otherPage);
    await pick(otherPage, second);
    await otherCard.getByText("Saved.", { exact: true }).waitFor();
    await otherPage.context().close();
    await pick(page, first);
    await card.getByRole("alert").getByText(/changed while you had settings open/u).waitFor();
    const replacement = await previews(page, second);
    expect(replacement.contentHash).not.toBe(saved.contentHash);
    expect((await read()).settingsRevision).toBe(revision + 1);

    expect((await read()).settings?.framingProfile).toEqual({ ...framing, stillContentHash: replacement.contentHash });

    const viewer = await signIn("viewer");
    const viewerCard = await open(h, viewer);
    await previews(viewer, second);
    expect(await viewerCard.locator("button, input").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 60_000);

it("shows both Viewer previews from a retained project-relative presenter image", async () => {
  const root = await mkdtemp(join(tmpdir(), "vera-presenter-media-"));
  let h: Fixture | undefined, browser: Browser | undefined;
  try {
    h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, root);
    const stillDirectory = join(root, h.projectId, "media");
    await mkdir(stillDirectory, { recursive: true });
    const imagePath = join(stillDirectory, "still.png");
    const { buffer } = photo(100);
    await writeFile(imagePath, buffer);
    const id = randomUUID();
    await h.documents.patchSetting(h.projectId, h.actors.owner!, {
      clientMutationId: randomUUID(), baseSettingsRevision: 0, setting: "presenterImage",
      value: { presenterStill: { artifactId: id, mediaReferenceId: id, artifactVersion: 1,
        projectRelativeLocator: "media/still.png", width: 160, height: 90,
        contentHash: "sha256:" + createHash("sha256").update(buffer).digest("hex"),
        provenance: { origin: "local_import", originalFilename: "still.png" } } },
    });
    browser = await launch();
    const page = await signInPage(browser, h, "viewer");
    const card = await open(h, page);
    const previewPath = "/authoring/projects/" + h.projectId + "/presenter-image/" + id;
    const response = await h.request(previewPath, "viewer");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    for (const label of ["Wide", "Tight"]) {
      const preview = card.getByRole("img", { name: label + " presenter preview" });
      await preview.waitFor();
      expect(await preview.evaluate(async (image: HTMLImageElement) => {
        await image.decode();
        return image.naturalWidth;
      })).toBe(160);
    }
    await writeFile(imagePath, photo(200).buffer);
    expect((await h.request(previewPath, "viewer")).status).toBe(404);
  } finally {
    await browser?.close();
    await h?.stop();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it("frames Tight using the full patterned portrait", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    const image = new PNG({ width: 120, height: 240 });
    for (let i = 0; i < image.data.length; i += 4) {
      const upper = i / 4 / image.width < 72;
      image.data[i] = upper ? 0 : 255;
      image.data[i + 1] = upper ? 255 : 0;
      image.data[i + 3] = 255;
    }
    browser = await launch();
    const page = await signInPage(browser, h, "owner");
    const card = await open(h, page);
    await pick(page, { name: "portrait.png", mimeType: "image/png", buffer: PNG.sync.write(image) });
    await card.getByText("Saved.", { exact: true }).waitFor();
    const tight = card.getByRole("img", { name: "Tight presenter preview" });
    await tight.evaluate((img: HTMLImageElement) => img.decode());
    const clip = PNG.sync.read(await tight.locator("..").screenshot());
    const center = 4 * (Math.floor(clip.height / 2) * clip.width + Math.floor(clip.width / 2));
    expect([...clip.data.subarray(center, center + 3)]).toEqual([0, 255, 0]);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 30_000);

it.each([true, false])("rereads after a 503 (replacement committed: %s)", async committed => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    browser = await launch();
    const page = await signInPage(browser, h, "owner");
    const card = await open(h, page);
    const first = photo(100);
    await pick(page, first);
    await card.getByText("Saved.", { exact: true }).waitFor();
    const path = "/authoring/projects/" + h.projectId;
    const read = async () => await (await h.request(path + "/settings")).json() as SettingsView;
    const before = await read();
    const preview = card.getByRole("img", { name: "Wide presenter preview" });
    const beforeSrc = await preview.getAttribute("src");
    let upstreamStatus: number | undefined;
    let settingsReads = 0;
    page.on("response", response => {
      if (response.url() === h.origin + path + "/settings") settingsReads++;
    });
    await page.route(h.origin + path + "/presenter-image", async route => {
      if (committed) {
        const request = route.request();
        const response = await h.request(path + "/presenter-image", "owner", {
          method: "POST", body: new Uint8Array(request.postDataBuffer()!), headers: {
            "Content-Type": request.headers()["content-type"]!,
            "X-VERA-Image-Name": request.headers()["x-vera-image-name"]!,
            "X-VERA-Settings-Revision": request.headers()["x-vera-settings-revision"]!,
          },
        });
        upstreamStatus = response.status;
      }
      await route.fulfill({ status: 503, json: { error: "image_unavailable" } });
    });
    const second = photo(200);
    await pick(page, second);
    if (committed) {
      await card.getByText("Saved.", { exact: true }).waitFor();
      expect(upstreamStatus).toBe(200);
      expect(await preview.getAttribute("src")).not.toBe(beforeSrc);
      expect(await card.getByRole("alert").count()).toBe(0);
      expect((await read()).settings?.presenterStill?.contentHash)
        .toBe("sha256:" + createHash("sha256").update(second.buffer).digest("hex"));
    } else {
      await card.getByRole("alert").getByText(/Choose the image again/u).waitFor();
      expect(await preview.getAttribute("src")).toBe(beforeSrc);
      expect((await read()).settings?.presenterStill).toEqual(before.settings?.presenterStill);
    }
    expect(settingsReads).toBe(1);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 30_000);

it("describes the effect of saving on the two settings previews", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    browser = await launch();
    const card = await open(h, await signInPage(browser, h, "owner"));
    await card.getByText("Updates the Wide and Tight previews when saved.", { exact: true }).waitFor();
    expect(await card.getByText(/On Camera|next build/u).count()).toBe(0);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 30_000);

async function seedCameraRows(h: Fixture) {
  const sequence = h.document.activeDraft.blocks.find(row => row.type === "narration");
  if (sequence?.type !== "narration") throw new Error("Expected a narration row");
  const document = structuredClone(h.document);
  document.activeDraft.blocks = (["wide", "tight"] as const).map(framing => {
    const id = randomUUID();
    const text = "One two three";
    const tokens = [...text.matchAll(/\S+/gu)].map(word => ({
      id: randomUUID(), value: word[0], startOffset: word.index, endOffset: word.index + word[0].length,
    }));
    const camera = { kind: "on_camera", presenterChoiceId: null, framing } as const;
    const anchor = (index: number) => ({ blockId: id, tokenId: tokens[index]!.id,
      affinity: "before" as const, quotedWord: tokens[index]!.value, anchorVersion: 1 });
    return { ...sequence, id, text, tokens, orderKey: framing === "wide" ? "a" : "b",
      primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{
        id: randomUUID(), version: 1, kind: "content", relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" }, payload: camera, playoutPolicy: "match_structural_interval",
      }, {
        id: randomUUID(), version: 1, kind: "content", relation: { kind: "sequential" },
        boundaryBefore: { kind: "spoken_word", anchor: anchor(1) },
        payload: { kind: "undefined", payloadId: randomUUID(), description: "Unselected cutaway" },
        playoutPolicy: "match_structural_interval",
      }, {
        id: randomUUID(), version: 1, kind: "content", relation: { kind: "sequential" },
        boundaryBefore: { kind: "spoken_word", anchor: anchor(2) },
        payload: camera, playoutPolicy: "match_structural_interval",
      }] },
    };
  });
  delete document.rowAudioSpans;
  delete document.rowTransitions;
  await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: 0, clientMutationId: randomUUID(), document });
}

it("reopened Script settings finish a pending upload and can replace the saved photo", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    browser = await launch();
    const page = await signInPage(browser, h, "owner");
    const settings = await open(h, page);
    const uploadUrl = h.origin + "/authoring/projects/" + h.projectId + "/presenter-image";
    let releaseUpload!: () => void;
    const held = new Promise<void>(resolve => { releaseUpload = resolve; });
    await page.route(uploadUrl, async route => { await held; await route.continue(); }, { times: 1 });
    try {
      const posting = page.waitForRequest(uploadUrl);
      await pick(page, photo(100));
      await posting;
      await page.locator("[data-set-close]").click();
      await openScriptSettings(page);
      await settings.getByText("Uploading…", { exact: true }).waitFor();
      expect(await pickerButton(page, "Upload image…").isDisabled()).toBe(true);
    } finally {
      releaseUpload();
    }
    await settings.getByText("Saved.", { exact: true }).waitFor();
    expect(await settings.getByText("The previews show neutral silhouettes until you add a photo.").isHidden()).toBe(true);
    await pickerButton(page, "Replace image…").waitFor();
    const replacement = page.waitForResponse(uploadUrl);
    await pick(page, photo(200));
    expect((await replacement).status()).toBe(200);
    await settings.getByText("Saved.", { exact: true }).waitFor();
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 30_000);

it("updates open On Camera cards when the first settings read after a successful upload fails", async () => {
  const h = await accountFixture();
  let browser: Browser | undefined;
  try {
    await seedCameraRows(h);
    browser = await launch();
    const page = await signInPage(browser, h, "owner");
    const settings = await open(h, page);
    const pictures = page.locator("[data-z30-card] img[data-presenter-image]");
    expect(await pictures.count()).toBe(0);
    const path = h.origin + "/authoring/projects/" + h.projectId;
    let saved = false;
    let readsAfterSave = 0;
    page.on("response", response => {
      if (response.url() === path + "/presenter-image" && response.status() === 200) saved = true;
    });
    await page.route(path + "/settings", route => {
      if (saved && ++readsAfterSave === 1) return route.abort("failed");
      return route.continue();
    });

    await pick(page, photo(100));
    await settings.getByText("Saved.", { exact: true }).waitFor();
    expect(readsAfterSave).toBe(2);
    expect(await pictures.count()).toBe(2);
    for (const image of await pictures.all()) {
      expect(await image.evaluate(async (node: HTMLImageElement) => {
        await node.decode();
        return node.naturalWidth;
      })).toBe(160);
    }
    expect(await settings.getByRole("alert").count()).toBe(0);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 30_000);

it.each([{ width: 1280, height: 800 }, { width: 1024, height: 768 }])(
  "shows the saved reference picture on Wide and Tight On Camera cards at $width",
  async size => {
    const h = await accountFixture();
    let browser: Browser | undefined;
    try {
      await seedCameraRows(h);
      browser = await launch();
      const page = await signInPage(browser, h, "owner");
      await page.setViewportSize(size);
      const settings = await open(h, page);
      const cards = (tab: Page) => tab.locator("[data-z30-card]");
      const thumbnails = (tab: Page) => cards(tab).locator('[data-df-node="0.1.0"]');
      const returns = (tab: Page) => tab.locator('[data-z35-framing] [data-df-node="0.1.1"]');
      const pictures = (tab: Page) => thumbnails(tab).or(returns(tab));
      const silhouettes = () => pictures(page).evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundImage));
      const layout = () => cards(page).or(pictures(page)).evaluateAll(nodes => nodes.map(node => {
        const { width, height } = node.getBoundingClientRect();
        return [width, height];
      }));
      const crops = async (images: ReturnType<Page["locator"]>, shade: number) => {
        await expect.poll(() => images.evaluateAll(elements => elements.map(node => (node as HTMLImageElement).naturalWidth))).toEqual([160, 160]);
        return images.evaluateAll((elements, color) => elements.map(node => {
          const image = node as HTMLImageElement;
          const context = window.document.createElement("canvas").getContext("2d")!;
          context.drawImage(image, 0, 0);
          return { correctImage: context.getImageData(0, 0, 1, 1).data[0] === color,
            crop: [image.style.width, image.style.left, image.style.top, image.style.transform] };
        }), shade);
      };

      expect(await cards(page).evaluateAll(nodes => nodes.map(node => node.getAttribute("data-z30-framing"))))
        .toEqual(["wide", "tight"]);
      const fallback = await silhouettes();
      expect(fallback).toHaveLength(4);
      expect(fallback.every(background => background.includes("data:image/svg+xml"))).toBe(true);
      await page.locator("[data-set-close]").click();
      const originalLayout = await layout();
      const originalCards = await cards(page).elementHandles();

      const viewer = await signInPage(browser, h, "viewer");
      await viewer.setViewportSize(size);
      // The footer reads settings before the cards mount and read the presenter image.
      const settingsUrl = h.origin + "/authoring/projects/" + h.projectId + "/settings";
      let viewerReads = 0;
      const initialRead = viewer.waitForResponse(response => response.url() === settingsUrl && ++viewerReads === 2);
      await viewer.goto(h.origin + "/next/?project=" + h.projectId);
      await viewer.locator('#next-frame[data-state="ready"]').waitFor();
      const initialSettings = await (await initialRead).json() as SettingsView;
      expect(initialSettings.settings?.presenterStill).toBeUndefined();
      expect(await pictures(viewer).locator("img").count()).toBe(0);

      await page.locator("[data-gear]").click();
      await pick(page, photo(100));
      await settings.getByText("Saved.", { exact: true }).waitFor();
      const firstCrops = await crops(settings.locator("img"), 100);
      expect(firstCrops.map(crop => crop.correctImage)).toEqual([true, true]);
      expect(firstCrops[0]!.crop).not.toEqual(firstCrops[1]!.crop);
      expect(await crops(thumbnails(page).locator("img"), 100)).toEqual(firstCrops);
      expect(await crops(returns(page).locator("img"), 100)).toEqual(firstCrops);
      for (const frames of [thumbnails(viewer), returns(viewer)]) {
        await frames.locator("img").last().waitFor({ state: "attached" });
        expect(await crops(frames.locator("img"), 100)).toEqual(firstCrops);
      }
      await page.locator("[data-set-close]").click();
      expect(await layout()).toEqual(originalLayout);
      expect(await Promise.all(originalCards.map(card => card.evaluate(node => node.isConnected)))).toEqual([true, true]);

      await page.locator("[data-gear]").click();
      await pick(page, photo(200));
      await settings.getByText("Saved.", { exact: true }).waitFor();
      const secondCrops = await crops(settings.locator("img"), 200);
      expect(secondCrops.map(crop => crop.correctImage)).toEqual([true, true]);
      expect(await crops(thumbnails(page).locator("img"), 200)).toEqual(secondCrops);

      // Hold the save response after the host commits so settings can unmount mid-upload.
      const uploadPath = "/authoring/projects/" + h.projectId + "/presenter-image";
      let markCommitted!: (status: number) => void;
      const committed = new Promise<number>(resolve => { markCommitted = resolve; });
      let releaseResponse!: () => void;
      const heldResponse = new Promise<void>(resolve => { releaseResponse = resolve; });
      await page.route(h.origin + uploadPath, async route => {
        const request = route.request();
        const headers = request.headers();
        const response = await h.request(uploadPath, "owner", {
          method: "POST", body: new Uint8Array(request.postDataBuffer()!), headers: {
            "Content-Type": headers["content-type"]!,
            "X-VERA-Image-Name": headers["x-vera-image-name"]!,
            "X-VERA-Settings-Revision": headers["x-vera-settings-revision"]!,
          },
        });
        markCommitted(response.status);
        await heldResponse;
        await route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
      });
      try {
        await pick(page, photo(150));
        expect(await committed).toBe(200);
        await settings.getByText("Uploading…", { exact: true }).waitFor();
        await page.locator(size.width === 1280 ? "[data-set-close]" : '[data-set-nav="general"]').click();
        await settings.waitFor({ state: "detached" });
      } finally {
        releaseResponse();
      }
      await expect.poll(() => crops(thumbnails(page).locator("img"), 150)).toEqual(secondCrops);

      await page.reload();
      await expect.poll(() => layout()).toEqual(originalLayout);
      expect(await crops(thumbnails(page).locator("img"), 150)).toEqual(secondCrops);

      const viewerSettings = await openScriptSettings(viewer);
      expect(await crops(thumbnails(viewer).locator("img"), 150)).toEqual(secondCrops);
      expect(await crops(returns(viewer).locator("img"), 150)).toEqual(secondCrops);
      expect(await viewerSettings.locator("button, input").count()).toBe(0);

      // A successful HTTP response can still contain a picture the browser cannot decode.
      const imageRoute = "**/presenter-image/*";
      await page.route(imageRoute, route => route.fulfill({ contentType: "image/png", body: "broken" }));
      const unavailable = await open(h, page);
      await unavailable.getByRole("alert").getByText("The saved presenter image couldn’t be shown.").waitFor();
      expect(await silhouettes()).toEqual(fallback);
      expect(await pictures(page).locator("img").count()).toBe(0);
      await page.locator("[data-set-close]").click();
      expect(await layout()).toEqual(originalLayout);

      await page.unroute(imageRoute);
      await page.locator("[data-vs-btn]").click();
      const thumbnailSlider = page.locator("[data-topthumb]");
      await thumbnailSlider.press("Home");
      expect(await thumbnailSlider.inputValue()).toBe("0");
      await page.keyboard.press("Escape");

      const preview = page.locator("[data-view-thumbnail-preview]");
      const previewImage = preview.locator("img");
      const imageState = (image: HTMLImageElement) => ({ src: image.src, loaded: image.naturalWidth,
        crop: [image.style.width, image.style.left, image.style.top, image.style.transform] });
      const expectPreview = async (index: number) => {
        await previewImage.waitFor({ timeout: 3_000 });
        await previewImage.evaluate((image: HTMLImageElement) => image.decode());
        expect(await previewImage.evaluate(imageState)).toEqual(await thumbnails(page).nth(index).locator("img").evaluate(imageState));
        expect(await previewImage.evaluate(image => image.getBoundingClientRect().width)).toBeGreaterThan(0);
      };

      // Open the Wide preview on its silhouette before releasing the saved photo.
      let releaseImage!: () => void;
      const heldImage = new Promise<void>(resolve => { releaseImage = resolve; });
      await page.route(imageRoute, async route => { await heldImage; await route.continue(); });
      try {
        await page.reload();
        await page.locator('#next-doc-body[data-view-thumbnails="zero"]').waitFor();
        await cards(page).first().hover();
        await preview.waitFor();
        expect(await preview.evaluate(node => getComputedStyle(node).backgroundImage)).toBe(fallback[0]);
      } finally {
        releaseImage();
      }
      await expectPreview(0);

      for (const index of [0, 1]) {
        const camera = cards(page).nth(index);
        await page.keyboard.press("Escape");
        await page.mouse.move(1, 1);
        await camera.hover();
        await expectPreview(index);
        await page.keyboard.press("Escape");
        await page.mouse.move(1, 1);
        await camera.focus();
        await expectPreview(index);
      }
    } finally {
      await browser?.close();
      await h.stop();
    }
  }, 45_000);
