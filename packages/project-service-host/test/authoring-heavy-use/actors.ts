import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import type { Page } from "playwright";
import { caret, prose, status } from "../next-live-studio.js";
import { scriptOf } from "./fixture.js";
import type { Person, Script } from "./model.js";
import type { Action, HeavyUseReport } from "./report.js";

export const ready = '#next-frame[data-state="ready"]';

export async function visibleScript(page: Page): Promise<Script> {
  // Read the page's full Stash snapshot using the export already used by long-script.mjs.
  // Read Draft from the rendered editor so a dropped render is visible in the results.
  const { draft, document } = await page.evaluate(async () => {
    const appUrl = "/next/app.js";
    const { currentEdits } = await import(appUrl) as { currentEdits: () => { document: ScriptDocumentV2 } };
    return {
      document: currentEdits().document,
      draft: [...window.document.querySelectorAll("#z20-script [data-prose]")].map(node =>
        ({ id: node.getAttribute("data-prose")!, text: node.textContent })),
    };
  });
  return { draft, stash: scriptOf(document).stash };
}

export function watch(page: Page, actor: Person, report: HeavyUseReport, current: () => Action | undefined) {
  const error = (where: string, problem: unknown) => report.error(actor + " " + where, problem, current());
  page.on("pageerror", problem => error("page", problem));
  page.on("crash", () => error("page", "Chromium page crashed"));
  page.on("console", message => { if (message.type() === "error") error("console", message.text()); });
  page.on("dialog", dialog => { void dialog.accept().catch((problem: unknown) => error("dialog", problem)); });
  page.on("response", response => {
    if (response.status() >= 400) error("HTTP", response.status() + " " + response.request().method() + " " + new URL(response.url()).pathname);
  });
  page.on("requestfailed", request => {
    // Reload cancels in-flight asset requests. HTTP and app errors still have their own listeners.
    const failure = request.failure()?.errorText;
    if (failure !== "net::ERR_ABORTED" || request.url().endsWith("/collaboration-ticket")) {
      error("request", request.method() + " " + new URL(request.url()).pathname + " " + String(failure));
    }
  });
  page.on("websocket", socket => {
    socket.on("socketerror", problem => error("WebSocket", problem));
  });
}

export async function prepareTyping(page: Page, row: string, edge: "start" | "end") {
  const text = await prose(page, row).textContent();
  if (text === null) throw new Error(`Missing text in row ${row}`);
  await caret(page, row, edge === "start" ? 0 : text.length);
}
export async function rowMenu(page: Page, row: string, action: "delete" | "stash", dispatch: () => void) {
  await prose(page, row).hover();
  await page.locator(`[data-rowmenu="${row}"]`).click();
  const button = page.locator(`[data-cmt-rm-item="${action}"]`);
  await button.waitFor();
  dispatch();
  await button.click();
}
export async function moveRow(page: Page, row: string, before: string, dispatch: () => void) {
  await page.locator("[data-z56-sort]").click();
  await page.locator(`[data-ohandle="${row}"]`).click();
  await page.locator(`[data-z56-dialog] [data-before-row-id="${before}"]`).click();
  await page.locator("[data-oback]").click();
  const accept = page.locator("[data-z56-dialog] [data-oaccept]");
  await accept.waitFor();
  dispatch();
  await accept.click();
}
export async function useStash(page: Page, script: boolean) {
  const desired = script ? "From the script" : "Notes";
  const view = page.getByRole("button", { name: desired, exact: true });
  if (!await view.isVisible()) await page.locator("[data-stash-btn]").click();
  await view.click();
}
export async function readStatus(page: Page) {
  const message = await status(page);
  return /could not|couldn.t|failed|wasn.t saved|input not applied|refused/iu.test(message) ? message : "";
}
