import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Page, Route } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasPostgres } from "./disposable-postgres.js";
import { catalogRoles, sharedNextHost, type CatalogPerson, type SharedNextHost } from "./shared-next-host.js";

// Research #286: Archive and Delete in Project settings, and a page whose project closes under it.
// Research and the front door are not here: its addresses answer as Research does, from the same
// database. Set VERA_286_SHOTS to a folder to keep a picture of each state at both sizes.
const shots = process.env.VERA_286_SHOTS;
const sizes = [{ width: 1280, height: 800 }, { width: 1024, height: 768 }];

describe.skipIf(!hasPostgres)("closing a catalog project from Authoring", () => {
  let h: SharedNextHost, generation = 5000;
  beforeAll(async () => { h = await sharedNextHost(); }, 120_000);
  afterAll(async () => { await h?.stop(); }, 60_000);

  const create = async (name: string, members: readonly CatalogPerson[] = catalogRoles) => {
    const id = randomUUID();
    await h.admin.query("INSERT INTO public.projects VALUES($1,$2)", [id, name]);
    for (const who of members) await h.admin.query("INSERT INTO public.project_members VALUES($1,$2,$3,$4)", [id, h.ids[who], who, generation++]);
    return id;
  };
  const project = async (id: string) => (await h.admin.query<{ name: string; version: number; state: string }>(
    "SELECT name,version,state FROM public.projects WHERE id=$1", [id])).rows[0]!;
  /** As the catalog does it: the state, and a touched or removed row for every member. */
  const close = async (id: string, state: string) => {
    await h.admin.query("BEGIN");
    await h.admin.query("UPDATE public.projects SET state=$2,version=version+1 WHERE id=$1", [id, state]);
    await h.admin.query(state === "closed" ? "DELETE FROM public.project_members WHERE project_id=$1" :
      "UPDATE public.project_members SET role=role WHERE project_id=$1", [id]);
    await h.admin.query("COMMIT");
  };
  type Sent = { command: string; expectedVersion: number; idempotencyKey: string };
  async function open(who: CatalogPerson, id: SharedNextHost["projectId"], size = sizes[0]!) {
    const sent: Sent[] = [];
    const over: { reply?: ((route: Route) => Promise<unknown>) | undefined } = {};
    const page = await h.open(who, "", id, async page => {
      await page.setViewportSize(size);
      await page.route(url => url.pathname === "/", route => route.fulfill({ contentType: "text/html", body: "<title>Projects</title>" }));
      await page.route("**/api/session", route => route.fulfill({ json: { user: { id: h.ids[who] }, csrfToken: "research" } }));
      await page.route("**/api/projects/*/my-membership", async route => {
        const now = await project(id), { rows } = await h.admin.query<{ role: string }>(
          "SELECT role FROM public.project_members WHERE project_id=$1 AND user_id=$2", [id, h.ids[who]]);
        await route.fulfill(rows[0] ? { json: { membership: { projectId: id, userId: h.ids[who], role: rows[0].role }, project: { id, ...now } } } :
          { status: 403, json: { error: { code: "project_access_denied" } } });
      });
      await page.route("**/api/projects/*/state/*", async route => {
        const command = new URL(route.request().url()).pathname.split("/").at(-1)!;
        const body = { command, ...route.request().postDataJSON() as Omit<Sent, "command"> };
        sent.push(body);
        expect(route.request().headers()["x-vera-csrf"]).toBe("research");
        if (over.reply) { await over.reply(route); return; }
        if (body.expectedVersion !== (await project(id)).version) { await route.fulfill({ status: 409, json: { error: { code: "conflict" } } }); return; }
        const state = command === "archive" ? "archived" : "closed";
        await close(id, state);
        await route.fulfill({ json: { id, state } });
      });
    });
    return { page, sent, over };
  }
  const general = async (page: Page) => {
    await page.locator("[data-gear]").click();
    await page.locator('[data-set-nav="general"]').click();
    await page.locator('[data-closure-open="archive"], [data-closure-note="archive"]').waitFor();
    await page.locator('[data-closure-open="delete"], [data-closure-note="delete"]').waitFor();
  };
  const note = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("vera:project-left") ?? "null") as unknown);
  const arrived = (page: Page) => page.waitForURL(url => url.pathname === "/", { timeout: 20_000 });
  const focused = (page: Page) => page.evaluate(() => Object.keys((document.activeElement as HTMLElement).dataset).join());
  const keep = async (page: Page, name: string) => {
    const size = page.viewportSize()!;
    if (shots) await page.screenshot({ path: join(shots, `t-286-${name}-${size.width}x${size.height}.png`) });
  };

  it("shows each role only what it may do", async () => {
    const id = await create("Roles");
    for (const who of catalogRoles) {
      const { page } = await open(who, id);
      await general(page);
      expect(await page.locator('[data-closure-open="archive"]').count(), who).toBe(["owner", "administrator"].includes(who) ? 1 : 0);
      expect(await page.locator('[data-closure-open="delete"]').count(), who).toBe(who === "owner" ? 1 : 0);
      if (who !== "owner") expect(await page.locator('[data-closure-note="delete"]').innerText()).toBe("Only the owner can delete a project.");
      if (who === "administrator" || who === "viewer") await keep(page, "settings-" + who);
      await page.context().close();
    }
    expect(h.errors).toEqual([]);
  }, 60_000);

  it.each(sizes)("archives after one question, by keyboard, at $width", async size => {
    const name = "Harbor Floods " + size.width, id = await create(name);
    const { page, sent } = await open("administrator", id, size);
    await general(page);
    const opener = page.locator('[data-closure-open="archive"]'), question = page.locator("[data-closure]");
    for (const leave of ["Escape", "Cancel"]) {
      await opener.focus(); await page.keyboard.press("Enter");
      await question.waitFor();
      expect(await question.locator("h2").innerText()).toBe("Archive this project?");
      expect(await question.locator("p").innerText()).toBe("It leaves everyone’s project list. You can restore it at any time.");
      expect(await focused(page)).toBe("closureCancel");
      await page.locator("[data-closure-confirm]:enabled").waitFor();
      await page.keyboard.press("Tab"); expect(await focused(page)).toBe("closureConfirm");
      await page.keyboard.press("Tab"); expect(await focused(page)).toBe("closureCancel");
      await page.keyboard.press("Shift+Tab"); expect(await focused(page)).toBe("closureConfirm");
      const box = (await question.boundingBox())!;
      expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height).toBe(true);
      if (leave === "Escape") { await keep(page, "archive-dialog"); await page.keyboard.press("Escape"); }
      else { await page.keyboard.press("Tab"); await page.keyboard.press("Enter"); }
      await question.waitFor({ state: "detached" });
      expect(await focused(page)).toBe("closureOpen");
      expect(await page.locator("#highlight-appearance-dialog").count()).toBe(1);
    }
    expect(sent).toEqual([]);
    expect((await project(id)).state).toBe("active");
    await page.keyboard.press("Enter");
    await page.locator("[data-closure-confirm]:enabled").waitFor();
    await page.keyboard.press("Tab"); await page.keyboard.press("Enter");
    await arrived(page);
    expect(await note(page)).toEqual({ userId: h.ids.administrator, kind: "archived", name });
    expect(sent.map(s => s.command)).toEqual(["archive"]);
    expect((await project(id)).state).toBe("archived");
    await page.context().close();
    expect(h.errors).toEqual([]);
  }, 60_000);

  it.each(sizes)("deletes only once the exact name is typed, at $width", async size => {
    const name = `Night  Ferry "Pilot" ${size.width}`, id = await create(name);
    const { page, sent } = await open("owner", id, size);
    await general(page);
    const opener = page.locator('[data-closure-open="delete"]'), field = page.locator("[data-closure-name]");
    const confirm = page.locator("[data-closure-confirm]");
    await opener.focus(); await page.keyboard.press("Enter");
    await expect.poll(() => page.locator("[data-closure] strong").textContent()).toBe(name);
    expect(await focused(page)).toBe("closureName");
    expect(await page.locator("[data-closure] p").innerText()).toBe("Everyone loses access, including you. This can’t be undone.");
    for (const almost of ["", name.toLowerCase(), name + " ", " " + name, name.replace("  ", " "), name.slice(0, -1)]) {
      await field.fill(almost);
      expect(await confirm.isDisabled(), JSON.stringify(almost)).toBe(true);
    }
    await keep(page, "delete-dialog-off");
    await field.fill(name);
    expect(await confirm.isEnabled()).toBe(true);
    await keep(page, "delete-dialog-on");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await page.locator("[data-closure]").waitFor({ state: "detached" });
    expect(await focused(page)).toBe("closureOpen");
    expect(sent).toEqual([]);
    await page.keyboard.press("Enter");
    await expect.poll(() => page.locator("[data-closure] strong").textContent()).toBe(name);
    expect(await field.inputValue()).toBe("");
    await page.keyboard.type(name);
    await page.keyboard.press("Tab"); await page.keyboard.press("Tab"); await page.keyboard.press("Enter");
    await arrived(page);
    expect(await note(page)).toEqual({ userId: h.ids.owner, kind: "deleted", name });
    expect(sent.map(s => s.command)).toEqual(["delete"]);
    await page.context().close();
    expect(h.errors).toEqual([]);
  }, 60_000);

  it("never shows success for a failed, lost or repeated request", async () => {
    const id = await create("Unclear answers");
    const { page, sent, over } = await open("owner", id);
    await general(page);
    const problem = page.locator("[data-closure] [role=alert]"), confirm = page.locator("[data-closure-confirm]");
    const stays = async (text: string) => {
      await expect.poll(() => problem.innerText().catch(() => "")).toBe(text);
      expect(new URL(page.url()).pathname).not.toBe("/");
      expect(await note(page)).toBeNull();
    };
    over.reply = route => route.fulfill({ status: 500, json: {} });
    await page.locator('[data-closure-open="archive"]').click();
    await page.locator("[data-closure-confirm]:enabled").click();
    await stays("VERA didn’t confirm this. The project may or may not be archived. Try again to find out.");
    expect(await focused(page)).toBe("closureCancel");
    await keep(page, "archive-unconfirmed");
    // "Busy" may be that same request still running, so it proves nothing now.
    const busy = (route: Route) => route.fulfill({ status: 409, json: { error: { code: "project_busy" } } });
    over.reply = busy;
    await confirm.click();
    await expect.poll(() => sent.length).toBe(2);
    await expect.poll(() => confirm.isEnabled()).toBe(true);
    await stays("VERA didn’t confirm this. The project may or may not be archived. Try again to find out.");
    // The server repeats an old "archived", although the project is active again.
    over.reply = route => route.fulfill({ json: { id, state: "archived" } });
    await confirm.click();
    await stays("It wasn’t archived. The project was in use or had just changed. Check it and try again.");
    expect(new Set(sent.map(s => s.idempotencyKey)).size).toBe(1);
    await page.keyboard.press("Escape");
    // Busy at the first try: this one certainly changed nothing.
    over.reply = busy;
    await page.locator('[data-closure-open="archive"]').click();
    await page.locator("[data-closure-confirm]:enabled").click();
    await stays("It wasn’t archived. The project is in use. Try again.");
    await page.keyboard.press("Escape");
    // Renamed after the question opened.
    over.reply = undefined;
    await page.locator('[data-closure-open="delete"]').click();
    await expect.poll(() => page.locator("[data-closure] strong").textContent()).toBe("Unclear answers");
    await page.locator("[data-closure-name]").fill("Unclear answers");
    await h.admin.query("UPDATE public.projects SET name='Renamed meanwhile',version=version+1 WHERE id=$1", [id]);
    await confirm.click();
    await stays("It wasn’t deleted. The project was in use or had just changed. Check it and try again.");
    await expect.poll(() => page.locator("[data-closure] strong").textContent()).toBe("Renamed meanwhile");
    expect(await confirm.isDisabled()).toBe(true);
    // Two presses are one request, and Escape cannot leave it half way.
    sent.length = 0;
    let release = () => {};
    const held = new Promise<void>(done => { release = done; });
    over.reply = async route => { await held; await close(id, "closed"); await route.fulfill({ json: { id, state: "closed" } }); };
    await page.locator("[data-closure-name]").fill("Renamed meanwhile");
    await confirm.evaluate((node: HTMLButtonElement) => { node.click(); node.click(); });
    await page.keyboard.press("Escape");
    expect(await page.locator("[data-closure]").count()).toBe(1);
    release();
    await arrived(page);
    expect(sent).toHaveLength(1);
    await page.context().close();
    expect(h.errors).toEqual([]);
  }, 60_000);

  it("tells nobody that a project wasn’t deleted after it was", async () => {
    const id = await create("Deleted in another tab");
    const { page, over } = await open("owner", id);
    await general(page);
    await page.locator('[data-closure-open="delete"]').click();
    await page.locator("[data-closure-name]").fill("Deleted in another tab");
    await page.locator("[data-closure-confirm]:enabled").waitFor();
    const said = page.locator("[data-closure] [role=alert]");
    await page.evaluate(() => {
      new MutationObserver(() => {
        const text = document.querySelector("[data-closure] [role=alert]")?.textContent;
        if (text) sessionStorage.setItem("said", (sessionStorage.getItem("said") ?? "") + text);
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    let release = () => {};
    const held = new Promise<void>(done => { release = done; });
    over.reply = async route => {
      await close(id, "closed");
      await held;
      await route.fulfill({ status: 403, json: { error: { code: "project_access_denied" } } });
    };
    await page.locator("[data-closure-confirm]").click();
    // The live connection learns that access ended before the command receipt.
    // Revoking settings access must not discard the pending closure question.
    try {
      await expect.poll(() => page.locator(".ps-role").textContent(), { timeout: 20_000 }).toBe("You: Read only");
      expect(await page.locator("[data-closure]").count()).toBe(1);
      expect(await page.locator("[data-closure-confirm]").isDisabled()).toBe(true);
    } finally { release(); }
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem("said"))).toContain("You no longer have access to this project.");
    expect(await page.evaluate(() => sessionStorage.getItem("said"))).not.toContain("wasn’t deleted");
    await arrived(page);
    expect(await said.count()).toBe(0);
    expect(await note(page)).toMatchObject({ kind: "gone" });
    await page.context().close();
    expect(h.errors).toEqual([]);
  }, 60_000);

  it.each(["archived", "closed"])("tells someone writing in it when it is %s, and takes them to the list", async state => {
    const name = "Open while " + state, id = await create(name);
    // One person is looking, the other has the panel open. Both are told.
    const [writer, reader] = [await open("editor", id), await open("viewer", id)];
    await writer.page.locator("[data-gear]").click();
    // The list takes a moment to answer. A page on its way there opens no new live connection either.
    for (const { page } of [writer, reader]) await page.route(url => url.pathname === "/", async route => {
      await new Promise(done => { setTimeout(done, 800); });
      await route.fulfill({ contentType: "text/html", body: "<title>Projects</title>" });
    });
    const writes: string[] = [];
    for (const { page } of [writer, reader]) page.on("request", request => {
      if (!["GET", "HEAD"].includes(request.method())) writes.push(request.method() + " " + request.url());
    });
    await close(id, state);
    for (const [who, { page }] of [["editor", writer], ["viewer", reader]] as const) {
      await arrived(page);
      expect(await note(page), who).toEqual({ userId: h.ids[who], kind: state === "closed" ? "gone" : "archived", name, interrupted: true });
    }
    expect(writes).toEqual([]);
    for (const { page } of [writer, reader]) await page.context().close();
    expect(h.errors).toEqual([]);
  }, 60_000);

  it("sends nothing typed after it closed, and lets unsaved words be copied first", async () => {
    const { page } = await open("editor", h.projectId);
    const words = " Typed after it was archived.";
    const saved = async () => JSON.stringify((await h.admin.query(
      "SELECT document_json FROM stt_authoring.stt_document_heads WHERE project_id=$1", [h.projectId])).rows);
    let asked = 0;
    // The browser's own "Leave site?": this person stays to copy their words.
    page.on("dialog", dialog => { asked++; void dialog.dismiss(); });
    const prose = page.locator("#next-page-scroller [data-prose]").first();
    await prose.click();
    await page.keyboard.press("End");
    await close(h.projectId, "archived");
    try {
      await page.keyboard.insertText(words);
      await expect.poll(() => asked, { timeout: 20_000 }).toBeGreaterThan(0);
      expect(new URL(page.url()).pathname).not.toBe("/");
      const status = page.locator("#next-status");
      await expect.poll(() => status.innerText()).toBe("“Synthetic” is archived. Input not applied; copy your pending text here: hello" + words);
      // On the line that shows, without scrolling to it.
      expect(await status.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
      await keep(page, "unsaved-words");
      expect(await saved()).not.toContain(words.trim());
    } finally { await close(h.projectId, "active"); }
    await page.context().close();
    expect(h.errors).toEqual([]);
  }, 60_000);

  it("asks before discarding a typed project name when another Producer archives it", async () => {
    const name = "Name before archive", id = await create(name);
    const { page } = await open("owner", id);
    const { page: other } = await open("administrator", id);
    const draft = "  A name not yet saved  ";
    let asked = 0;
    const writes: string[] = [];
    page.on("dialog", dialog => {
      if (dialog.type() === "beforeunload") asked++;
      void dialog.dismiss();
    });
    page.on("request", request => {
      if (request.method() === "PATCH") writes.push(request.url());
    });
    try {
      await general(page);
      const input = page.locator("[data-ps-name]");
      await expect.poll(() => input.inputValue()).toBe(name);
      await expect.poll(() => input.isEnabled()).toBe(true);
      await input.fill(draft);
      expect(await page.locator("[data-ps-name-save]").isVisible()).toBe(true);
      await general(other);
      await other.locator('[data-closure-open="archive"]').click();
      await other.locator("[data-closure-confirm]:enabled").click();
      await arrived(other);
      await expect.poll(() => asked, { timeout: 20_000 }).toBeGreaterThan(0);
      expect(new URL(page.url()).pathname).not.toBe("/");
      await expect.poll(() => page.locator("#next-status").innerText()).toContain("Copy anything you want to keep");
      expect(await input.isVisible()).toBe(true);
      expect(await input.inputValue()).toBe(draft);
      expect(await input.isEnabled()).toBe(true);
      expect(await input.evaluate((node: HTMLInputElement) => node.readOnly)).toBe(true);
      expect(await page.locator("[data-ps-name-save]").count()).toBe(0);
      await input.press("Enter");
      expect(await input.evaluate((node: HTMLInputElement) => {
        node.focus();
        node.select();
        return node.value.slice(node.selectionStart ?? 0, node.selectionEnd ?? 0);
      })).toBe(draft);
      expect(await project(id)).toMatchObject({ name, state: "archived" });
      expect(writes).toEqual([]);
    } finally {
      await page.context().close();
      await other.context().close();
    }
    expect(h.errors).toEqual([]);
  }, 60_000);

  it("leaves for the project list with a typed name when the person chooses to, and asks nothing once it is put back", async () => {
    const name = "Name to leave behind", id = await create(name);
    const [{ page: typed }, { page: restored }] = [await open("owner", id), await open("administrator", id)];
    const asked = { typed: 0, restored: 0 };
    typed.on("dialog", dialog => { asked.typed++; void dialog.accept(); });
    restored.on("dialog", dialog => { asked.restored++; void dialog.accept(); });
    for (const page of [typed, restored]) {
      await general(page);
      await expect.poll(() => page.locator("[data-ps-name]").isEnabled()).toBe(true);
      await page.locator("[data-ps-name]").fill("Not saved");
    }
    await restored.locator("[data-ps-name]").fill(name);
    await close(id, "archived");
    for (const [who, page] of [["owner", typed], ["administrator", restored]] as const) {
      await arrived(page);
      expect(await note(page), who).toEqual({ userId: h.ids[who], kind: "archived", name, interrupted: true });
    }
    expect(asked).toEqual({ typed: 1, restored: 0 });
    expect(await project(id)).toMatchObject({ name, state: "archived" });
    for (const page of [typed, restored]) await page.context().close();
    expect(h.errors).toEqual([]);
  }, 60_000);

  it("asks once, not twice, about an unsaved name and an unposted comment together", async () => {
    const row = (await h.documents.getDocument(h.projectId, h.as("owner"))).document.activeDraft.blocks[0]!;
    const { commentRevision } = await h.comments.getComments(h.projectId, h.as("owner"));
    const threadId = randomUUID();
    await h.comments.applyOperation(h.projectId, h.as("owner"), { expectedCommentRevision: commentRevision, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId, messageId: randomUUID(), body: "Another question", mentionActorIds: [], anchor: { kind: "block", blockId: row.id } } });
    const { page } = await open("owner", h.projectId);
    let asked = 0;
    page.on("dialog", dialog => { asked++; void dialog.dismiss(); });
    await page.locator("[data-cmt-view-btn]").click();
    await page.locator(`[data-cmt-item="${threadId}"]`).click();
    const composer = page.locator("[data-z58-discussion] [data-cmt-composer]"), input = page.locator("[data-ps-name]");
    await composer.fill("Half an answer");
    await general(page);
    await expect.poll(() => input.isEnabled()).toBe(true);
    await input.fill("Half a name");
    await close(h.projectId, "archived");
    try {
      await expect.poll(() => asked, { timeout: 20_000 }).toBe(1);
      await expect.poll(() => page.locator("#next-status").innerText()).toContain("Copy anything you want to keep");
      // The live connection looks every five seconds, and must not ask again.
      await page.waitForTimeout(6_000);
      expect(asked).toBe(1);
      expect(await input.inputValue()).toBe("Half a name");
      expect(await composer.inputValue()).toBe("Half an answer");
    } finally { await close(h.projectId, "active"); }
    await page.context().close();
    expect(h.errors).toEqual([]);
  }, 60_000);

  it("keeps a comment that wasn’t posted, to copy first", async () => {
    const row = (await h.documents.getDocument(h.projectId, h.as("owner"))).document.activeDraft.blocks[0]!;
    const { commentRevision } = await h.comments.getComments(h.projectId, h.as("owner"));
    const threadId = randomUUID();
    await h.comments.applyOperation(h.projectId, h.as("owner"), { expectedCommentRevision: commentRevision, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId, messageId: randomUUID(), body: "A question", mentionActorIds: [], anchor: { kind: "block", blockId: row.id } } });
    const { page } = await open("editor", h.projectId);
    let asked = 0;
    page.on("dialog", dialog => { asked++; void dialog.dismiss(); });
    await page.locator("[data-cmt-view-btn]").click();
    await page.locator(`[data-cmt-item="${threadId}"]`).click();
    const composer = page.locator("[data-z58-discussion] [data-cmt-composer]");
    await composer.fill("Half an answer");
    await close(h.projectId, "archived");
    try {
      await expect.poll(() => asked, { timeout: 20_000 }).toBeGreaterThan(0);
      expect(new URL(page.url()).pathname).not.toBe("/");
      await expect.poll(() => page.locator("#next-status").innerText()).toContain("Copy anything you want to keep");
      expect(await composer.inputValue()).toBe("Half an answer");
    } finally { await close(h.projectId, "active"); }
    await page.context().close();
    expect(h.errors).toEqual([]);
  }, 60_000);

  it.each(["archive", "delete"] as const)("says that this person did it when the live page hears of their %s first", async kind => {
    const name = "Own " + kind, id = await create(name);
    const { page, over } = await open("owner", id);
    await general(page);
    await page.locator(`[data-closure-open="${kind}"]`).click();
    if (kind === "delete") await page.locator("[data-closure-name]").fill(name);
    const state = kind === "archive" ? "archived" : "closed";
    // The live connection looks every five seconds. The answer comes after that.
    over.reply = async route => {
      await close(id, state);
      await new Promise(done => { setTimeout(done, 8_000); });
      await route.fulfill({ json: { id, state } });
    };
    await page.locator("[data-closure-confirm]:enabled").click();
    await arrived(page);
    expect(await note(page)).toEqual({ userId: h.ids.owner, kind: kind === "archive" ? "archived" : "deleted", name });
    await page.context().close();
    expect(h.errors).toEqual([]);
  }, 60_000);

  it("still lets a project be looked at that was already archived when it was opened", async () => {
    const id = await create("Archived earlier");
    const first = await open("owner", id); // Makes its script.
    await first.page.context().close();
    await close(id, "archived");
    const { page } = await open("owner", id);
    await general(page);
    expect(await page.locator("[data-closure-open]").count()).toBe(0);
    // The owner reads what to do, not that they aren't the owner.
    expect(await page.locator("[data-closure-note]").allInnerTexts()).toEqual([
      "This project is archived. Any Producer can restore it from the project list.",
      "Restore this project before you delete it. Only the owner can delete a project."]);
    await keep(page, "settings-archived-owner");
    const viewer = await open("viewer", id);
    await general(viewer.page);
    await page.waitForTimeout(7000);
    expect(new URL(page.url()).pathname).not.toBe("/");
    // Restored while the settings are open: each person sees what they may do again.
    await close(id, "active");
    await page.locator('[data-closure-open="delete"]').waitFor({ timeout: 20_000 });
    expect(await page.locator('[data-closure-open="archive"]').count()).toBe(1);
    await expect.poll(() => viewer.page.locator("[data-closure-note]").allInnerTexts(), { timeout: 20_000 }).toEqual([
      "Only Producers can archive a project.", "Only the owner can delete a project."]);
    await viewer.page.context().close();
    await page.context().close();
    expect(h.errors).toEqual([]);
  }, 60_000);
});
