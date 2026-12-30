import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CDPSession, Page } from "playwright";
import type { watch } from "./actors.js";
import { within } from "./measure.js";
import { people, type Person } from "./model.js";
import type { Action, HeavyUseReport } from "./report.js";

type WatchedPage = { page: Page; requests: Awaited<ReturnType<typeof watch>>; cdp: CDPSession; scripts: Map<string, string> };
type BrowserState = {
  dataState: string | null; visibilityState: string; focused: boolean; readyState: string; mounted: boolean; status: string | null;
  draftPresent: boolean; stashPresent: boolean; adoptedStylesheets: number;
  recentResources: { url: string; endMs: number; bytes: number; status: number }[];
};
type Screenshot = { screenshot: string } | { screenshotError: string };
const readState = `({
  dataState: document.querySelector("#next-frame")?.getAttribute("data-state") ?? null,
  visibilityState: document.visibilityState,
  focused: document.hasFocus(),
  readyState: document.readyState,
  mounted: document.querySelector("#next-frame")?.hasAttribute("data-project-id") ?? false,
  status: document.querySelector("#next-status")?.textContent?.slice(0, 500) ?? null,
  draftPresent: Boolean(document.querySelector("#z20-script [data-prose]")),
  stashPresent: Boolean(document.querySelector("[data-stashctl]")),
  adoptedStylesheets: document.adoptedStyleSheets.length,
  recentResources: performance.getEntriesByType("resource").slice(-20).map(entry => ({
    url: entry.name, endMs: Math.round(entry.responseEnd), bytes: entry.encodedBodySize, status: entry.responseStatus
  }))
})`;
const diagnosticWait = 2000;
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);

async function pausedState({ cdp, scripts }: WatchedPage, screenshot: () => Promise<Screenshot>) {
  type Paused = Parameters<Parameters<typeof cdp.once<"Debugger.paused">>[1]>[0];
  let onPaused: (event: Paused) => void = () => {};
  const paused = new Promise<Paused>(resolve => { onPaused = resolve; });
  cdp.on("Debugger.paused", onPaused);
  let interrupted = false;
  try {
    const [{ callFrames }] = await within(Promise.all([paused, cdp.send("Debugger.pause")]), diagnosticWait);
    interrupted = true;
    const stack = callFrames.map(frame => ({
      function: frame.functionName,
      url: scripts.get(frame.location.scriptId) || frame.url,
      line: frame.location.lineNumber + 1,
      column: (frame.location.columnNumber ?? 0) + 1,
    }));
    const frame = callFrames[0];
    const state = frame ? await within(cdp.send("Debugger.evaluateOnCallFrame", {
      callFrameId: frame.callFrameId, expression: readState, returnByValue: true, silent: true,
    }), diagnosticWait).then(evaluation => ({
      state: evaluation.result.value as BrowserState | undefined,
      ...(evaluation.exceptionDetails && { pausedStateError: evaluation.exceptionDetails.text }),
    })).catch((error: unknown) => ({ pausedStateError: describe(error) })) : {};
    // A busy renderer may only serve the screenshot once JS is interrupted.
    return { stack, ...state, ...await screenshot() };
  } finally {
    cdp.off("Debugger.paused", onPaused);
    // If the interrupt never arrived, disable the debugger to cancel it.
    // A resume command alone can leave a late pause armed on this page.
    const cleanup = interrupted ? cdp.send("Debugger.resume") :
      cdp.send("Debugger.disable").then(() => cdp.send("Debugger.enable"));
    await within(cleanup, diagnosticWait).catch(() => undefined);
  }
}

async function capturePage(watched: WatchedPage, output: string, file: string) {
  const { page, requests, cdp } = watched;
  const atFailure = { url: page.url(), requests: requests() };
  const screenshot = (): Promise<Screenshot> => within(cdp.send("Page.captureScreenshot", { format: "png", fromSurface: true }), diagnosticWait)
    .then(async ({ data }) => {
      await mkdir(join(output, "openings"), { recursive: true });
      await writeFile(join(output, file), Buffer.from(data, "base64"));
      return { screenshot: file };
    }).catch((error: unknown) => ({ screenshotError: describe(error) }));
  const frameAtFailure = screenshot();
  try {
    const state = await within(page.evaluate<BrowserState>(readState), diagnosticWait);
    const animationFrame = await within(page.evaluate(() => new Promise<boolean>(resolve => {
      const frame = requestAnimationFrame(() => { clearTimeout(timer); resolve(true); });
      const timer = setTimeout(() => { cancelAnimationFrame(frame); resolve(false); }, 250);
    })), diagnosticWait).catch(() => null);
    return { ...atFailure, state, responsive: true, animationFrame, ...await frameAtFailure };
  } catch (error) {
    const frame = await frameAtFailure;
    const paused = await pausedState(watched, () => "screenshot" in frame ? Promise.resolve(frame) : screenshot())
      .catch((problem: unknown) => ({ debuggerError: describe(problem), ...frame }));
    return { ...atFailure, ...paused, responsive: false, evaluationError: describe(error) };
  }
}

type Evidence = { person: Person } & (Awaited<ReturnType<typeof capturePage>> | { captureError: string });
export type OpeningFailure = { action: Action; target: string; ms: number; detail: string; browsers: Evidence[] };

export class Openings {
  readonly pages: Partial<Record<Person, WatchedPage>> = {};
  private capture: Promise<Evidence[]> | undefined;

  constructor(private readonly report: HeavyUseReport, private readonly output: string) {}

  async watch(person: Person, page: Page, requests: WatchedPage["requests"]) {
    const cdp = await within(page.context().newCDPSession(page), 5000);
    const scripts = new Map<string, string>();
    cdp.on("Debugger.scriptParsed", script => scripts.set(script.scriptId, script.url));
    // Enabling the debugger after a renderer stops answering can itself hang.
    await within(cdp.send("Debugger.enable"), 5000);
    this.pages[person] = { page, requests, cdp, scripts };
  }

  async attempt(action: Action, target: string, navigate: () => Promise<unknown>) {
    action.target = target;
    const began = action.dispatched = this.report.now();
    try {
      await navigate();
      this.report.timing("open", action, began, true);
      return true;
    } catch (error) {
      this.report.timing("open", action, began, false);
      this.report.error("opening " + target, error, action);
      const failure: OpeningFailure = { action, target, ms: this.report.now(), detail: describe(error), browsers: [] };
      this.report.openingFailures.push(failure);
      // If both pages time out together, share the snapshot and debugger sessions.
      this.capture ??= Promise.all(people.map(async person => {
        const watched = this.pages[person];
        if (!watched) return { person, captureError: "Browser page was not created" };
        return { person, ...await capturePage(watched, this.output, `openings/${action.id}-${person}.png`) };
      })).finally(() => { this.capture = undefined; });
      failure.browsers = await this.capture;
      return false;
    }
  }
}
