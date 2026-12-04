import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { expect, it } from "vitest";

it.each(["create", "reply"])("removes an unavailable selected mention from a retained %s draft in Chromium", async kind => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const source = readFileSync(new URL("../browser/comments-composer.js", import.meta.url), "utf8");
    await page.route("https://composer.test/**", async route => {
      if (new URL(route.request().url()).pathname === "/comments-composer.js") {
        await route.fulfill({ contentType: "text/javascript", body: source });
        return;
      }
      await route.fulfill({ contentType: "text/html", body: `<main id="root"></main><script type="module">
        import { mountCommentComposer } from '/comments-composer.js';
        let targets = [{ actorId: 'retired', label: 'Alex' }, { actorId: 'current', label: 'Jo' },
          { actorId: 'never', label: 'Inactive', active: false }];
        const view = { projectId: 'p', documentRevision: 1, commentRevision: 0,
          threads: [{ id: 'existing', resolved: false, attachment: { status: 'attached' } }] };
        const context = () => ({ projectId: 'p', canComment: true, canEdit: false, view });
        window.requests = [];
        const composer = mountCommentComposer({ root: document.querySelector('#root'),
          client: { read: async () => view, submit: async (projectId, input) => {
            window.requests.push(input);
            view.commentRevision++;
            return { projectId, clientMutationId: input.clientMutationId, commentRevision: view.commentRevision };
          } },
          directory: () => targets,
          selection: () => ({ projectId: 'p', documentRevision: 1,
            anchor: { kind: 'text', blockId: 'b', startTokenId: 's', endTokenId: 'e' } }) });
        window.composer = composer;
        window.retire = () => {
          targets = targets.map(item => item.actorId === 'retired' ? { ...item, active: false } : item);
          if (${JSON.stringify(kind)} === 'create') targets = targets.filter(item => item.actorId !== 'retired');
        };
        window.refresh = () => composer.setContext(context());
        window.restore = () => {
          targets = targets.filter(item => item.actorId !== 'retired');
          targets.push({ actorId: 'retired', label: 'Alex' });
          window.refresh();
        };
        window.begin = () => composer.begin({ kind: ${JSON.stringify(kind)}, threadId: 'existing' });
        window.refresh(); window.begin();
      </script>` });
    });
    await page.goto("https://composer.test/");
    const body = "Keep this exact draft";
    const input = page.getByRole("textbox");
    const post = page.getByRole("button", { name: kind === "create" ? "Post" : "Post reply", exact: true });
    const retired = page.getByRole("checkbox", { name: "Unavailable mention", exact: true });
    await input.fill(body);
    await page.getByRole("checkbox", { name: "Alex" }).click();
    await page.getByRole("checkbox", { name: "Jo" }).click();
    expect(await page.getByRole("checkbox", { name: "Inactive" }).count()).toBe(0);
    await page.evaluate(() => (window as unknown as { retire(): void }).retire());
    await post.click();
    await page.getByText("Check the comment or select its target again.").waitFor();
    expect(await input.inputValue()).toBe(body);
    expect(await page.evaluate(() => (window as unknown as { requests: unknown[] }).requests)).toEqual([]);
    expect(await retired.count()).toBe(1);
    expect(await retired.isChecked()).toBe(true);
    expect(await page.getByRole("checkbox", { name: "Jo" }).isChecked()).toBe(true);
    expect(await page.getByRole("checkbox", { name: "Alex" }).count()).toBe(0);
    await input.focus();
    await input.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(5, 5));
    await page.evaluate(() => (window as unknown as { refresh(): void }).refresh());
    expect(await input.evaluate(el => [document.activeElement === el, (el as HTMLTextAreaElement).selectionStart])).toEqual([true, 5]);
    await retired.click();
    expect(await retired.count()).toBe(0);
    expect(await input.inputValue()).toBe(body);
    expect(await page.getByRole("checkbox", { name: "Jo" }).isChecked()).toBe(true);
    await post.click();
    await input.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.querySelector('#root')?.children.length === 0);
    const requests = await page.evaluate(() => (window as unknown as { requests: unknown[] }).requests);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ operation: { kind, body, mentionActorIds: ["current"],
      ...(kind === "create" ? { anchor: { kind: "text", blockId: "b", startTokenId: "s", endTokenId: "e" } } : { threadId: "existing" }) } });
    await page.evaluate(() => {
      const harness = window as unknown as { restore(): void; begin(): void };
      harness.restore(); harness.begin();
    });
    await input.fill("Discard this draft");
    await page.getByRole("checkbox", { name: "Alex" }).click();
    await page.evaluate(() => {
      const harness = window as unknown as { retire(): void; refresh(): void };
      harness.retire(); harness.refresh();
    });
    expect(await retired.isChecked()).toBe(true);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.evaluate(() => (window as unknown as { begin(): void }).begin());
    expect(await retired.count()).toBe(0);
    expect(await page.getByRole("checkbox").count()).toBe(1);
    expect(await input.inputValue()).toBe("");
    expect(await page.getByRole("checkbox", { name: "Jo" }).isChecked()).toBe(false);
    expect(await page.evaluate(() => (window as unknown as { requests: unknown[] }).requests)).toHaveLength(1);
  } finally { await browser.close(); }
}, 30_000);

it("#786 round 3: the 26th mention is refused and its checkbox does not stay checked", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const source = readFileSync(new URL("../browser/comments-composer.js", import.meta.url), "utf8");
    await page.route("https://composer.test/**", async route => {
      if (new URL(route.request().url()).pathname === "/comments-composer.js") {
        await route.fulfill({ contentType: "text/javascript", body: source });
        return;
      }
      await route.fulfill({ contentType: "text/html", body: `<main id="root"></main><script type="module">
        import { mountCommentComposer } from '/comments-composer.js';
        const targets = Array.from({ length: 26 }, (_, i) => ({ actorId: 'a' + i, label: 'Person ' + i }));
        const view = { projectId: 'p', documentRevision: 1, commentRevision: 0, threads: [] };
        const composer = mountCommentComposer({ root: document.querySelector('#root'),
          client: { read: async () => view, submit: async () => { throw new Error('unused'); } },
          directory: () => targets,
          selection: () => ({ projectId: 'p', documentRevision: 1,
            anchor: { kind: 'text', blockId: 'b', startTokenId: 's', endTokenId: 'e' } }) });
        composer.setContext({ projectId: 'p', canComment: true, canEdit: false, view });
        composer.begin({ kind: 'create', threadId: 'new' });
      </script>` });
    });
    await page.goto("https://composer.test/");
    await page.getByRole("textbox").fill("Body");
    for (let i = 0; i < 26; i++) await page.getByRole("checkbox", { name: "Person " + i, exact: true }).click();
    expect(await page.getByRole("checkbox", { name: "Person 25", exact: true }).isChecked()).toBe(false);
    expect(await page.getByRole("checkbox", { checked: true }).count()).toBe(25);
  } finally {
    await browser.close();
  }
}, 60_000);
