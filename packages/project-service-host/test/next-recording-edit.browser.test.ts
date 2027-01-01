import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, narration, opened, prose, savedTexts, type Studio } from "./next-live-studio.js";

async function recordingStudio(work: (studio: Studio) => Promise<void>) {
  const h = await accountFixture();
  try {
    const owner = h.actors.owner!;
    const before = await h.documents.getDocument(h.projectId, owner);
    const recorded = narration("The second day.");
    const document = { ...before.document,
      activeDraft: { ...before.document.activeDraft, blocks: [recorded, narration("Other row.")] } };
    await h.documents.putDocument(h.projectId, owner, {
      expectedRevision: before.revision, clientMutationId: randomUUID(), document,
    });
    const { revision, digest } = await h.documents.getDocument(h.projectId, owner);
    const sha256 = "sha256:" + "b".repeat(64);
    const words = recorded.tokens.map(({ id, value }) => ({ id, text: value }));
    const heard = { firstHeard: 0, words: words.map(({ text }) => text) };
    const span = { startFrame: 0, endFrame: 5 * words.length };
    const response = await fetch(h.origin + "/v1/projects/" + h.projectId + "/presenter-recordings/analyses", {
      method: "POST",
      headers: { authorization: h.bearers.editor!, "content-type": "application/json" },
      body: JSON.stringify({
        schemaVersion: "presenter-analysis-submission/v1", projectId: h.projectId,
        script: { documentId: document.id, revision, digest },
        recordings: [{ file: { name: "synthetic.mov", sha256, byteSize: 1000 }, separateSound: null,
          hasPicture: true, pictureSize: { width: 1920, height: 1080 }, frameRate: "25/1",
          durationMs: 200 * words.length, shotOn: "2026-12-14", shotAt: null,
          sync: { state: "not_needed", offsetMs: null } }],
        sentences: [{ rowId: recorded.id, words }],
        takes: [{ rowId: recorded.id, recordingSha256: sha256, order: 1, span, said: heard,
          readings: [{ sentenceIndex: 0, cut: span, noCutReason: null, said: heard,
            reachesStart: true, reachesEnd: true, quietGaps: [], differences: [],
            words: words.map(({ id }, i) => ({ scriptWordId: id, camera: "on", heard: { first: i, last: i },
              timing: "measured", startMs: 200 * i, endMs: 200 * i + 160 })) }] }],
      }),
    });
    expect(response.status, await response.text()).toBe(201);
  } catch (error) {
    await h.stop();
    throw error;
  }
  await opened(h, work);
}

const confirmation = (page: Page) => page.getByRole("region", { name: "Recorded sentence edit" });
const resume = (page: Page) => confirmation(page).getByRole("button", { name: "Continue editing" });
const changeWord = (page: Page, row: string, word: string) =>
  caret(page, row, 4, 10).then(() => page.keyboard.type(word, { delay: 0 }));

it("#1930 keeps recording marks and a private draft through a saved peer edit, then undoes and redoes it once", async () => {
  await recordingStudio(async ({ h, rows, open }) => {
    const [recorded, other] = rows as [string, string];
    const writer = await open("owner");
    const peer = await open("editor");
    await writer.locator(".recording-green-line").first().waitFor();
    await caret(writer, other, "Other row".length);
    await writer.keyboard.type(" still typing", { delay: 0 });
    expect(await confirmation(writer).count()).toBe(0);
    expect(await writer.locator(".recording-green-line").first().isVisible()).toBe(true);
    await expect.poll(() => savedTexts(h), { timeout: 20_000 }).toEqual(["The second day.", "Other row still typing."]);

    await changeWord(writer, recorded, "third");
    await expect.poll(() => resume(writer).isEnabled()).toBe(true);
    expect(await prose(writer, recorded).innerText()).toBe("The third day.");
    expect(await prose(peer, recorded).innerText()).toBe("The second day.");
    expect((await savedTexts(h))[0]).toBe("The second day.");

    await expect.poll(() => prose(peer, other).innerText()).toBe("Other row still typing.");
    await caret(peer, other, "Other row still typing".length);
    await peer.keyboard.type(" with a peer", { delay: 0 });
    await expect.poll(() => savedTexts(h), { timeout: 20_000 }).toEqual(["The second day.", "Other row still typing with a peer."]);
    await expect.poll(() => prose(writer, other).innerText()).toBe("Other row still typing with a peer.");
    expect(await prose(writer, recorded).innerText()).toBe("The third day.");
    await expect.poll(() => resume(writer).isEnabled(), { timeout: 20_000 }).toBe(true);
    await resume(writer).click();
    await expect.poll(() => savedTexts(h), { timeout: 20_000 }).toEqual(["The third day.", "Other row still typing with a peer."]);
    await writer.locator(".recording-amber-line").first().waitFor();
    await writer.locator("[data-recording-marker]").first().waitFor();
    await writer.locator("[data-undo]").click();
    await expect.poll(() => savedTexts(h), { timeout: 20_000 }).toEqual(["The second day.", "Other row still typing with a peer."]);
    await writer.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => savedTexts(h), { timeout: 20_000 }).toEqual(["The third day.", "Other row still typing with a peer."]);
  });
}, 120_000);

it("#1930 cancels a pasted draft, leaves restored words alone, and refuses consent when the target row changes", async () => {
  await recordingStudio(async ({ h, rows: [recorded], open }) => {
    const writer = await open("owner");
    const peer = await open("editor");
    const row = recorded!;
    await writer.locator(".recording-green-line").first().waitFor();
    await caret(writer, row, 4, 10);
    await prose(writer, row).evaluate(element => {
      const data = new DataTransfer();
      data.setData("text/plain", "first");
      // Chromium does not emit beforeinput for a synthetic clipboard event.
      element.dispatchEvent(new InputEvent("beforeinput", {
        inputType: "insertFromPaste", bubbles: true, cancelable: true, dataTransfer: data,
      }));
    });
    await expect.poll(() => resume(writer).isEnabled()).toBe(true);
    expect(await prose(writer, row).innerText()).toBe("The first day.");
    await confirmation(writer).getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => prose(writer, row).innerText()).toBe("The second day.");
    expect(await savedTexts(h)).toEqual(["The second day.", "Other row."]);

    await changeWord(writer, row, "third");
    await expect.poll(() => resume(writer).isEnabled()).toBe(true);
    await caret(writer, row, 4, 9);
    await writer.keyboard.type("second", { delay: 0 });
    await confirmation(writer).waitFor({ state: "hidden" });
    expect(await savedTexts(h)).toEqual(["The second day.", "Other row."]);

    await changeWord(writer, row, "third");
    await expect.poll(() => resume(writer).isEnabled()).toBe(true);
    await changeWord(peer, row, "first");
    await expect.poll(() => resume(peer).isEnabled()).toBe(true);
    await resume(peer).click();
    await expect.poll(() => savedTexts(h), { timeout: 20_000 }).toEqual(["The first day.", "Other row."]);
    await confirmation(writer).getByText("Edit not applied", { exact: true }).waitFor();
    expect(await resume(writer).isDisabled()).toBe(true);
    await confirmation(writer).getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => prose(writer, row).innerText()).toBe("The first day.");
  });
}, 120_000);
