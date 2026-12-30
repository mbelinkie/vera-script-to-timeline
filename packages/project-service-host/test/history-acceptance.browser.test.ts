import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page, type Route } from "playwright";
import type {
  CheckpointApprovalReceipt, CheckpointCreateReceipt, CheckpointPage, CheckpointView,
  DocumentHistoryPage, DocumentRevisionView, DocumentView,
} from "@vera/project-documents";
import { expect, it } from "vitest";
import { ProjectCommentService } from "@vera/project-documents";
import { accountFixture } from "./account-fixture.js";
import { caret, enterAndHold, interceptable, prose, savedTexts, shows, studio, texts } from "./next-live-studio.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
type Actor = "owner" | "editor" | "viewer";
const roles = ["owner", "editor", "viewer"] as const;
const projectPath = (h: Fixture) => "/authoring/projects/" + h.projectId;

async function send<T>(h: Fixture, who: Actor | "outsider", suffix: string, status = 200, body?: object): Promise<T> {
  const response = await h.request(projectPath(h) + suffix, who, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  expect(response.status, who + " " + suffix).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return await response.json() as T;
}

function assertIso(value: string) {
  expect(new Date(value).toISOString()).toBe(value);
}

// Real saved revisions, before any browser presence creates a live room.
// These are fixture edits via the document service, not account UI edits.
async function seedHistory(h: Fixture) {
  const head = () => send<DocumentView>(h, "viewer", "/document");
  const initial = await head();
  expect(initial.revision).toBe(0);
  expect(initial.document).toEqual(h.document);
  const genesis = await send<DocumentRevisionView>(h, "viewer", "/history/0");
  expect(genesis.attribution).toMatchObject({
    revision: 0, expectedRevision: null, actorId: h.actors.owner!.principalId,
    digest: initial.digest, restoreOrigin: null,
  });
  assertIso(genesis.attribution.createdAt);
  const details = [genesis];
  let saved = initial;
  async function edit(who: "owner" | "editor", title: string) {
    const document = { ...saved.document, title };
    const clientMutationId = randomUUID();
    const receipt = await h.documents.putDocument(h.projectId, h.actors[who]!, {
      expectedRevision: saved.revision, clientMutationId, document,
    });
    expect(receipt).toMatchObject({
      projectId: h.projectId, revision: saved.revision + 1, clientMutationId, duplicateDelivery: false,
    });
    expect(receipt.digest).not.toBe(saved.digest);
    const detail = await send<DocumentRevisionView>(h, who, "/history/" + receipt.revision);
    expect(detail).toEqual({
      projectId: h.projectId, revision: receipt.revision, digest: receipt.digest, document,
      attribution: {
        revision: receipt.revision, expectedRevision: saved.revision, actorId: h.actors[who]!.principalId,
        clientMutationId, digest: receipt.digest, createdAt: detail.attribution.createdAt, restoreOrigin: null,
      },
    });
    assertIso(detail.attribution.createdAt);
    saved = { projectId: h.projectId, revision: receipt.revision, digest: receipt.digest, document };
    details.push(detail);
  }
  for (let i = 1; i <= 20; i++) {
    await edit(i % 2 ? "editor" : "owner", "Integrated history revision " + i);
  }
  const source = await send<DocumentView>(h, "editor", "/document");
  expect(source).toEqual(saved);
  const body = {
    checkpointId: randomUUID(), clientMutationId: randomUUID(),
    name: "Integrated saved cut", sourceRevision: source.revision,
  };
  const denied = { ...body, checkpointId: randomUUID(), clientMutationId: randomUUID() };
  expect(await send(h, "viewer", "/checkpoints", 403, denied)).toEqual({ error: "action_not_allowed" });
  expect(await send<CheckpointPage>(h, "viewer", "/checkpoints")).toEqual({
    projectId: h.projectId, checkpoints: [], nextBeforeCheckpointId: null,
  });
  const created = await send<CheckpointCreateReceipt>(h, "editor", "/checkpoints", 201, body);
  const frozen: CheckpointView = {
    projectId: h.projectId, checkpointId: body.checkpointId, name: body.name,
    sourceRevision: source.revision, sourceDigest: source.digest, documentId: source.document.id,
    document: source.document, createdBy: h.actors.editor!.principalId, createdAt: created.createdAt, approval: null,
  };
  assertIso(frozen.createdAt);
  expect(created).toEqual({ ...frozen, clientMutationId: body.clientMutationId, duplicateDelivery: false });
  const path = "/checkpoints/" + body.checkpointId;
  expect(await send(h, "viewer", path)).toEqual(frozen);

  await edit("editor", "Integrated history revision 21 after checkpoint");
  const latest = await head();
  expect(latest).toEqual(saved);
  expect(latest.revision).toBe(source.revision + 1);
  expect(latest.digest).not.toBe(source.digest);
  expect(await send(h, "viewer", path)).toEqual(frozen);
  for (const who of ["editor", "viewer"] as const) {
    expect(await send(h, who, path + "/approve", 403, { clientMutationId: randomUUID() }))
      .toEqual({ error: "action_not_allowed" });
    expect(await send(h, "viewer", path)).toEqual(frozen);
  }
  const approvalIntent = { clientMutationId: randomUUID() };
  const approved = await send<CheckpointApprovalReceipt>(h, "owner", path + "/approve", 201, approvalIntent);
  const approval = { approvedBy: h.actors.owner!.principalId, approvedAt: approved.approvedAt };
  assertIso(approval.approvedAt);
  expect(approved).toEqual({
    projectId: h.projectId, checkpointId: body.checkpointId, ...approvalIntent, ...approval, duplicateDelivery: false,
  });
  const checkpoint = { ...frozen, approval };
  expect(await send(h, "editor", "/checkpoints", 200, body)).toEqual({ ...created, duplicateDelivery: true });
  expect(await head()).toEqual(latest);
  return { head: latest, details, checkpoint };
}

async function assertAccountHistory(h: Fixture, evidence: Awaited<ReturnType<typeof seedHistory>>) {
  const { head, details, checkpoint } = evidence;
  const descending = [...details].reverse();
  const { document, projectId, ...summary } = checkpoint;
  expect(document).toEqual(details[checkpoint.sourceRevision]!.document);
  for (const who of roles) {
    const first = await send<DocumentHistoryPage>(h, who, "/history?limit=20");
    expect(first.projectId).toBe(h.projectId);
    expect(first.revisions.map(r => r.revision)).toEqual(descending.slice(0, 20).map(r => r.revision));
    expect(first.nextBeforeRevision).toBe(2);
    const last = await send<DocumentHistoryPage>(h, who, "/history?limit=20&beforeRevision=" + first.nextBeforeRevision);
    expect(last.projectId).toBe(h.projectId);
    expect(last.nextBeforeRevision).toBeNull();
    expect(last.revisions.map(r => r.revision)).toEqual([1, 0]);
    const rows = [...first.revisions, ...last.revisions];
    expect(rows).toHaveLength(22);
    for (const [index, row] of rows.entries()) {
      expect(row).toMatchObject(descending[index]!.attribution);
      expect(row.changeSummary).toBe(row.revision === 0 ? "Created script" : "Updated script title");
    }
    expect(await send(h, who, "/document")).toEqual(head);
    expect(await send(h, who, "/checkpoints/" + checkpoint.checkpointId)).toEqual(checkpoint);
    const list = await send<CheckpointPage>(h, who, "/checkpoints?limit=20");
    expect(list).toMatchObject({ projectId, checkpoints: [summary], nextBeforeCheckpointId: null });
    expect(list.checkpoints).toHaveLength(1);
    for (const detail of details) {
      expect(await send(h, who, "/history/" + detail.revision)).toEqual(detail);
    }
  }
  expect(await send(h, "outsider", "/history?limit=20", 403)).toEqual({ error: "action_not_allowed" });
}

// Authenticated host routes only. The last test here does the same through the
// real controls.
it("#896 authenticated saved History seam: three real roles, exclusive paging and immutable approved checkpoint", async () => {
  const h = await accountFixture();
  try {
    for (const [who, role] of [["owner", "producer"], ["editor", "editor"], ["viewer", "viewer"]] as const) {
      expect(await send(h, who, "/access")).toMatchObject({ actorId: h.actors[who]!.principalId, role });
    }
    const evidence = await seedHistory(h);
    await assertAccountHistory(h, evidence);
  } finally {
    await h.stop();
  }
}, 120_000);

const namedActors = { owner: "Dana Producer", editor: "Synthetic Editor", viewer: "Synthetic Viewer" };
const actorLabels = { ...namedActors, owner: "Dana" };
const historyUrl = (h: Fixture, id: string = h.projectId) => h.origin + "/next/?project=" + id + "&float=history";
const historyRoot = (page: Page) => page.locator("[data-z62-history]");
const time = (iso: string) => new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC",
}).format(new Date(iso));

async function readMountedHistory(page: Page, h: Fixture, role: Actor, evidence: Awaited<ReturnType<typeof seedHistory>>,
  navigate: () => Promise<unknown>) {
  const root = historyRoot(page);
  const base = h.origin + projectPath(h);
  // The second page asks for the rest of the opening, or 20 rows if the host was slow (#1821).
  const plain = (path: string) => path.replace("limit=80&", "limit=20&");
  const paths = ["/history?limit=20", "/history?limit=20&beforeRevision=2", "/checkpoints?limit=20"];
  const observed: string[] = [];
  const track = (request: import("playwright").Request) => {
    if (request.url().startsWith(base + "/history?") || request.url().startsWith(base + "/checkpoints?"))
      observed.push(request.method() + " " + plain(request.url().slice(base.length)));
  };
  page.on("request", track);
  try {
    const responses = paths.map(path => page.waitForResponse(response =>
      plain(response.url()) === base + path && response.request().method() === "GET"));
    const [[first, last, cuts]] = await Promise.all([Promise.all(responses.map(async response => {
      const received = await response;
      expect(received.status()).toBe(200);
      expect(received.headers()["cache-control"]).toBe("no-store");
      return await received.json() as { authorLabelsVersion: string };
    })), navigate()]);
    await root.waitFor({ state: "visible" });
    await expect.poll(() => root.getAttribute("data-z62-history")).toBe("available");
    expect(await page.locator("#next-frame").getAttribute("data-project-id")).toBe(h.projectId);
    expect(await page.locator("#next-frame").getAttribute("data-revision")).toBe(String(evidence.head.revision));
    expect(observed).toEqual(paths.map(path => "GET " + path));
    const descending = [...evidence.details].reverse();
    const labels = new Map(roles.map(role => [h.actors[role]!.principalId, actorLabels[role]]));
    const expectedRows = descending.map(({ attribution }) => ({
      ...attribution,
      changeSummary: attribution.revision === 0 ? "Created script" : "Updated script title",
      actorDisplayName: labels.get(attribution.actorId),
    }));
    const authorLabelsVersion = first?.authorLabelsVersion;
    expect(authorLabelsVersion).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(first).toEqual({ projectId: h.projectId, revisions: expectedRows.slice(0, 20), nextBeforeRevision: 2, authorLabelsVersion });
    expect(last).toEqual({ projectId: h.projectId, revisions: expectedRows.slice(20), nextBeforeRevision: null, authorLabelsVersion });
    const { document, projectId, ...summary } = evidence.checkpoint;
    expect(document).toEqual(evidence.details[summary.sourceRevision]!.document);
    expect(cuts).toEqual({ projectId, checkpoints: [{
      ...summary, createdByDisplayName: actorLabels.editor, approvedByDisplayName: actorLabels.owner,
    }], nextBeforeCheckpointId: null, authorLabelsVersion });
    const rows = root.locator("[data-z62-revision]");
    expect(await rows.evaluateAll(items => items.map(item => item.getAttribute("data-z62-revision"))))
      .toEqual(descending.map(row => String(row.revision)));
    for (const row of expectedRows) {
      const item = root.locator('[data-z62-revision="' + row.revision + '"]');
      expect(await item.locator('[data-df-node="0.7.0.0"]').getAttribute("title"))
        .toBe("Revision " + row.revision + " · " + row.actorDisplayName + " · " + time(row.createdAt));
      expect(await item.innerText()).toContain(row.changeSummary);
    }
    expect(await root.locator("[data-r32head]").getAttribute("title")).toBe(
      "Current: revision " + evidence.head.revision + " · " + namedActors.editor + " · " + time(expectedRows[0]!.createdAt));
    const card = root.locator('[data-r32cp="' + summary.checkpointId + '"]');
    expect(await card.getAttribute("data-z62-approved")).toBe("true");
    expect(await card.locator('[data-df-node="0.4.2"]').evaluate(node => getComputedStyle(node).borderTopColor))
      .toBe("rgb(31, 90, 51)");
    expect(await card.innerText()).toContain(summary.name);
    expect(await card.innerText()).toContain("Revision " + summary.sourceRevision + " · named by " + namedActors.editor + " · " +
      (summary.createdAt.slice(0, 10) === new Date().toISOString().slice(0, 10) ? "Today, " : "") + time(summary.createdAt));
    expect(await card.innerText()).toContain("Approved by " + actorLabels.owner);
    // Whoever may edit can name and restore; a read-only member has neither control.
    // Nobody is offered Approve on a checkpoint that is already approved.
    for (const control of [root.locator("#r32-cp-name"), root.locator("[data-r32cp-save]"), card.locator("[data-r32cp-restore]")]) {
      if (role === "viewer") expect(await control.count()).toBe(0);
      else await expect.poll(() => control.isEnabled()).toBe(true);
    }
    expect(await root.getByRole("button", { name: /^Approve$/i }).count()).toBe(0);
    expect(await root.getByText("More revisions are available.").count()).toBe(0);
    return { first, last, cuts };
  } finally { page.off("request", track); }
}

async function assertClosed(page: Page, key: "Escape" | "Enter") {
  const close = historyRoot(page).locator("[data-r32hist-close]");
  await close.focus();
  expect(await close.evaluate(node => node === document.activeElement)).toBe(true);
  await page.keyboard.press(key);
  await historyRoot(page).waitFor({ state: "detached" });
  expect(new URL(page.url()).searchParams.has("float")).toBe(false);
}

async function assertDeniedProject(page: Page, h: Fixture, id: string) {
  const denied = page.waitForResponse(response =>
    response.url() === h.origin + "/authoring/projects/" + id + "/document" &&
    response.request().method() === "GET");
  await page.goto(historyUrl(h, id));
  expect([403, 404]).toContain((await denied).status());
  await page.locator('#next-frame[data-state="error"]').waitFor();
  expect(await page.locator("#next-status").innerText()).toBe(
    `Could not load the project. Open it in an authorized browser.\nMember code: ${h.actors.viewer!.principalId}`,
  );
  expect(await page.locator("#next-frame").getAttribute("data-project-id")).toBeNull();
  expect(await historyRoot(page).count()).toBe(0);
  expect(await page.locator("[data-z62-revision], [data-r32cp]").count()).toBe(0);
}

it("#896 Chromium rebuilt account History: three roles, paginated read, reload/restart and denied access", async () => {
  // Use the shared fixture's synthetic display-name provider, matching main's
  // account identity wiring rather than overriding document history names.
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
    namedActors);
  let browser: Browser | undefined;
  try {
    const evidence = await seedHistory(h);
    // A genuinely separate project, with an authorized outsider and an
    // immutable checkpoint to use in a single negative response injection.
    const foreignId = randomUUID();
    const foreignDocument = { ...h.document, id: randomUUID(), projectId: foreignId, title: "Foreign project sentinel" };
    await h.documents.createProject(h.actors.outsider!, {
      projectId: foreignId, title: foreignDocument.title, clientRequestId: randomUUID(), document: foreignDocument,
    });
    const foreignCut = await h.documents.createCheckpoint(foreignId, h.actors.outsider!, {
      checkpointId: randomUUID(), clientMutationId: randomUUID(), sourceRevision: 0, name: "Foreign checkpoint sentinel",
    });
    const foreignResponse = await h.request("/authoring/projects/" + foreignId + "/checkpoints?limit=20", "outsider");
    expect(foreignResponse.status).toBe(200);
    const foreignPage = await foreignResponse.json() as CheckpointPage;
    expect(foreignPage.projectId).toBe(foreignId);
    expect(foreignPage.checkpoints[0]?.checkpointId).toBe(foreignCut.checkpointId);

    browser = await chromium.launch();
    const contexts = new Map<Actor, BrowserContext>();
    const receipts = new Map<Actor, Awaited<ReturnType<typeof readMountedHistory>>>();
    const mutations: string[] = [];
    const trackPage = async (context: BrowserContext) => {
      const page = await context.newPage();
      page.on("request", request => {
        if (request.method() !== "GET" && request.url().includes("/checkpoints")) mutations.push(request.method());
      });
      return page;
    };
    for (const role of roles) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: "UTC" });
      contexts.set(role, context);
      await context.addCookies([{ name: "qa_account", value: h.cookies[role]!.slice(11),
        url: h.origin, httpOnly: true, sameSite: "Strict" }]);
      const page = await trackPage(context);
      const first = await readMountedHistory(page, h, role, evidence, async () => {
        // #1713 wired the rebuilt toolbar for all three native roles. Open
        // from the real account shell, without a float parameter or seed mode.
        await page.goto(h.origin + "/next/?project=" + h.projectId);
        const opener = page.locator("button[data-r32hist-btn]");
        await opener.waitFor({ state: "visible" });
        // The toolbar shows while the page still loads, and is drawn once more when the Library count
        // arrives. The page keeps the focus then, but on a new button, so act on the finished page.
        await page.locator('#next-frame[data-state="ready"]').waitFor({ state: "attached" });
        expect(await opener.isEnabled()).toBe(true);
        expect(await opener.getAttribute("data-z11-unwired")).toBeNull();
        expect(await historyRoot(page).count()).toBe(0);
        await opener.focus();
        expect(await opener.evaluate(node => node === document.activeElement)).toBe(true);
        await opener.press("Enter");
        await page.waitForURL(historyUrl(h));
      });
      receipts.set(role, first);
      expect(await readMountedHistory(page, h, role, evidence, () => page.reload())).toEqual(first);
      await assertClosed(page, role === "editor" ? "Enter" : "Escape");
      await page.close();
    }
    // All pages closed before the host restarts; cookie contexts and DB survive.
    await h.restart();
    for (const role of roles) {
      const page = await trackPage(contexts.get(role)!);
      expect(await readMountedHistory(page, h, role, evidence, () => page.goto(historyUrl(h)))).toEqual(receipts.get(role));
      if (role === "owner") {
        // Optional final-phase synthetic interaction evidence, not a seed or a
        // fidelity comparison. Only capture after actual mounted assertions.
        const directory = process.env.VERA_DESIGN_EVIDENCE_DIR;
        if (directory) await mkdir(directory, { recursive: true });
        const close = historyRoot(page).locator("[data-r32hist-close]");
        await close.focus();
        for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
          await page.setViewportSize(size);
          const root = historyRoot(page);
          await expect.poll(() => root.getAttribute("data-df-variant")).toBe(size.width + "x" + size.height);
          const bounds = await root.boundingBox();
          expect(bounds).not.toBeNull();
          expect(bounds!.x).toBeGreaterThanOrEqual(0);
          expect(bounds!.y).toBeGreaterThanOrEqual(0);
          expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(size.width + 1);
          expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(size.height + 1);
          expect(await root.locator("[data-z62-revision]").count()).toBe(22);
          expect(await close.evaluate(node => node === document.activeElement)).toBe(true);
          if (directory) await page.screenshot({ path: join(directory, "history-account-" + size.width + "x" + size.height + ".png") });
        }
        await page.keyboard.press("Escape");
        await historyRoot(page).waitFor({ state: "detached" });
        expect(new URL(page.url()).searchParams.has("float")).toBe(false);
      }
      if (role === "viewer") {
        await assertDeniedProject(page, h, foreignId);
        const path = h.origin + projectPath(h) + "/checkpoints?limit=20";
        // Only a negative injection: fetch the genuine own-project reply,
        // then replace its body with a real separately authorized receipt.
        let injected = 0;
        await page.route(path, async route => {
          // Chromium adds sec-fetch-* after interception, so route.fetch()
          // lacks them and the host's same-origin gate answers 403. This is
          // the page's own same-origin read: restore the header it would carry.
          const real = await route.fetch({
            headers: { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin" },
          });
          expect(real.status()).toBe(200);
          expect((await real.json() as CheckpointPage).projectId).toBe(h.projectId);
          injected++;
          await route.fulfill({ response: real, json: foreignPage });
        }, { times: 1 });
        try {
          await page.goto(historyUrl(h));
          const root = historyRoot(page);
          await root.waitFor({ state: "visible" });
          await expect.poll(() => injected).toBe(1);
          await expect.poll(() => root.getAttribute("data-z62-history")).toBe("unavailable");
          expect(await root.innerText()).toContain("History unavailable in this session.");
          expect(await root.locator("[data-z62-revision], [data-r32cp]").count()).toBe(0);
          expect(await root.innerText()).not.toContain("Foreign checkpoint sentinel");
        } finally { await page.unroute(path); }
        await readMountedHistory(page, h, role, evidence, () => page.reload());
        await h.auth.changeMembership(h.projectId, h.actors.owner!, h.actors.viewer!.principalId, null);
        expect(await send(h, "viewer", "/history?limit=20", 403)).toEqual({ error: "action_not_allowed" });
        await assertDeniedProject(page, h, h.projectId);
      }
      await page.close();
    }
    expect(mutations).toEqual([]);
    expect(await send(h, "owner", "/document")).toEqual(evidence.head);
    expect(await send(h, "owner", "/checkpoints/" + evidence.checkpoint.checkpointId)).toEqual(evidence.checkpoint);
    expect(await h.documents.getDocument(foreignId, h.actors.outsider!)).toMatchObject({ revision: 0, document: foreignDocument });
  } finally {
    try { await browser?.close(); } finally { await h.stop(); }
  }
}, 120_000);

/** Keep synthetic screenshots of the open panel at both sizes, only when a folder is named. */
async function capture(page: Page, name: string) {
  const directory = process.env.VERA_DESIGN_EVIDENCE_DIR;
  if (directory) await mkdir(directory, { recursive: true });
  for (const size of [{ width: 1024, height: 768 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(size);
    const root = historyRoot(page);
    await expect.poll(() => root.getAttribute("data-df-variant")).toBe(size.width + "x" + size.height);
    expect(await root.evaluate(node => node.scrollWidth <= node.clientWidth), name + " fits sideways").toBe(true);
    if (directory) await page.screenshot({ path: join(directory, name + "-" + size.width + "x" + size.height + ".png") });
  }
}

it("#896 walkthrough: an Editor names a checkpoint, the Producer approves it, and both restore it on the rebuilt screen", async () => {
  const started = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, namedActors);
  await studio(["The harbour opens at dawn", "Boats leave before the fog"], async ({ h, rows, open }) => {
    const [editor, producer, viewer] = await Promise.all([open("editor"), open("owner"), open("viewer")]);
    const writes: string[] = [];
    for (const [who, page] of [["editor", editor], ["producer", producer], ["viewer", viewer]] as const)
      page.on("request", request => {
        const operation = /\/checkpoints(?:\/[^/]+\/(approve|restore))?$/u.exec(new URL(request.url()).pathname);
        if (request.method() === "POST" && operation) writes.push(who + " " + (operation[1] ?? "name"));
      });
    const head = () => send<DocumentView>(h, "owner", "/document");
    const openHistory = async (page: Page) => {
      await page.locator("button[data-r32hist-btn]").click();
      await historyRoot(page).waitFor();
    };
    /** The panel shows this saved revision and nothing is loading. */
    const settled = (page: Page, revision: number) => page.locator(
      `[data-z62-history="available"] [data-z62-revision="${revision}"]:first-child`).waitFor();
    const comments = new ProjectCommentService(h.pool, h.auth);
    const threadId = randomUUID();
    await comments.applyOperation(h.projectId, h.actors.viewer!, {
      expectedCommentRevision: (await comments.getComments(h.projectId, h.actors.viewer!)).commentRevision,
      clientMutationId: randomUUID(), operation: { kind: "create", threadId, messageId: randomUUID(),
        body: "Is dawn right in winter?", mentionActorIds: [], anchor: { kind: "block", blockId: rows[0]! } },
    });

    // The Editor writes, then names exactly the saved revision they see.
    const cutTexts = ["The harbour opens at dawn every day", "Boats leave before the fog"];
    await caret(editor, rows[0]!, 25);
    await editor.keyboard.type(" every day");
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(cutTexts);
    const source = await head();
    await openHistory(editor);
    await settled(editor, source.revision);
    const name = editor.getByRole("textbox", { name: "Name a checkpoint of revision " + source.revision });
    await expect.poll(() => name.isEnabled()).toBe(true);
    await name.fill("Cut for Dana");
    const naming = editor.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/checkpoints"));
    await name.press("Enter");
    const named = await naming;
    expect(named.status()).toBe(201);
    const created = await named.json() as CheckpointCreateReceipt;
    expect(created).toMatchObject({ name: "Cut for Dana", sourceRevision: source.revision, sourceDigest: source.digest,
      createdBy: h.actors.editor!.principalId, approval: null, duplicateDelivery: false });
    const path = "/checkpoints/" + created.checkpointId;
    const card = (page: Page) => historyRoot(page).locator(`[data-r32cp="${created.checkpointId}"]`);
    const buttons = (page: Page) => card(page).getByRole("button").allInnerTexts();
    await historyRoot(editor).getByText("Named checkpoint “Cut for Dana” (revision " + source.revision + ").").waitFor();
    expect(await card(editor).innerText()).toContain("Not approved");
    expect(await buttons(editor)).toEqual(["Compare with now", "Restore…"]);
    await capture(editor, "1-editor-named");

    // The Viewer reads and compares, and has no other checkpoint control.
    await openHistory(viewer);
    await settled(viewer, source.revision);
    expect(await buttons(viewer)).toEqual(["Compare with now"]);
    expect(await historyRoot(viewer).locator("input, [data-r32cp-form]").count()).toBe(0);
    await capture(viewer, "2-viewer-read-only");

    // Only the Producer has Approve. It works from the keyboard.
    await openHistory(producer);
    await settled(producer, source.revision);
    expect(await buttons(producer)).toEqual(["Compare with now", "Approve", "Restore…"]);
    await capture(producer, "3-producer-before-approval");
    const approve = card(producer).getByRole("button", { name: "Approve", exact: true });
    await approve.focus();
    const approving = producer.waitForResponse(response => response.url().endsWith(path + "/approve"));
    await producer.keyboard.press("Enter");
    expect((await approving).status()).toBe(201);
    await historyRoot(producer).getByText("Approved “Cut for Dana”.").waitFor();
    expect(await card(producer).innerText()).toContain("Approved by " + actorLabels.owner);
    expect(await buttons(producer)).toEqual(["Compare with now", "Restore…"]);
    await capture(producer, "4-producer-approved");
    const checkpoint = await send<CheckpointView>(h, "viewer", path);
    expect(checkpoint.approval?.approvedBy).toBe(h.actors.owner!.principalId);
    expect(checkpoint.document).toEqual(source.document);

    // Three open panels leave each other alone: nobody is acting, so nothing is drawn again.
    const drawn = await Promise.all([editor, producer, viewer].map(page => page.evaluate(async () => {
      let count = 0;
      const frame = document.querySelector("#next-frame")!;
      const watch = new MutationObserver(changes => { count += changes.length; });
      watch.observe(frame, { childList: true });
      await new Promise(resolve => setTimeout(resolve, 1500));
      watch.disconnect();
      return count;
    })));
    expect(Math.max(...drawn)).toBeLessThan(10);

    // A Restore that waits for its answer is withdrawn when someone else's words arrive.
    await card(producer).locator("[data-r32cp-restore]").click();
    await producer.locator("[data-z62-restore-confirm]").waitFor();
    await caret(editor, rows[1]!, 26);
    await editor.keyboard.type(" and return at noon");
    const laterTexts = [cutTexts[0]!, "Boats leave before the fog and return at noon"];
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(laterTexts);
    const later = await head();
    await settled(producer, later.revision);
    expect(await producer.locator("[data-z62-restore-confirm]").count()).toBe(0);
    expect(await send(h, "viewer", path)).toEqual(checkpoint);

    // While the Editor's own words are not saved, their Restore is closed and the words stay.
    await editor.route("**/collaboration-ticket", route => route.abort());
    await editor.evaluate(() => { window.dispatchEvent(new Event("test-cut-sockets")); });
    await caret(editor, rows[1]!, 45);
    await editor.keyboard.type(" unsent");
    await expect.poll(() => card(editor).locator("[data-r32cp-restore]:not([disabled])").count()).toBe(0);
    await expect.poll(() => editor.locator("#next-status").innerText()).toContain("Your unsaved changes are still here.");
    expect(await prose(editor, rows[1]!).innerText()).toBe(laterTexts[1] + " unsent");
    expect(await savedTexts(h)).toEqual(laterTexts);
    await editor.unroute("**/collaboration-ticket");
    const sentTexts = [cutTexts[0]!, laterTexts[1] + " unsent"];
    await expect.poll(() => savedTexts(h), { timeout: 45_000 }).toEqual(sentTexts);
    const before = await head();

    // Requests the screen does not offer are refused, and change nothing.
    const fresh = () => ({ clientMutationId: randomUUID() });
    const refused = { error: "action_not_allowed" };
    expect(await send(h, "viewer", "/checkpoints", 403, { ...fresh(), checkpointId: randomUUID(), name: "Forced", sourceRevision: 0 })).toEqual(refused);
    expect(await send(h, "viewer", path + "/approve", 403, fresh())).toEqual(refused);
    expect(await send(h, "editor", path + "/approve", 403, fresh())).toEqual(refused);
    for (const [who, expectedRevision] of [["viewer", before.revision], ["editor", source.revision]] as const) {
      const forced = await h.request(projectPath(h) + path + "/restore", who, { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ ...fresh(), expectedRevision,
          liveHead: { digest: source.digest, liveSequence: 0 } }) });
      expect([403, 409], who + " forced restore").toContain(forced.status);
    }
    expect(await head()).toEqual(before);
    expect(writes).toEqual(["editor name", "producer approve"]);

    // The Editor, then the Producer, restores. Each adds one newer revision for everyone.
    let from = before;
    for (const [who, page, actor] of [["editor", editor, "editor"], ["producer", producer, "owner"]] as const) {
      await settled(page, from.revision);
      const restore = card(page).locator("[data-r32cp-restore]");
      await expect.poll(() => restore.isEnabled(), { timeout: 15_000 }).toBe(true);
      await restore.click();
      const confirm = page.locator("[data-z62-restore-confirm]");
      expect(await confirm.evaluate(node => node === document.activeElement)).toBe(true);
      if (who === "editor") await capture(page, "5-editor-restore-question");
      await confirm.click();
      await expect.poll(async () => (await head()).revision, { timeout: 15_000 }).toBe(from.revision + 1);
      const restored = await head();
      expect(restored.digest).toBe(source.digest);
      expect(restored.document).toEqual(source.document);
      await settled(page, restored.revision);
      const newest = historyRoot(page).locator(`[data-z62-revision="${restored.revision}"]`);
      expect(await newest.innerText()).toContain("Restored from revision " + source.revision);
      expect(await newest.innerText()).toContain(actorLabels[actor]);
      for (const other of [editor, producer, viewer]) await shows(other, cutTexts);
      const history = await send<DocumentHistoryPage>(h, "viewer", "/history?limit=100");
      expect(history.revisions.map(row => row.revision)).toEqual(Array.from({ length: restored.revision + 1 }, (_, i) => restored.revision - i));
      expect(history.revisions.find(row => row.revision === from.revision)?.digest).toBe(from.digest);
      expect(await send(h, "viewer", path)).toEqual(checkpoint);
      const { threads } = await comments.getComments(h.projectId, h.actors.viewer!);
      expect(threads.map(thread => [thread.id, thread.messages.map(message => message.body)]))
        .toEqual([[threadId, ["Is dawn right in winter?"]]]);
      if (who === "editor") {
        await capture(page, "6-editor-restored");
        // The script goes on from the restored revision.
        await caret(producer, rows[1]!, 26);
        await producer.keyboard.type(" today");
        await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual([cutTexts[0], cutTexts[1] + " today"]);
        from = await head();
        await shows(viewer, [cutTexts[0]!, cutTexts[1]! + " today"]);
      }
    }
    expect(writes).toEqual(["editor name", "producer approve", "editor restore", "producer restore"]);

    // The comment is still beside the script, and everything is there after a restart.
    await viewer.goto(h.origin + "/next/?project=" + h.projectId + "&panel=comments");
    await viewer.locator(`[data-cmt-item="${threadId}"]`).click();
    expect(await viewer.locator("[data-cmt-msgs]").innerText()).toContain("Is dawn right in winter?");
    const last = await head();
    // The host stops only once nobody is connected.
    await Promise.all([editor, producer, viewer].map(page => page.close()));
    await h.restart();
    const again = await open("owner", "&float=history");
    await settled(again, last.revision);
    expect(await card(again).innerText()).toContain("Approved by " + actorLabels.owner);
    expect(await texts(again)).toEqual(cutTexts);
  }, started);
}, 240_000);

it("#896 someone else's save leaves the checkpoint name, Approve and Restore under the person's hands", async () => {
  const started = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, namedActors);
  await studio(["The harbour opens at dawn", "Boats leave before the fog"], async ({ h, rows, open }) => {
    const first = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const checkpointId = randomUUID();
    await h.documents.createCheckpoint(h.projectId, h.actors.editor!, {
      checkpointId, clientMutationId: randomUUID(), sourceRevision: first.revision, name: "Early cut" });
    const [editor, producer] = await Promise.all([open("editor", "", interceptable), open("owner")]);
    for (const page of [editor, producer]) {
      await page.locator("button[data-r32hist-btn]").click();
      await page.locator('[data-z62-history="available"]').waitFor();
    }
    const settled = (page: Page, revision: number) => page.locator(
      `[data-z62-history="available"] [data-z62-revision="${revision}"]:first-child`).waitFor();
    /** What the keyboard would act on now. */
    const hands = (page: Page) => page.evaluate(() => {
      const at = document.activeElement!, input = at instanceof HTMLInputElement ? at : null;
      return { on: ["data-r32cp-approve", "data-r32cp-restore", "data-r32hist-close", "data-z62-history"].find(name => at.hasAttribute(name)) ?? at.id,
        value: input?.value ?? null, caret: input && [input.selectionStart, input.selectionEnd] };
    });
    /** The colleague's words are saved while this page's History read is held open for as long as `during` runs. */
    let line = "Boats leave before the fog";
    const whileRefreshing = async (page: Page, colleague: Page, words: string, during: () => Promise<void>) => {
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      let reads = 0;
      const hold = async (route: Route) => { reads++; await gate; await route.continue().catch(() => undefined); };
      await page.route("**/history?*", hold);
      try {
        await caret(colleague, rows[1]!, line.length);
        await colleague.keyboard.type(words);
        line += words;
        await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["The harbour opens at dawn", line]);
        await expect.poll(() => reads, { timeout: 10_000 }).toBeGreaterThan(0);
        await page.locator('[data-z62-history="stale"]').waitFor();
        await during();
      } finally { release(); }
      const { revision } = await h.documents.getDocument(h.projectId, h.actors.owner!);
      await settled(page, revision);
      await page.unroute("**/history?*", hold);
    };

    // The Editor is in the middle of a name, with the caret between two words.
    const name = editor.locator("#r32-cp-name");
    await expect.poll(() => name.isEnabled()).toBe(true);
    await name.click();
    await editor.keyboard.type("Cut Dana");
    for (let i = 0; i < 4; i++) await editor.keyboard.press("ArrowLeft");
    await whileRefreshing(editor, producer, " and return", async () => {
      expect(await hands(editor)).toEqual({ on: "r32-cp-name", value: "Cut Dana", caret: [4, 4] });
      await editor.keyboard.type("for ");
      expect(await hands(editor)).toEqual({ on: "r32-cp-name", value: "Cut for Dana", caret: [8, 8] });
      // Nothing is sent, closed or lost by an early Enter.
      await editor.keyboard.press("Enter");
      expect(await hands(editor)).toEqual({ on: "r32-cp-name", value: "Cut for Dana", caret: [8, 8] });
    });
    // The same typing goes on across the moment when the colleague's save arrives and is read.
    await caret(producer, rows[1]!, line.length);
    await editor.keyboard.press("End");
    const last = " and everyone else";
    await Promise.all([editor.keyboard.type(last, { delay: 120 }), producer.keyboard.type(" at noon", { delay: 40 })]);
    line += " at noon";
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["The harbour opens at dawn", line]);
    let head = await h.documents.getDocument(h.projectId, h.actors.owner!);
    await settled(editor, head.revision);
    const full = "Cut for Dana" + last;
    expect(await hands(editor)).toEqual({ on: "r32-cp-name", value: full, caret: [full.length, full.length] });

    // The name is stored, and a colleague's save lands before the answer does.
    const source = head.revision;
    const naming = await enterAndHold(editor, "checkpoints", "the named checkpoint");
    const response = await naming.fetch({ headers: { ...await naming.request().allHeaders(), "sec-fetch-site": "same-origin" } });
    expect(response.status()).toBe(201);
    await caret(producer, rows[1]!, line.length);
    await producer.keyboard.type(" sharp");
    line += " sharp";
    await expect.poll(() => savedTexts(h), { timeout: 10_000 }).toEqual(["The harbour opens at dawn", line]);
    head = await h.documents.getDocument(h.projectId, h.actors.owner!);
    await settled(editor, head.revision);
    await naming.fulfill({ response });
    await historyRoot(editor).getByText(`Named checkpoint “${full}” (revision ${source}).`).waitFor();
    expect(await historyRoot(editor).innerText()).not.toContain("uncertain");
    expect((await send<CheckpointPage>(h, "editor", "/checkpoints")).checkpoints.map(row => row.name)).toEqual([full, "Early cut"]);

    // Approve and Restore cannot act on a list that is being read again. Until
    // then Enter and Space do nothing; then focus is back where it was.
    for (const attribute of ["data-r32cp-approve", "data-r32cp-restore"]) {
      const control = historyRoot(producer).locator(`[${attribute}="${checkpointId}"]`);
      await expect.poll(() => control.isEnabled(), { timeout: 10_000 }).toBe(true);
      await control.focus();
      await whileRefreshing(producer, editor, " " + attribute.slice(10), async () => {
        expect((await hands(producer)).on).toBe("data-z62-history");
        await producer.keyboard.press("Enter");
        await producer.keyboard.press("Space");
      });
      await expect.poll(async () => (await hands(producer)).on).toBe(attribute);
      expect(await control.evaluate(node => node === document.activeElement)).toBe(true);
      expect(await producer.locator("[data-z62-restore-confirm]").count()).toBe(0);
    }
    // A withdrawn Restore question goes back to its own button.
    await producer.keyboard.press("Enter");
    await producer.locator("[data-z62-restore-confirm]").waitFor();
    await whileRefreshing(producer, editor, " today", async () => {
      expect(await producer.locator("[data-z62-restore-confirm]").count()).toBe(0);
      expect((await hands(producer)).on).toBe("data-z62-history");
    });
    await expect.poll(async () => (await hands(producer)).on).toBe("data-r32cp-restore");
    const early = await send<CheckpointView>(h, "viewer", "/checkpoints/" + checkpointId);
    expect(early.approval).toBeNull();
    // It still works from the keyboard afterwards.
    await historyRoot(producer).locator(`[data-r32cp-approve="${checkpointId}"]`).focus();
    await producer.keyboard.press("Enter");
    await historyRoot(producer).getByText("Approved “Early cut”.").waitFor();
  }, started);
}, 120_000);
