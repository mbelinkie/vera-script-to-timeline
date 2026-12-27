import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { chromium, type Browser, type Page, type Route } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
type VisualRow = Extract<ScriptDocumentV2["activeDraft"]["blocks"][number], { type: "visual_only" }>;
type Card = { id: string; holdMs: number };
type RowCards = { rowId: string; cards: Card[] };
type CommandBody = {
  document: ScriptDocumentV2;
  expectedRowEditRevision: number;
  command: { kind: "reorder_visual_only"; rowId: string; payloadIds: string[] };
};
type SavedHead = { projectId: string; revision: number; digest: string; liveSequence: number };
type SavedDocumentView = { projectId: string; revision: number; digest: string; document: ScriptDocumentV2 };
type LiveSnapshot = {
  actorId: string;
  document: ScriptDocumentV2;
  acknowledged: boolean;
  saved: {
    head: SavedHead | null;
    materialization: string;
    pending: boolean;
    refused: boolean;
  };
};

const seedUrl = new URL(
  "../../../tests/data/authoring_v2/issue_173/compiler/visual-only-image-still-25fps-default.input.golden.json",
  import.meta.url,
);
const sync = (page: Page) => page.locator(".collaboration-panel__sync");
const saved = (page: Page) => expect.poll(() => page.locator("#save-status").innerText(), { timeout: 15_000 }).toBe("Saved");

function rowCards(document: ScriptDocumentV2): RowCards[] {
  return document.activeDraft.blocks.map((row) => {
    if (row.type !== "visual_only") throw new Error("Unexpected nonvisual fixture row");
    return {
      rowId: row.id,
      cards: [row, ...(row.additionalVisuals ?? [])].map((item) => {
        const holdMs = item.visualOnlyTiming.durationOverrideMs;
        if (typeof holdMs !== "number") throw new Error("Expected an explicit still hold");
        return { id: item.payload.payloadId, holdMs };
      }),
    };
  });
}

/** Two generated still-only rows, each with three unique cards and explicit holds. */
async function seedProject(h: Fixture) {
  const projectId = randomUUID();
  const { document } = JSON.parse(readFileSync(seedUrl, "utf8")) as { document: ScriptDocumentV2 };
  const template = document.activeDraft.blocks[0];
  if (template?.type !== "visual_only") throw new Error("The still fixture has no visual-only row");
  const holds = [[1500, 2500, 3500], [4500, 5500, 6500]] as const;
  const rows: VisualRow[] = holds.map((durations, index) => {
    const placements = durations.map((durationOverrideMs) => ({
      payload: { ...structuredClone(template.payload), payloadId: randomUUID() },
      visualOnlyTiming: { kind: "visual_only" as const, durationOverrideMs },
    }));
    const [first, second, third] = placements;
    if (!first || !second || !third) throw new Error("The generated row must have three visuals");
    const additionalVisuals: NonNullable<VisualRow["additionalVisuals"]> = [second, third];
    return {
      ...structuredClone(template),
      id: randomUUID(),
      orderKey: `a${index}`,
      ...first,
      additionalVisuals,
    };
  });
  document.id = randomUUID();
  document.projectId = projectId;
  document.title = "Concurrent visual-card reorder";
  document.activeDraft.blocks = rows;
  const expected = rowCards(document);
  await h.documents.createProject(h.actors.owner!, {
    projectId,
    title: document.title,
    clientRequestId: randomUUID(),
    document,
  });
  await h.auth.changeMembership(projectId, h.actors.owner!, h.actors.editor!.principalId, "editor");
  return { projectId, expected };
}

const row = (page: Page, rowId: string) =>
  page.locator(`#script-rows .script-row[data-row-id="${rowId}"]`);

/** Use the same native card drag as the accepted single-editor #621 regression. */
async function dragBefore(page: Page, rowId: string, from: string, before: string) {
  const cards = row(page, rowId);
  await cards.locator(`.visual-card[data-payload-id="${from}"]`).dragTo(
    cards.locator(`.visual-card[data-payload-id="${before}"]`),
    { sourcePosition: { x: 12, y: 12 }, targetPosition: { x: 20, y: 4 } },
  );
}

async function domCards(page: Page, rowId: string): Promise<Card[]> {
  return row(page, rowId).locator(".visual-card[data-payload-id]").evaluateAll((cards) =>
    cards.map((card) => {
      const id = card.getAttribute("data-payload-id");
      const input = card.querySelector<HTMLInputElement>("input[data-visual-hold]");
      if (!id || !input || input.dataset.visualHold !== id || !input.value.trim()) {
        throw new Error("Card identity and its saved hold input must stay paired");
      }
      const holdMs = Math.round(Number(input.value) * 1000);
      if (!Number.isSafeInteger(holdMs) || holdMs <= 0) throw new Error("Invalid rendered still hold");
      return { id, holdMs };
    }));
}

async function assertDom(page: Page, expected: RowCards[]) {
  await expect.poll(() => page.locator("#script-rows .script-row").evaluateAll((rows) =>
    rows.map((item) => item.getAttribute("data-row-id")))).toEqual(expected.map((item) => item.rowId));
  for (const item of expected) {
    await expect.poll(() => domCards(page, item.rowId)).toEqual(item.cards);
  }
}

async function actorPage(browser: Browser, h: Fixture, who: "owner" | "editor", projectId: string) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addCookies([{
    name: "qa_account",
    value: h.cookies[who]!.slice(11),
    url: h.origin,
    httpOnly: true,
    sameSite: "Strict",
  }]);
  const page = await context.newPage();
  const errors: string[] = [];
  const puts: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (request.method() === "PUT" && new URL(request.url()).pathname.endsWith("/document")) {
      puts.push(request.url());
    }
  });
  await page.goto(`${h.origin}/classic?project=${projectId}`);
  await expect.poll(() => sync(page).innerText(), { timeout: 15_000 }).toBe("Synced");
  await saved(page);
  await expect.poll(() => page.locator("#undo").isDisabled()).toBe(true);
  await expect.poll(() => page.locator("#undo-history li").allTextContents())
    .toEqual(["Nothing to undo in this session"]);
  return { page, errors, puts };
}

async function liveRead(page: Page): Promise<LiveSnapshot> {
  const snapshot = await page.evaluate(`import("/app.js").then(({ currentLiveAuthoring, acknowledgedSavedHead }) => {
    const binding = currentLiveAuthoring();
    if (!binding) throw new Error("The live authoring binding is not ready");
    const live = binding.read();
    return {
      actorId: live.actorId,
      document: live.document,
      acknowledged: live.acknowledged,
      saved: acknowledgedSavedHead(),
    };
  })`);
  return snapshot as LiveSnapshot;
}

async function waitForAcceptedCards(page: Page, expected: RowCards[], options: { allowPending?: boolean } = {}) {
  await expect.poll(async () => {
    const live = await liveRead(page);
    return live.acknowledged && live.saved.head && live.saved.materialization === "current" &&
      (options.allowPending || !live.saved.pending) && !live.saved.refused &&
      JSON.stringify(rowCards(live.document)) === JSON.stringify(expected)
      ? live.saved.head
      : null;
  }, { timeout: 6_000, interval: 50 }).not.toBeNull();
  return liveRead(page);
}

async function freshSavedDocument(h: Fixture, projectId: string, who: "owner" | "editor") {
  const response = await h.request(`/authoring/projects/${projectId}/document`, who);
  expect(response.status).toBe(200);
  return await response.json() as SavedDocumentView;
}

/** Read through both authenticated host sessions, not either browser's live cache. */
async function assertFreshSavedCards(
  h: Fixture,
  projectId: string,
  expected: RowCards[],
  head: SavedHead,
) {
  const [owner, editor] = await Promise.all([
    freshSavedDocument(h, projectId, "owner"),
    freshSavedDocument(h, projectId, "editor"),
  ]);
  for (const saved of [owner, editor]) {
    expect(saved.projectId).toBe(projectId);
    expect(saved.revision).toBe(head.revision);
    expect(saved.digest).toBe(head.digest);
    expect(rowCards(saved.document)).toEqual(expected);
  }
  expect(owner.document).toEqual(editor.document);
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Hold only this project's exact visual-only reorder command for this row. */
function holdReorder(page: Page, projectId: string, rowId: string) {
  const release = deferred<void>();
  const bodies: CommandBody[] = [];
  const activeHandlers = new Set<Promise<void>>();
  const pattern = "**/authoring/command";
  const handler = async (route: Route) => {
    let finish!: () => void;
    const finished = new Promise<void>((done) => { finish = done; });
    activeHandlers.add(finished);
    try {
      const request = route.request();
      if (request.method() !== "POST" || new URL(request.url()).pathname !== "/authoring/command") {
        await route.continue();
        return;
      }
      let parsed: unknown;
      try {
        parsed = request.postDataJSON();
      } catch {
        await route.continue();
        return;
      }
      if (!parsed || typeof parsed !== "object") {
        await route.continue();
        return;
      }
      const body = parsed as CommandBody;
      if (body.document?.projectId !== projectId || body.command?.kind !== "reorder_visual_only" ||
          body.command.rowId !== rowId) {
        await route.continue();
        return;
      }
      bodies.push(body);
      await release.promise;
      await route.continue();
    } finally {
      finish();
      activeHandlers.delete(finished);
    }
  };
  return {
    install: () => page.route(pattern, handler),
    count: () => bodies.length,
    body: () => bodies[0],
    release: () => release.resolve(undefined),
    dispose: async () => {
      await page.unroute(pattern, handler);
      release.resolve(undefined);
      await Promise.all([...activeHandlers]);
    },
  };
}

function reorder(expected: RowCards[], rowIndex: number, indices: number[]): RowCards[] {
  const result = structuredClone(expected);
  const target = result[rowIndex];
  if (!target) throw new Error(`Missing generated row ${rowIndex}`);
  target.cards = indices.map((index) => {
    const card = target.cards[index];
    if (!card) throw new Error(`Missing generated card ${index}`);
    return card;
  });
  return result;
}

it("#917 captures overlapping visual-card reorders on one acknowledged basis and refuses the stale peer", async () => {
  const h = await accountFixture();
  let ownerBrowser: Browser | undefined;
  let editorBrowser: Browser | undefined;
  let ownerBarrier: ReturnType<typeof holdReorder> | undefined;
  let editorBarrier: ReturnType<typeof holdReorder> | undefined;
  try {
    const project = await seedProject(h);
    // Independent Chromium processes and independently authenticated principals.
    ownerBrowser = await chromium.launch();
    editorBrowser = await chromium.launch();
    const owner = await actorPage(ownerBrowser, h, "owner", project.projectId);
    const editor = await actorPage(editorBrowser, h, "editor", project.projectId);
    const [ownerInitial, editorInitial] = await Promise.all([liveRead(owner.page), liveRead(editor.page)]);
    expect(ownerInitial.actorId).not.toBe(editorInitial.actorId);
    for (const initial of [ownerInitial, editorInitial]) {
      expect(initial.acknowledged).toBe(true);
      expect(initial.saved.head).not.toBeNull();
      expect(initial.saved.materialization).toBe("current");
      expect(initial.saved.pending).toBe(false);
      expect(initial.saved.refused).toBe(false);
      expect(rowCards(initial.document)).toEqual(project.expected);
    }
    expect(ownerInitial.document).toEqual(editorInitial.document);
    expect(ownerInitial.saved.head).toEqual(editorInitial.saved.head);
    await Promise.all([assertDom(owner.page, project.expected), assertDom(editor.page, project.expected)]);

    const [firstRow, secondRow] = project.expected;
    if (!firstRow || !secondRow) throw new Error("The generated project must have two visual-only rows");
    const expectedOwner = reorder(project.expected, 0, [2, 0, 1]);
    const ownerPayloadIds = expectedOwner[0]!.cards.map((card) => card.id);
    const editorPayloadIds = reorder(project.expected, 1, [1, 0, 2])[1]!.cards.map((card) => card.id);
    ownerBarrier = holdReorder(owner.page, project.projectId, firstRow.rowId);
    editorBarrier = holdReorder(editor.page, project.projectId, secondRow.rowId);
    await Promise.all([ownerBarrier.install(), editorBarrier.install()]);

    // These are real native card drags. Each request is paused only after its
    // exact project/row/command body has reached the browser route boundary.
    await Promise.all([
      dragBefore(owner.page, firstRow.rowId, firstRow.cards[2]!.id, firstRow.cards[0]!.id),
      dragBefore(editor.page, secondRow.rowId, secondRow.cards[1]!.id, secondRow.cards[0]!.id),
    ]);
    await Promise.all([
      expect.poll(() => ownerBarrier!.count(), { timeout: 4_000 }).toBe(1),
      expect.poll(() => editorBarrier!.count(), { timeout: 4_000 }).toBe(1),
    ]);
    const ownerBody = ownerBarrier.body();
    const editorBody = editorBarrier.body();
    if (!ownerBody || !editorBody) throw new Error("Both reorder requests must be captured before release");
    expect(ownerBody.document).toEqual(editorBody.document);
    expect(ownerBody.document).toEqual(ownerInitial.document);
    expect(rowCards(ownerBody.document)).toEqual(project.expected);
    expect(editorBody.command).toEqual({
      kind: "reorder_visual_only",
      rowId: secondRow.rowId,
      payloadIds: editorPayloadIds,
    });
    expect(ownerBody.command).toEqual({
      kind: "reorder_visual_only",
      rowId: firstRow.rowId,
      payloadIds: ownerPayloadIds,
    });
    expect(ownerBody.expectedRowEditRevision).toBe(ownerBody.document.rowEditRevision ?? 0);
    expect(editorBody.expectedRowEditRevision).toBe(editorBody.document.rowEditRevision ?? 0);
    expect(editorBody.expectedRowEditRevision).toBe(ownerBody.expectedRowEditRevision);

    // Accept A while B remains held. Do not release B until both clients have
    // observed A's acknowledged live head, so B must be refused as stale.
    ownerBarrier.release();
    const [ownerAccepted, editorAccepted] = await Promise.all([
      waitForAcceptedCards(owner.page, expectedOwner),
      // B's browser command is still pending at the route barrier, but its
      // live document and acknowledged head must already include A.
      waitForAcceptedCards(editor.page, expectedOwner, { allowPending: true }),
    ]);
    expect(ownerAccepted.saved.head).toEqual(editorAccepted.saved.head);

    editorBarrier.release();
    await expect.poll(() => editor.page.locator("#save-status").innerText(), { timeout: 6_000 })
      .toBe("The script changed while that edit was being prepared. Try again on the current script.");
    const editorAfterRefusal = await waitForAcceptedCards(editor.page, expectedOwner);
    const ownerAfterRefusal = await waitForAcceptedCards(owner.page, expectedOwner);
    expect(editorAfterRefusal.saved.head).toEqual(ownerAfterRefusal.saved.head);
    expect(editorAfterRefusal.saved.pending).toBe(false);
    expect(editorAfterRefusal.saved.refused).toBe(false);
    expect(ownerAfterRefusal.saved.pending).toBe(false);
    expect(ownerAfterRefusal.saved.refused).toBe(false);
    await Promise.all([assertDom(owner.page, expectedOwner), assertDom(editor.page, expectedOwner)]);
    await saved(owner.page);
    await expect.poll(() => editor.page.locator("#save-status").innerText(), { timeout: 2_000 })
      .toBe("The script changed while that edit was being prepared. Try again on the current script.");
    await expect.poll(() => owner.page.locator("#undo").isEnabled(), { timeout: 2_000 }).toBe(true);
    await expect.poll(() => owner.page.locator("#undo-history li").allTextContents())
      .toEqual(["Reorder visuals"]);
    await expect.poll(() => editor.page.locator("#undo").isDisabled()).toBe(true);
    await expect.poll(() => editor.page.locator("#undo-history li").allTextContents())
      .toEqual(["Nothing to undo in this session"]);
    const ownerOnlyHead = ownerAfterRefusal.saved.head;
    if (!ownerOnlyHead) throw new Error("A's accepted reorder must have an acknowledged saved head");
    await assertFreshSavedCards(h, project.projectId, expectedOwner, ownerOnlyHead);
    expect(ownerBarrier.count()).toBe(1);
    expect(editorBarrier.count()).toBe(1);
    expect([...owner.errors, ...editor.errors]).toEqual([]);
    expect([...owner.puts, ...editor.puts]).toEqual([]);

    // Remove the response barriers before retrying through the ordinary UI.
    await Promise.all([ownerBarrier.dispose(), editorBarrier.dispose()]);
    ownerBarrier = undefined;
    editorBarrier = undefined;

    const expectedBoth = reorder(expectedOwner, 1, [1, 0, 2]);
    await dragBefore(editor.page, secondRow.rowId, secondRow.cards[1]!.id, secondRow.cards[0]!.id);
    await Promise.all([saved(owner.page), saved(editor.page)]);
    await Promise.all([assertDom(owner.page, expectedBoth), assertDom(editor.page, expectedBoth)]);
    const [ownerAfterRetry, editorAfterRetry] = await Promise.all([
      waitForAcceptedCards(owner.page, expectedBoth),
      waitForAcceptedCards(editor.page, expectedBoth),
    ]);
    expect(ownerAfterRetry.saved.head).toEqual(editorAfterRetry.saved.head);
    expect(await owner.page.locator("#undo-history li").allTextContents()).toEqual(["Reorder visuals"]);
    expect(await editor.page.locator("#undo-history li").allTextContents()).toEqual(["Reorder visuals"]);
    await expect.poll(() => owner.page.locator("#undo").isEnabled()).toBe(true);
    await expect.poll(() => editor.page.locator("#undo").isEnabled()).toBe(true);
    const retryHead = ownerAfterRetry.saved.head;
    if (!retryHead) throw new Error("Both accepted reorders must have an acknowledged saved head");
    await assertFreshSavedCards(h, project.projectId, expectedBoth, retryHead);

    // A's later Undo must remove only A's own accepted reorder. B's action
    // and its per-session history entry remain intact.
    await owner.page.getByRole("button", { name: "Undo Reorder visuals", exact: true }).click();
    const expectedAfterOwnerUndo = reorder(project.expected, 1, [1, 0, 2]);
    await Promise.all([saved(owner.page), saved(editor.page)]);
    await Promise.all([
      assertDom(owner.page, expectedAfterOwnerUndo),
      assertDom(editor.page, expectedAfterOwnerUndo),
    ]);
    const [ownerAfterUndo, editorAfterUndo] = await Promise.all([
      waitForAcceptedCards(owner.page, expectedAfterOwnerUndo),
      waitForAcceptedCards(editor.page, expectedAfterOwnerUndo),
    ]);
    expect(ownerAfterUndo.saved.head).toEqual(editorAfterUndo.saved.head);
    await expect.poll(() => owner.page.locator("#undo").isDisabled()).toBe(true);
    await expect.poll(() => owner.page.locator("#undo-history li").allTextContents())
      .toEqual(["Nothing to undo in this session"]);
    await expect.poll(() => editor.page.locator("#undo").isEnabled()).toBe(true);
    await expect.poll(() => editor.page.locator("#undo-history li").allTextContents())
      .toEqual(["Reorder visuals"]);
    const undoHead = ownerAfterUndo.saved.head;
    if (!undoHead) throw new Error("A's Undo must have an acknowledged saved head");
    await assertFreshSavedCards(h, project.projectId, expectedAfterOwnerUndo, undoHead);
    await Promise.all([saved(owner.page), saved(editor.page)]);
    expect([...owner.errors, ...editor.errors]).toEqual([]);
    expect([...owner.puts, ...editor.puts]).toEqual([]);
  } finally {
    try {
      await Promise.all([ownerBarrier?.dispose(), editorBarrier?.dispose()]);
    } finally {
      try {
        await Promise.all([ownerBrowser?.close(), editorBrowser?.close()]);
      } finally {
        await h.stop();
      }
    }
  }
}, 120_000);
