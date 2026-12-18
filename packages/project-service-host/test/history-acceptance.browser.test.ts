import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type {
  CheckpointApprovalReceipt, CheckpointCreateReceipt, CheckpointPage, CheckpointView,
  DocumentHistoryPage, DocumentRevisionView, DocumentView,
} from "@vera/project-documents";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";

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

// Phase 1 exercises authenticated host routes only. The rebuilt account
// writer/Approve control and Researcher role do not exist on the pinned main.
// Do not mistake these successful HTTP mutations for a mounted walkthrough.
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

const namedActors = { owner: "Synthetic Producer", editor: "Synthetic Editor", viewer: "Synthetic Viewer" };
const historyUrl = (h: Fixture, id: string = h.projectId) => h.origin + "/next/?project=" + id + "&float=history";
const historyRoot = (page: Page) => page.locator("[data-z62-history]");
const time = (iso: string) => new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC",
}).format(new Date(iso));

async function readMountedHistory(page: Page, h: Fixture, evidence: Awaited<ReturnType<typeof seedHistory>>,
  navigate: () => Promise<unknown>) {
  const root = historyRoot(page);
  const base = h.origin + projectPath(h);
  const paths = ["/history?limit=20", "/history?limit=20&beforeRevision=2", "/checkpoints?limit=20"];
  const observed: string[] = [];
  const track = (request: import("playwright").Request) => {
    if (request.url().startsWith(base + "/history?") || request.url().startsWith(base + "/checkpoints?"))
      observed.push(request.method() + " " + request.url().slice(base.length));
  };
  page.on("request", track);
  try {
    const responses = paths.map(path => page.waitForResponse(response =>
      response.url() === base + path && response.request().method() === "GET"));
    const [first, last, cuts] = await Promise.all([...responses.map(async response => {
      const received = await response;
      expect(received.status()).toBe(200);
      expect(received.headers()["cache-control"]).toBe("no-store");
      return await received.json() as unknown;
    }), navigate()]);
    await root.waitFor({ state: "visible" });
    await expect.poll(() => root.getAttribute("data-z62-history")).toBe("available");
    expect(await page.locator("#next-frame").getAttribute("data-project-id")).toBe(h.projectId);
    expect(await page.locator("#next-frame").getAttribute("data-revision")).toBe(String(evidence.head.revision));
    expect(observed).toEqual(paths.map(path => "GET " + path));
    const descending = [...evidence.details].reverse();
    const actorNames = new Map(roles.map(role => [h.actors[role]!.principalId, namedActors[role]]));
    const expectedRows = descending.map(({ attribution }) => ({
      ...attribution,
      changeSummary: attribution.revision === 0 ? "Created script" : "Updated script title",
      actorDisplayName: actorNames.get(attribution.actorId),
    }));
    expect(first).toEqual({ projectId: h.projectId, revisions: expectedRows.slice(0, 20), nextBeforeRevision: 2 });
    expect(last).toEqual({ projectId: h.projectId, revisions: expectedRows.slice(20), nextBeforeRevision: null });
    const { document, projectId, ...summary } = evidence.checkpoint;
    expect(document).toEqual(evidence.details[summary.sourceRevision]!.document);
    expect(cuts).toEqual({ projectId, checkpoints: [{
      ...summary, createdByDisplayName: namedActors.editor, approvedByDisplayName: namedActors.owner,
    }], nextBeforeCheckpointId: null });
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
    expect(await card.innerText()).toContain(summary.name);
    expect(await card.innerText()).toContain("Revision " + summary.sourceRevision + " · " + namedActors.editor + " · " + time(summary.createdAt));
    expect(await card.innerText()).toContain("Approved by " + namedActors.owner);
    // Z62 has no account writer and no Approve action for any role.
    for (const control of [root.locator("#r32-cp-name"), root.locator("[data-r32cp-save]"), card.locator("[data-r32cp-restore]")]) {
      expect(await control.isDisabled()).toBe(true);
      expect(await control.getAttribute("tabindex")).toBe("-1");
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
  expect(await page.locator("#next-status").innerText()).toBe("Could not load the project. Open it in an authorized browser.");
  expect(await page.locator("#next-frame").getAttribute("data-project-id")).toBeNull();
  expect(await historyRoot(page).count()).toBe(0);
  expect(await page.locator("[data-z62-revision], [data-r32cp]").count()).toBe(0);
}

it("#896 Chromium rebuilt account History: three roles, paginated read, reload/restart and denied access", async () => {
  // Exercise the real host's optional verified-name port, not a mocked browser
  // reply or seed mode. Names are synthetic; absent a provider the UI honestly
  // shows Unknown author. Raw actor IDs remain pinned by the HTTP oracles.
  const names = new Map<string, string>();
  let namedProject: string | undefined;
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
    (projectId, ids) => new Map(projectId === namedProject ? ids.flatMap(id => {
      const name = names.get(id);
      return name ? [[id, name] as const] : [];
    }) : []));
  let browser: Browser | undefined;
  try {
    namedProject = h.projectId;
    for (const role of roles) names.set(h.actors[role]!.principalId, namedActors[role]);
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
      const first = await readMountedHistory(page, h, evidence, async () => {
        // #1713 wired the rebuilt toolbar for all three native roles. Open
        // from the real account shell, without a float parameter or seed mode.
        await page.goto(h.origin + "/next/?project=" + h.projectId);
        const opener = page.locator("button[data-r32hist-btn]");
        await opener.waitFor({ state: "visible" });
        expect(await opener.isEnabled()).toBe(true);
        expect(await opener.getAttribute("data-z11-unwired")).toBeNull();
        expect(await historyRoot(page).count()).toBe(0);
        await opener.focus();
        expect(await opener.evaluate(node => node === document.activeElement)).toBe(true);
        await opener.press("Enter");
        await page.waitForURL(historyUrl(h));
      });
      receipts.set(role, first);
      expect(await readMountedHistory(page, h, evidence, () => page.reload())).toEqual(first);
      await assertClosed(page, role === "editor" ? "Enter" : "Escape");
      await page.close();
    }
    // All pages closed before the host restarts; cookie contexts and DB survive.
    await h.restart();
    for (const role of roles) {
      const page = await trackPage(contexts.get(role)!);
      expect(await readMountedHistory(page, h, evidence, () => page.goto(historyUrl(h)))).toEqual(receipts.get(role));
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
          const real = await route.fetch();
          expect(real.status()).toBe(200);
          expect((await real.json() as CheckpointPage).projectId).toBe(h.projectId);
          injected++;
          await route.fulfill({ response: real, json: foreignPage });
        }, { times: 1 });
        try {
          await page.goto(historyUrl(h));
          const root = historyRoot(page);
          await root.waitFor({ state: "visible" });
          await expect.poll(() => root.getAttribute("data-z62-history")).toBe("unavailable");
          expect(injected).toBe(1);
          expect(await root.innerText()).toContain("History unavailable in this session.");
          expect(await root.locator("[data-z62-revision], [data-r32cp]").count()).toBe(0);
          expect(await root.innerText()).not.toContain("Foreign checkpoint sentinel");
        } finally { await page.unroute(path); }
        await readMountedHistory(page, h, evidence, () => page.reload());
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
