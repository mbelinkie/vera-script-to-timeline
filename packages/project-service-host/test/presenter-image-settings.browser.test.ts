import type { SettingsView } from "@vera/project-documents";
import jpeg from "jpeg-js";
import { chromium, type Browser, type Page } from "playwright";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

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
  const photo = (color: number, type = "image/png") => {
    const image = new PNG({ width: 160, height: 90 });
    image.data.fill(color);
    for (let alpha = 3; alpha < image.data.length; alpha += 4) image.data[alpha] = 255;
    return { name: type === "image/png" ? "sample.png" : "sample.jpg", mimeType: type,
      buffer: type === "image/png" ? PNG.sync.write(image) : jpeg.encode(image).data };
  };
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
  const open = async (page: Page) => {
    await page.goto(h.origin + "/next/?project=" + h.projectId);
    await expect.poll(() => page.locator("#next-frame").getAttribute("data-state")).toBe("ready");
    await page.locator("[data-gear]").click();
    await page.locator('[data-set-nav="script"]').click();
    return page.locator('[data-sub="presenter"]');
  };

  try {
    browser = await chromium.launch({ headless: true, ...(process.platform === "darwin" ? { channel: "chrome" } : {}) });
    const errors: string[] = [];
    const signIn = async (who: string) => {
      const context = await browser!.newContext();
      await context.addCookies([{ name: "qa_account", value: h.cookies[who]!.slice(11), url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      page.on("pageerror", error => errors.push(error.message));
      return page;
    };
    let page = await signIn("owner");
    let card = await open(page);
    const pickerButton = (onPage: Page, name: string | RegExp = /^(Upload|Replace) image…$/u) =>
      onPage.locator('[data-sub="presenter"]').getByRole("button", { name });
    expect(await pickerButton(page, "Upload image…").getAttribute("data-ps-na")).toBeNull();
    const pick = async (onPage: Page, file: typeof first) => {
      const chooser = onPage.waitForEvent("filechooser");
      await pickerButton(onPage).click();
      await (await chooser).setFiles(file);
    };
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
    page = await signIn("owner");
    card = await open(page);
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

    const otherPage = await signIn("owner");
    const otherCard = await open(otherPage);
    await pick(otherPage, second);
    await otherCard.getByText("Saved.", { exact: true }).waitFor();
    await otherPage.context().close();
    await pick(page, first);
    await card.getByRole("alert").getByText(/changed while you had settings open/u).waitFor();
    const replacement = await previews(page, second);
    expect(replacement.contentHash).not.toBe(saved.contentHash);
    expect((await read()).settingsRevision).toBe(revision + 1);

    await h.addResearcher();
    for (const who of ["editor", "researcher", "viewer", "outsider"]) {
      expect((await upload(who, revision + 1)).status).toBe(403);
    }
    const viewer = await signIn("viewer");
    const viewerCard = await open(viewer);
    await previews(viewer, second);
    expect(await viewerCard.locator("button, input").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser?.close();
    await h.stop();
  }
}, 60_000);
