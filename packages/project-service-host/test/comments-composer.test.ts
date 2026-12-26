import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { expect, it } from "vitest";

it("#1070 F2: fresh create preflight retains text and mentions; transfer never overwrites a reply", async () => {
  type Anchor = { kind: "card"; blockId: string; cardId: string };
  type Draft = { kind: string; threadId: string; messageId: string; body: string; mentionActorIds: string[];
    selected?: { anchor: Anchor } };
  type View = { projectId: string; documentRevision: number; commentRevision: number;
    threads: { id: string; resolved: boolean; attachment: { status: string; anchor: Anchor } }[] };
  type Input = { expectedCommentRevision: number; clientMutationId: string; operation: unknown };
  type Composer = {
    setContext(context: { projectId: string; canComment: boolean; canEdit: boolean; view: View }): void;
    begin(intent: { kind: string; threadId?: string; body?: string }): boolean;
    edit(body: string): boolean;
    mention(actorId: string): boolean;
    submit(): Promise<void>;
    cancel(): boolean;
    snapshot(): { draft: Draft | null; status: string; duplicateThreadId: string | null };
    receiveReplyDraft(threadId: string, source: Draft): boolean;
  };
  const { createCommentComposer } = await import(new URL("../browser/comments-composer.js", import.meta.url).href) as {
    createCommentComposer(this: void, options: { client: { read(): Promise<View>; submit(projectId: string, input: Input): Promise<unknown> };
      selection(): unknown; directory(): { actorId: string; label: string }[]; makeId(): string }): Composer;
  };
  const anchor: Anchor = { kind: "card", blockId: "row", cardId: "visual" };
  const view: View = { projectId: "p", documentRevision: 1, commentRevision: 0, threads: [] };
  let sequence = 0;
  const requests: Input[] = [];
  let directory = [{ actorId: "member", label: "Member" }];
  const options = {
    client: { read: () => Promise.resolve(view), submit: (projectId: string, input: Input) => {
      requests.push(input);
      return Promise.resolve({ projectId, clientMutationId: input.clientMutationId, commentRevision: ++view.commentRevision });
    } },
    selection: () => ({ projectId: "p", documentRevision: 1, anchor }),
    directory: () => directory,
    makeId: () => "id-" + ++sequence,
  };
  const context = () => ({ projectId: "p", canComment: true, canEdit: false, view });
  const source = createCommentComposer(options);
  source.setContext(context());
  expect(source.begin({ kind: "create", body: "Retained" })).toBe(true);
  expect(source.mention("member")).toBe(true);
  const original = source.snapshot().draft!;
  view.threads.push({ id: "resolved", resolved: true, attachment: { status: "attached", anchor } },
    { id: "unrelated", resolved: false, attachment: { status: "attached", anchor: { ...anchor, cardId: "other" } } },
    { id: "stale", resolved: false, attachment: { status: "stale", anchor } });
  source.setContext(context());
  expect(source.snapshot().duplicateThreadId).toBeNull();
  view.threads.push({ id: "peer", resolved: false, attachment: { status: "attached",
    anchor: { cardId: anchor.cardId, blockId: anchor.blockId, kind: "card" } } });
  view.commentRevision++;
  source.setContext(context());
  await source.submit();
  expect(requests).toEqual([]);
  expect(source.snapshot()).toMatchObject({ draft: original, status: "confirm", duplicateThreadId: "peer" });

  const destination = createCommentComposer(options);
  destination.setContext(context());
  expect(destination.begin({ kind: "reply", threadId: "peer", body: "Existing reply" })).toBe(true);
  const occupied = destination.snapshot().draft;
  expect(destination.receiveReplyDraft("peer", original)).toBe(false);
  expect(destination.snapshot().draft).toEqual(occupied);
  expect(source.snapshot().draft).toEqual(original);
  expect(destination.edit("")).toBe(true);
  expect(destination.receiveReplyDraft("unrelated", original)).toBe(false);
  // A directory change must not silently strip a retained mention.
  directory = [];
  expect(destination.receiveReplyDraft("peer", original)).toBe(true);
  expect(destination.snapshot().draft).toMatchObject({ kind: "reply", threadId: "peer", body: "Retained",
    mentionActorIds: ["member"], messageId: occupied!.messageId });
  expect(destination.snapshot().draft?.messageId).not.toBe(original.messageId);
  expect(source.cancel()).toBe(true);
  await destination.submit();
  expect(requests).toEqual([]);
  directory = [{ actorId: "member", label: "Member" }];
  await destination.submit();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ expectedCommentRevision: 1,
    operation: { kind: "reply", threadId: "peer", body: "Retained", mentionActorIds: ["member"] } });
});

it.each(["create", "reply"])("removes an unavailable selected mention from a retained %s draft in Chromium", async kind => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const source = readFileSync(new URL("../browser/comments-composer.js", import.meta.url), "utf8");
    const model = readFileSync(new URL("../browser/comment-model.js", import.meta.url), "utf8");
    await page.route("https://composer.test/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/comments-composer.js" || path === "/comment-model.js") {
        await route.fulfill({ contentType: "text/javascript", body: path === "/comment-model.js" ? model : source });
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
        window.refreshDirectory = () => {
          targets = targets.map(item => ({ ...item }));
          window.refresh();
        };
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
    const current = page.getByRole("checkbox", { name: "Jo", exact: true });
    await current.focus();
    await page.evaluate(() => (window as unknown as { refreshDirectory(): void }).refreshDirectory());
    const mentionFocusPreserved = await current.evaluate(el => el === document.activeElement);
    await post.focus();
    await page.evaluate(() => (window as unknown as { refreshDirectory(): void }).refreshDirectory());
    const postFocusPreserved = await post.evaluate(el => el === document.activeElement);
    expect({ mentionFocusPreserved, postFocusPreserved }).toEqual({
      mentionFocusPreserved: true, postFocusPreserved: true,
    });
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
    const model = readFileSync(new URL("../browser/comment-model.js", import.meta.url), "utf8");
    await page.route("https://composer.test/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/comments-composer.js" || path === "/comment-model.js") {
        await route.fulfill({ contentType: "text/javascript", body: path === "/comment-model.js" ? model : source });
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

it("#1278 a new comment on words with a citation or note is its own discussion, never a reply to it", async () => {
  const { activeDiscussionFor } = await import(new URL("../browser/comments-composer.js", import.meta.url).href) as {
    activeDiscussionFor: (view: unknown, anchor: unknown) => { id: string } | null };
  const anchor = { kind: "text", blockId: "row", startTokenId: "a", endTokenId: "b" };
  const thread = (id: string, type?: string) => ({ id, resolved: false, attachment: { status: "attached", anchor }, ...(type && { type }) });
  const typed = [thread("citation", "citation"), thread("note", "productionNote")];
  expect(activeDiscussionFor({ threads: typed }, anchor)).toBeNull();
  expect(activeDiscussionFor({ threads: [...typed, thread("comment", "ordinary")] }, anchor)?.id).toBe("comment");
  // Saved before types existed.
  expect(activeDiscussionFor({ threads: [...typed, thread("old")] }, anchor)?.id).toBe("old");
});
