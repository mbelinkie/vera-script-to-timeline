import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { BROWSER_COLLABORATION_PATH, decodeMessage } from "@vera/project-collaboration/client";
import type { Page, Request, WebSocket } from "playwright";
import { caret, prose, status } from "../next-live-studio.js";
import type { Person, Script } from "./model.js";
import { authoredScript } from "./projection.js";
import type { Action, HeavyUseReport, SortingRequest } from "./report.js";

export const ready = '#next-frame[data-state="ready"]';

export async function visibleScript(page: Page, full = false) {
  // Use the same page export as long-script.mjs. Narration is read from the DOM
  // as well: the writer can have a word that never reached the rendered row.
  const snapshot = await page.evaluate<{ document?: ScriptDocumentV2; script: Script }>(`(async () => {
    const { currentEdits } = await import("/next/app.js");
    const model = currentEdits().document;
    return {
      ${full ? "document: model," : ""}
      script: {
        stash: (model.stash ?? []).flatMap(bundle => bundle.rows).flatMap(row =>
          row.type === "narration" ? [{ id: row.id, text: row.text }] : []),
        draft: [...window.document.querySelectorAll("#z20-script [data-prose]")].map(node =>
          ({ id: node.getAttribute("data-prose"), text: node.textContent })),
      }
    };
  })()`);
  return { script: snapshot.script, document: snapshot.document && authoredScript(snapshot.document) };
}

export type Render = { word: { row: string; text: string } } |
  { positions: { row: string; before: string | null }[] } | { present: string } | { absent: string };

export async function rendered(page: Page, want: Render, timeout: number) {
  const moment = await page.waitForFunction(want => {
    const script = document.querySelector("#z20-script");
    if (!script || document.querySelector("[data-orow]")) return false;
    const now = () => performance.timeOrigin + performance.now();
    if ("word" in want) {
      const text = script.querySelector(`[data-prose="${CSS.escape(want.word.row)}"]`)?.textContent ?? "";
      return text.split(/\s+/u).includes(want.word.text) && now();
    }
    const ids = [...script.querySelectorAll("[data-z20-block]")].map(node => node.getAttribute("data-z20-block"));
    if ("absent" in want) return !ids.includes(want.absent) && now();
    if ("present" in want) return ids.includes(want.present) && now();
    return want.positions.every(({ row, before }) => {
      const index = ids.indexOf(row);
      return index >= 0 && (ids[index + 1] ?? null) === before;
    }) && now();
  }, want, { timeout });
  try { return Number(await moment.jsonValue()); }
  finally { await moment.dispose(); }
}

type Ack = { at?: number };
export type Acks = Map<number, Ack>;

function watchSocket(socket: WebSocket, actor: Person, report: HeavyUseReport, current: () => Action | undefined, acks: Acks) {
  const pending = new Map<number, { action: Action; ack: Ack }>();
  const frame = (direction: "sent" | "received", { payload }: { payload: Buffer | string }) => {
    const ms = report.now();
    const message = Buffer.isBuffer(payload) ? decodeMessage(payload) : null;
    const action = current();
    report.socketFrames.push({ actor, direction, ms, bytes: Buffer.byteLength(payload),
      message: message?.type ?? "other", ...(action && { actionId: action.id }) });
    if (direction === "sent" && message?.type === "clientUpdate" && action?.dispatched !== undefined) {
      const ack = {};
      pending.set(message.seq, { action, ack });
      acks.set(action.id, ack);
    } else if (direction === "received" && message?.type === "status") {
      for (const [seq, { ack }] of pending) {
        if (seq > message.body.ackedSeq) continue;
        ack.at = ms;
        pending.delete(seq);
      }
    } else if (direction === "received" && message?.type === "refused") {
      const seq = message.body.seq;
      report.error(actor + " WebSocket refusal", message.body.code, pending.get(seq)?.action ?? action);
      pending.delete(seq);
    }
  };
  socket.on("framesent", event => frame("sent", event));
  socket.on("framereceived", event => frame("received", event));
}

export async function watch(page: Page, actor: Person, report: HeavyUseReport, current: () => Action | undefined,
  offline: () => boolean, acks: Acks) {
  const error = (where: string, problem: unknown, action = current()) => {
    if (offline() && String(problem).includes("ERR_INTERNET_DISCONNECTED")) {
      report.expectedOfflineErrors.push({ actor, where, detail: String(problem), ms: report.now(), ...(action && { action }) });
    } else {
      report.error(actor + " " + where, problem, action);
    }
  };
  page.on("pageerror", problem => error("page", problem));
  page.on("crash", () => error("page", "Chromium page crashed"));
  page.on("console", message => { if (message.type() === "error") error("console", message.text()); });
  page.on("dialog", dialog => { void dialog.accept().catch((problem: unknown) => error("dialog", problem)); });
  type RequestStart = { action: Action | undefined; navigation: number; ms: number; status?: number; sorting?: SortingRequest };
  const started = new WeakMap<Request, RequestStart>();
  const pending = new Map<Request, RequestStart>();
  let navigation = 0;
  page.on("request", request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigation++;
    const info: RequestStart = { action: current(), navigation, ms: report.now() };
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/sorting-trial")) {
      try {
        const { action: operation, operations } = request.postDataJSON() as {
          action: string; operations: { command?: { kind: string } }[];
        };
        info.sorting = { actor, ...(info.action && { action: info.action }), operation, ms: report.now(),
          bytes: Buffer.byteLength(request.postData() ?? ""),
          pendingMoves: operations.filter(item => item.command?.kind === "move_rows").length };
        report.sorting.push(info.sorting);
      } catch (problem) {
        error("Sorting request body", problem, info.action);
      }
    }
    started.set(request, info);
    pending.set(request, info);
  });
  page.on("response", response => {
    const request = response.request(), info = started.get(request);
    if (info) info.status = response.status();
    if (info?.sorting) {
      info.sorting.status = response.status();
      info.sorting.durationMs = report.now() - info.sorting.ms;
    }
    const path = new URL(response.url()).pathname;
    if (response.status() >= 400) error("HTTP", response.status() + " " + request.method() + " " + path, info?.action);
    const action = info?.action;
    if (action?.dispatched !== undefined && request.method() === "POST" && path.endsWith("/document/extras-operations") && response.ok()) {
      // Stash placement and its Undo are saved by this endpoint. Sorting's
      // accept POST is a preview, so its durability still comes from the socket.
      const at = report.now();
      void response.json().then((receipt: { clientMutationId?: string; revision?: number }) => {
        const sent = request.postDataJSON() as { clientMutationId: string; expectedRevision: number };
        if (receipt?.clientMutationId === sent.clientMutationId && receipt.revision === sent.expectedRevision + 1) {
          acks.set(action.id, { at });
        } else {
          error("Extras receipt", "The mutation receipt did not identify the requested save", action);
        }
      }).catch((problem: unknown) => error("Extras receipt", problem, action));
    }
  });
  page.on("requestfailed", request => {
    pending.delete(request);
    const info = started.get(request), failure = request.failure()?.errorText;
    if (failure === "net::ERR_ABORTED" && request.method() === "GET" && info && info.navigation !== navigation &&
        ["script", "stylesheet", "image", "font"].includes(request.resourceType())) return;
    if (info?.sorting) info.sorting.durationMs = report.now() - info.sorting.ms;
    error("request", request.method() + " " + new URL(request.url()).pathname + " " + String(failure), info?.action);
  });
  page.on("requestfinished", request => { pending.delete(request); });
  page.on("websocket", socket => {
    if (!BROWSER_COLLABORATION_PATH.test(new URL(socket.url()).pathname)) return;
    socket.on("socketerror", problem => error("WebSocket", problem));
    watchSocket(socket, actor, report, current, acks);
  });
  await page.exposeFunction("recordHeavyUseLongTask", (start: number, durationMs: number) => {
    report.longTasks.push({ actor, ms: report.fromBrowserTime(start), durationMs });
  });
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const observer = new PerformanceObserver(list => {
      const record = (window as Window & { recordHeavyUseLongTask?: (start: number, duration: number) => Promise<void> }).recordHeavyUseLongTask;
      for (const entry of list.getEntries()) void record?.(performance.timeOrigin + entry.startTime, entry.duration);
    });
    observer.observe({ type: "longtask", buffered: true });
  });
  return () => [...pending].map(([request, info]) => ({
    url: request.url(), method: request.method(), type: request.resourceType(), ms: info.ms, status: info.status,
  }));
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
  await button.click({ noWaitAfter: true });
}
export async function moveRows(page: Page, moves: { row: string; before: string }[], dispatch: () => void,
  reopen: (url: string) => Promise<unknown>) {
  const from = page.url();
  try {
    await page.locator("[data-z56-sort]").dispatchEvent("click");
    for (const { row, before } of moves) {
      await page.locator(`[data-ohandle="${row}"]`).dispatchEvent("click");
      await page.locator(`[data-z56-dialog] [data-before-row-id="${before}"]`).dispatchEvent("click");
      // The next move and Back are ignored while a preview is pending.
      await page.waitForFunction(({ row, before }) => {
        const ids = [...document.querySelectorAll("[data-orow]")].map(node => node.getAttribute("data-orow"));
        const index = ids.indexOf(row);
        return index >= 0 && ids[index + 1] === before;
      }, { row, before }, { timeout: 6_000 });
    }
    await page.locator("[data-oback]").dispatchEvent("click");
    const accept = page.locator("[data-z56-dialog] [data-oaccept]");
    await accept.waitFor();
    dispatch();
    await accept.dispatchEvent("click");
    await page.locator("[data-oback]").waitFor({ state: "detached", timeout: 12_000 });
  } catch (error) {
    if (new URL(page.url()).searchParams.has("z56-state")) {
      await reopen(from);
    }
    throw error;
  }
}

export function undoHead(page: Page) {
  return page.evaluate<{ epoch: number; label?: string }>(`(async () => {
    const { currentEdits } = await import("/next/app.js");
    const state = currentEdits();
    return { epoch: state.undoEpoch, label: state.undo.at(-1)?.label };
  })()`);
}

export async function deleteUndo(page: Page, deleted: boolean, previous: Awaited<ReturnType<typeof undoHead>>, dispatch: () => void) {
  if (!deleted) return false;
  const head = await undoHead(page);
  // No other edits from this actor have run. A stale or different top entry
  // is never clicked, even if the row is absent from the committed document.
  if (head.epoch <= previous.epoch || head.label !== "Delete row") return false;
  const undo = page.locator('[data-undo][title="Undo Delete row (Cmd/Ctrl+Z)"][aria-disabled="false"]');
  if (!await undo.isVisible()) return false;
  dispatch();
  await undo.dispatchEvent("click", undefined, { timeout: 1000 });
  return true;
}

export function stashAddress(page: Page, script: boolean) {
  const url = new URL(page.url());
  url.searchParams.set("panel", "stash");
  if (script) url.searchParams.set("stash-view", "script");
  else url.searchParams.delete("stash-view");
  return url.href;
}
export async function readStatus(page: Page) {
  const message = await status(page);
  return /could not|couldn.t|failed|wasn.t saved|input not applied|refused/iu.test(message) ? message : "";
}
