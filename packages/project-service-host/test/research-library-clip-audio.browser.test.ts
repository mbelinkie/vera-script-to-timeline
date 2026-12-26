import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";

type Refusal = "cancelled" | "denied" | "stale-selection" | "unavailable-audio";
type Result = { ok: true } | { ok: false; reason: Refusal; detail?: string };

let browser: Browser;
let script: string;
let html: string;

beforeAll(async () => {
  const panel = new URL("../browser/research-panel.js", import.meta.url);
  html = await readFile(new URL("index.html", panel), "utf8");
  const bundle = await build({ entryPoints: [fileURLToPath(panel)], bundle: true, write: false,
    format: "iife", globalName: "libraryFixture" });
  script = bundle.outputFiles[0]!.text;
  browser = await chromium.launch();
});
afterAll(async () => { await browser?.close(); });

it.each([
  ["cancelled", "same context", ["Logged clip audio placement cancelled."], false],
  ["denied", "same context", ["Permission to acquire logged clip audio was denied."], false],
  ["stale-selection", "same context", ["The selected words changed. Choose the words again."], false],
  ["unavailable-audio", "same context", ["Logged clip audio is unavailable."], false],
  ["unavailable-audio", "same context", ["The saved source window could not be verified."], false, "The saved source window could not be verified."],
  ["success", "same context", ["Logged clip audio added without picture."], true],
  ["exception", "same context", ["Logged clip audio could not be added."], false],
  ["denied", "different script", [], false],
  ["unavailable-audio", "different script", [], false, "The saved source window could not be verified."],
  ["success", "reopened Library", [], false],
  ["exception", "reopened Library", [], false],
] as const)("handles %s in the classic Library with %s", async (outcome, context, messages, hidden, detail?: string) => {
  const page = await browser.newPage();
  try {
    await page.addScriptTag({ content: script });
    const observed = await page.evaluate(async ({ html, outcome, context, detail }) => {
      const markup = new DOMParser().parseFromString(html, "text/html");
      const root = markup.querySelector<HTMLElement>("#footage-panel")!;
      document.body.append(markup.querySelector("#open-footage")!, root);
      const { mountResearchPanel } = (window as unknown as { libraryFixture: {
        mountResearchPanel: (ports: object) => { open: () => Promise<void>; close: () => void };
      } }).libraryFixture;
      const messages: string[] = [];
      const attempts: string[] = [];
      let projectId = "script-a";
      let complete!: (result: Result) => void;
      let reject!: (error: Error) => void;
      const response = new Promise<Result>((resolve, rejectResponse) => {
        complete = resolve;
        reject = rejectResponse;
      });
      const panel = mountResearchPanel({
        root,
        catalog: (id?: string) => Promise.resolve(id
          ? { clips: [{ id: "clip-a", projectId: id, version: 1, video: { title: "Logged clip" } }] }
          : { projects: [{ id: "research-a", name: "Research" }] }),
        getDocument: () => ({ projectId }),
        insertAudio: (clip: { id: string }) => { attempts.push(clip.id); return response; },
        onStatus: (message: string) => messages.push(message),
      });
      const action = () => root.querySelector<HTMLButtonElement>('[data-clip-audio-place="clip-a"]');
      await panel.open();
      action()!.click();
      if (context === "different script") projectId = "script-b";
      if (context === "reopened Library") {
        panel.close();
        await panel.open();
      }
      if (outcome === "exception") reject(new Error("Unexpected failure"));
      else if (outcome === "success") complete({ ok: true });
      else complete({ ok: false, reason: outcome, ...(detail ? { detail } : {}) });
      await Promise.resolve(); // Let the click handler process the settled injection.
      return { attempts, messages, hidden: root.hidden, canRetry: action()?.disabled === false };
    }, { html, outcome, context, detail });
    expect(observed).toEqual({ attempts: ["clip-a"], messages, hidden, canRetry: !hidden });
  } finally {
    await page.close();
  }
});
