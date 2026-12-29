import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { encodeMessage } from "@vera/project-collaboration/client";
import type { Page } from "playwright";
import { expect, it, vi } from "vitest";
import { deleteUndo, watch, type Acks } from "./actors.js";
import { missingAuthors, recordEdit, recordSavedWords, sampleResources, settleReload } from "./measure.js";
import { authoredScript, sameSnapshot, scriptOf } from "./projection.js";
import { HeavyUseReport } from "./report.js";

async function documentFixture(name: string) {
  const url = new URL(`../../../../tests/data/authoring_v2/issue_173/compiler/${name}.input.golden.json`, import.meta.url);
  return (JSON.parse(await readFile(url, "utf8")) as { document: ScriptDocumentV2 }).document;
}

it("reports independent milestones from dispatch even when the editor never renders or saves", async () => {
  const report = new HeavyUseReport(2494, 1, "memory");
  const owner = report.action("typing", "owner", "row-1");
  owner.dispatched = 22_661;
  const editor = report.action("typing", "editor", "row-2");
  editor.dispatched = 22_665;
  vi.spyOn(report, "now").mockReturnValue(56_685);
  await Promise.all([
    recordEdit(report, owner, 4_000, { author: Promise.resolve(22_685), peer: Promise.resolve(22_727) }, () => 22_710),
    recordEdit(report, editor, 4_000, { author: Promise.resolve(22_701), peer: Promise.resolve(undefined) }, () => undefined),
  ]);
  expect(report.timings.filter(sample => sample.action === owner)).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "typing / author render", elapsed: 22_661, ms: 24, outcome: "observed" }),
    expect.objectContaining({ kind: "typing / durable ack", elapsed: 22_661, ms: 49, outcome: "observed" }),
    expect.objectContaining({ kind: "typing / peer render", elapsed: 22_661, ms: 66, outcome: "observed" }),
  ]));
  expect(report.timings.filter(sample => sample.action === editor && sample.outcome === "timeout").map(sample => sample.kind).sort())
    .toEqual(["typing / durable ack", "typing / peer render"]);
});

async function instrumentedPage(report: HeavyUseReport, current: Parameters<typeof watch>[3], acks: Acks = new Map()) {
  const page = Object.assign(new EventEmitter(), {
    mainFrame: () => "main", exposeFunction: vi.fn(), addInitScript: vi.fn(),
  });
  await watch(page as unknown as Page, "owner", report, current, () => false, acks);
  return page;
}

it("records both socket directions, durable sequences, browser tasks and growing Sorting request depth", async () => {
  const report = new HeavyUseReport(2494, 1, "memory");
  const action = report.action("moving", "owner", "row-1");
  action.dispatched = 1;
  const acks: Acks = new Map();
  const page = await instrumentedPage(report, () => action, acks);
  const socket = Object.assign(new EventEmitter(), { url: () => "ws://localhost/authoring/projects/12345678-1234-1234-1234-123456789012/collaboration" });
  page.emit("websocket", socket);
  const send = (seq: number) => {
    const payload = Buffer.from(encodeMessage({ type: "clientUpdate", seq, update: Uint8Array.of(1), restoreRevision: 0 }));
    socket.emit("framesent", { payload });
    return payload.length;
  };
  const receive = (ackedSeq: number) => {
    const payload = Buffer.from(encodeMessage({ type: "status", body: { actorId: "owner", canEdit: true, ackedSeq,
      status: { projectId: "test", liveSequence: ackedSeq, stateVector: "", documentRevision: 0,
        ideasRevision: 0, materialization: "pending", buildable: false, diagnostics: [] } } }));
    socket.emit("framereceived", { payload });
    return payload.length;
  };
  const sent = send(4) + send(5);
  const first = receive(4);
  expect(acks.get(action.id)?.at).toBeUndefined();
  const second = receive(5);
  expect(acks.get(action.id)?.at).toBeDefined();
  expect(report.socketFrames.map(({ direction, bytes }) => [direction, bytes])).toEqual([
    ["sent", sent / 2], ["sent", sent / 2], ["received", first], ["received", second],
  ]);

  const recordLongTask = page.exposeFunction.mock.calls[0]![1] as (start: number, durationMs: number) => void;
  recordLongTask(performance.timeOrigin + report.started + 100, 62);
  expect(report.longTasks).toEqual([{ actor: "owner", ms: 100, durationMs: 62 }]);
  expect(page.addInitScript).toHaveBeenCalledOnce();
  for (const depth of [1, 2, 3]) {
    const body = { action: "preview", operations: Array.from({ length: depth }, () => ({ command: { kind: "move_rows" } })) };
    const request = {
      url: () => "http://localhost/authoring/projects/test/sorting-trial", method: () => "POST", isNavigationRequest: () => false,
      postData: () => JSON.stringify(body), postDataJSON: () => body,
    };
    page.emit("request", request);
    page.emit("response", { request: () => request, status: () => 200, url: request.url });
  }
  expect(report.sorting.map(sample => sample.pendingMoves)).toEqual([1, 2, 3]);
  expect(report.sorting.every(sample => sample.status === 200 && sample.bytes > 0)).toBe(true);
  report.resources.push(await sampleResources(100, () => Promise.resolve(3072)));
  expect(report.summary({ first: 0, last: 1000 })).toContain("| Stored live state (base64 characters) | 3072 |");
  expect(report.summary({ first: 0, last: 1000 })).toContain("maximum pending moves **3**");
});

it("uses the saved Extras mutation receipt for clip Undo", async () => {
  const report = new HeavyUseReport(2494, 1, "memory");
  const undo = report.action("undo clip placement", "owner", "clip");
  undo.dispatched = 50;
  const acks: Acks = new Map();
  const page = await instrumentedPage(report, () => undo, acks);
  const response = (revision: number) => {
    const request = { isNavigationRequest: () => false, method: () => "POST",
      url: () => "http://localhost/authoring/projects/test/document/extras-operations",
      postDataJSON: () => ({ expectedRevision: 5, clientMutationId: "undo-clip" }) };
    page.emit("request", request);
    page.emit("response", { request: () => request, status: () => 200, url: request.url, ok: () => true,
      json: () => Promise.resolve({ clientMutationId: "undo-clip", revision }) });
  };
  response(5);
  await vi.waitFor(() => expect(report.findings).toHaveLength(1));
  expect(acks.has(undo.id)).toBe(false);
  response(6);
  await vi.waitFor(() => expect(acks.get(undo.id)?.at).toBeDefined());
});

it("attributes an aborted mutation to its initiating action and ignores static reads cancelled by navigation", async () => {
  const report = new HeavyUseReport(2494, 1, "memory");
  const sort = report.action("moving", "owner");
  const open = report.action("open", "owner");
  let current = sort;
  const page = await instrumentedPage(report, () => current);
  const failed = { isNavigationRequest: () => false, failure: () => ({ errorText: "net::ERR_ABORTED" }) };
  const asset = { ...failed, url: () => "http://localhost/next/app.js", method: () => "GET", resourceType: () => "script" };
  const mutation = { ...failed, url: () => "http://localhost/authoring/projects/test/sorting-trial", method: () => "POST",
    postData: () => "{}", postDataJSON: () => ({ action: "accept", operations: [] }) };
  page.emit("request", asset);
  page.emit("request", mutation);
  current = open;
  page.emit("request", { isNavigationRequest: () => true, frame: () => "main", method: () => "GET" });
  page.emit("requestfailed", asset);
  page.emit("requestfailed", mutation);
  expect(report.findings).toEqual([expect.objectContaining({ detail: "POST /authoring/projects/test/sorting-trial net::ERR_ABORTED", action: sort })]);
});

it("issues Undo only after a verified delete advances the local history to that action", async () => {
  const dispatchEvent = vi.fn(), dispatch = vi.fn();
  const undo = { isVisible: vi.fn(() => Promise.resolve(true)), dispatchEvent };
  const locator = vi.fn(() => undo);
  const original = { epoch: 10, label: "Type narration" };
  const evaluate = vi.fn()
    .mockResolvedValueOnce({ epoch: 10, label: "Delete row" })
    .mockResolvedValueOnce({ epoch: 11, label: "Type narration" })
    .mockResolvedValueOnce({ epoch: 11, label: "Delete row" });
  const page = { locator, evaluate } as unknown as Page;
  await expect(deleteUndo(page, false, original, dispatch)).resolves.toBe(false);
  expect(evaluate).not.toHaveBeenCalled();
  await expect(deleteUndo(page, true, original, dispatch)).resolves.toBe(false);
  await expect(deleteUndo(page, true, original, dispatch)).resolves.toBe(false);
  expect(locator).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
  await expect(deleteUndo(page, true, original, dispatch)).resolves.toBe(true);
  expect(locator).toHaveBeenCalledWith('[data-undo][title="Undo Delete row (Cmd/Ctrl+Z)"][aria-disabled="false"]');
  expect(dispatchEvent).toHaveBeenCalledOnce();
  expect(dispatch).toHaveBeenCalledOnce();
});

it("waits through a stale reload snapshot and compares clips, notes, brackets and Stash", async () => {
  const [document, clip, note] = await Promise.all([
    documentFixture("root-child-overlay-return"), documentFixture("selected-clip-ntsc"), documentFixture("editor-note-marker"),
  ]);
  const clipRow = clip.activeDraft.blocks[0];
  if (clipRow?.type !== "visual_only") throw new Error("Expected standalone clip fixture");
  document.activeDraft.blocks.push(clipRow);
  document.activeDraft.supportingItems.push(...note.activeDraft.supportingItems);
  document.stash = [{ id: "saved-clip", rows: [clipRow], supportingItems: [] }];
  const snapshot = (doc: ScriptDocumentV2) => ({ script: scriptOf(doc), document: authoredScript(doc) });
  const baseline = snapshot(document);
  const missing = structuredClone(document);
  missing.activeDraft.blocks.pop();
  missing.activeDraft.supportingItems = [];
  expect(scriptOf(missing)).toEqual(baseline.script);
  const withoutBracket = structuredClone(document);
  const narration = withoutBracket.activeDraft.blocks[0]!;
  if (narration.type !== "narration") throw new Error("Expected bracket fixture narration");
  narration.primaryVisualSequence!.slots.pop();
  expect(sameSnapshot(baseline, snapshot(withoutBracket))).toBe(false);
  const withoutStash = structuredClone(document);
  delete withoutStash.stash;
  expect(scriptOf(withoutStash)).toEqual(baseline.script);
  expect(sameSnapshot(baseline, snapshot(withoutStash))).toBe(false);
  const revision = structuredClone(document);
  revision.rowEditRevision = (revision.rowEditRevision ?? 0) + 1;
  revision.liveHeadSequence++;
  revision.liveStateVector = "updated";
  revision.liveContentHash = "updated";
  expect(sameSnapshot(baseline, snapshot(revision))).toBe(true);
  const read = vi.fn<() => Promise<ReturnType<typeof snapshot>>>().mockResolvedValue(baseline).mockResolvedValueOnce(snapshot(missing));
  await expect(settleReload(read, baseline, 1000, 1)).resolves.toMatchObject({ value: baseline, matched: true });
  expect(read).toHaveBeenCalledTimes(2);
  await expect(settleReload(() => Promise.resolve(snapshot(missing)), baseline, 0)).resolves.toMatchObject({ matched: false });
});

it("requires each actor's unique word in the stored row and never counts re-reading an old word as new work", async () => {
  const document = await documentFixture("root-child-overlay-return");
  const row = document.activeDraft.blocks[0]!;
  if (row.type !== "narration") throw new Error("Expected fixture narration");
  const report = new HeavyUseReport(2494, 1, "memory");
  const owner = report.action("typing", "owner", row.id);
  owner.dispatched = 100;
  const editor = report.action("typing", "editor", row.id);
  editor.dispatched = 105;
  const words = new Map([["ownerword", owner], ["editorword", editor]]);
  const seen = new Set<number>();
  row.text += " ownerword";
  recordSavedWords(report, document, words, seen);
  expect(missingAuthors(report, 0)).toEqual(["editor"]);
  row.text += " editorword";
  recordSavedWords(report, document, words, seen);
  expect(missingAuthors(report, 0)).toEqual([]);
  recordSavedWords(report, document, words, seen);
  expect(missingAuthors(report, 101)).toEqual(["owner"]);
});
