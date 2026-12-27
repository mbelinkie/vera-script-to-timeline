import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import {
  applyCommentOperationV2, createCommentStateV2, validateScriptDocumentV2,
  type CommentAnchorV2, type CommentOperationV2, type CommentAttachmentV2,
} from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import type { CommentView } from "../../project-documents/src/comments.js";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const author = "synthetic-author";
const viewer = "synthetic-viewer";
const literal = "<b>Literal comment</b>";
function fixture() {
  const { document } = JSON.parse(readFileSync(new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
  const first = document.activeDraft.blocks[0] as NarrationBlockV2;
  const words = "When the harbor opens nobody has to wait alone.".split(" ");
  first.text = words.join(" ");
  let offset = 0;
  first.tokens = words.map((value, i) => {
    const token = { id: id(101 + i), value, startOffset: offset, endOffset: offset + value.length };
    offset += value.length + 1;
    return token;
  });
  const second: NarrationBlockV2 = {
    ...structuredClone(first), id: id(200), orderKey: "b0", text: "other row",
    tokens: [{ id: id(201), value: "other", startOffset: 0, endOffset: 5 }, { id: id(202), value: "row", startOffset: 6, endOffset: 9 }],
    primaryVisualSequence: { id: id(203), version: 1, slots: [{
      id: id(204), kind: "content", version: 1, relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval",
    }] },
  };
  document.activeDraft.blocks.push(second);
  expect(validateScriptDocumentV2(document).valid).toBe(true);
  const cardId = first.primaryVisualSequence!.slots[0]!.id;
  const anchors: CommentAnchorV2[] = [
    { kind: "text", blockId: first.id, startTokenId: id(102), endTokenId: id(103) },
    { kind: "card", blockId: first.id, cardId },
    { kind: "block", blockId: second.id },
    { kind: "between_blocks", afterBlockId: first.id, beforeBlockId: second.id },
    { kind: "card", blockId: first.id, cardId },
  ];
  let state = createCommentStateV2(document);
  const apply = (op: CommentOperationV2) => {
    const result = applyCommentOperationV2(state, state.revision, op);
    if (!result.ok) throw new Error(result.error);
    state = result.state;
  };
  anchors.forEach((anchor, i) => apply({
    kind: "create", id: "op-" + i, actorId: author, threadId: "thread-" + i,
    messageId: "message-" + i, anchor, body: literal, mentionActorIds: [viewer],
  }));
  apply({ kind: "reply", id: "reply", actorId: viewer, threadId: "thread-1", messageId: "reply-1", body: "A reply", mentionActorIds: [] });
  apply({ kind: "resolve", id: "resolve", actorId: author, threadId: "thread-4" });
  const viewThreads = () => state.threads.map(thread => ({ ...thread, history: [] }));
  const view: CommentView = { projectId: document.projectId, documentRevision: 1, commentRevision: state.revision, threads: viewThreads() };
  const revised = structuredClone(state.document);
  revised.activeDraft.blocks.reverse();
  // Preserve a valid ordered draft while moving the rows apart.
  revised.activeDraft.blocks[0]!.orderKey = "a0";
  revised.activeDraft.blocks[1]!.orderKey = "b0";
  apply({ kind: "replace_document", id: "move", actorId: author, document: revised });
  const stale: CommentView = { ...view, documentRevision: 2, commentRevision: state.revision, threads: viewThreads() };
  expect(stale.threads[3]!.attachment.status).toBe("stale");
  return { document, view, stale, anchors, cardId, blockId: first.id };
}

type Intent = { kind: string; body?: string; threadId?: string; anchor?: CommentAnchorV2 };
type Panel = {
  update(next: { view?: CommentView | null; error?: boolean; canComment?: boolean; canEdit?: boolean; labelForAnchor?: (anchor: CommentAnchorV2) => string | null }): void;
  beginCreate(anchor: CommentAnchorV2): boolean;
  openThread(id: string): boolean;
  acknowledgeDraft(intent: Intent): void;
  refreshTargets(): void;
};
type Module = {
  mountCommentsPanel(options: {
    root: Element; view: CommentView; canComment: boolean; canEdit: boolean;
    labelForActor: (actor: string) => string; labelForAnchor: (anchor: CommentAnchorV2, attachment?: CommentAttachmentV2) => string | null;
    focusTarget: (anchor: CommentAnchorV2, threadId: string) => void; onAction: (intent: Intent) => void;
    actionPending?: (threadId: string) => boolean; renderActions?: (parent: Element, threadId: string) => void;
  }): Panel;
  scriptCommentLabel(document: ScriptDocumentV2, anchor: CommentAnchorV2, label: () => string, attachment?: CommentAttachmentV2): string | null;
  commentRowLabel(text: string): string;
  cardCommentCount(view: CommentView, blockId: string, cardId: string, research: boolean): number;
};
type Harness = Window & {
  panel: Panel; comments: Module; actions: Intent[]; focused: string[];
  composerHost?: HTMLElement; composerTextarea?: HTMLTextAreaElement;
  composerRemoved?: boolean; composerObserver?: MutationObserver;
  actionSlot?: HTMLElement; actionRoot?: HTMLElement; actionRemoved?: boolean;
};

it("projects real anchored threads, roles, draft retention, counts and keyboard navigation in Chromium", async () => {
  const data = fixture();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    const source = readFileSync(new URL("../browser/comments-panel.js", import.meta.url), "utf8");
    const model = readFileSync(new URL("../browser/comment-model.js", import.meta.url), "utf8");
    const css = readFileSync(new URL("../browser/comments-panel.css", import.meta.url), "utf8");
    await page.route("https://comments.test/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/comments-panel.js") await route.fulfill({ contentType: "text/javascript", body: source });
      else if (path === "/comment-model.js") await route.fulfill({ contentType: "text/javascript", body: model });
      else if (path === "/comments-panel.css") await route.fulfill({ contentType: "text/css", body: css });
      else await route.fulfill({ contentType: "text/html", body: '<link rel="stylesheet" href="/comments-panel.css"><button id="outside">Outside panel</button><main style="width:340px" id="root"></main><script type="module">import * as comments from "/comments-panel.js"; window.comments = comments;</script>' });
    });
    await page.goto("https://comments.test/");
    await page.waitForFunction(() => !!(window as unknown as Harness).comments);
    await page.evaluate(({ data, author, viewer }) => {
      const h = window as unknown as Harness;
      const comments = h.comments;
      h.actions = [];
      h.focused = [];
      h.panel = comments.mountCommentsPanel({
        root: document.querySelector("#root")!, view: data.view, canComment: true, canEdit: false,
        labelForActor: actor => actor === author ? "Alex" : actor === viewer ? "Jonah" : actor,
        labelForAnchor: anchor => comments.scriptCommentLabel(data.document, anchor, () => "Harbor footage"),
        focusTarget: (_anchor, threadId) => h.focused.push(threadId),
        onAction: intent => h.actions.push(intent),
      });
    }, { data, author, viewer });
    expect(await page.getByRole("heading", { name: "Active (4)" }).count()).toBe(1);
    expect(await page.getByText("Words in “When the harbor… nobody has to wait alone.”", { exact: false }).count()).toBe(1);
    expect(await page.getByText("Gap before “other row”", { exact: false }).count()).toBe(1);
    expect(await page.getByText("Whole row · “other row”", { exact: false }).count()).toBe(1);
    const card = page.locator('[data-comment-thread="thread-1"]');
    await card.focus();
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => (window as unknown as Harness).focused)).toEqual(["thread-1"]);
    expect(await page.getByLabel("Reply").evaluate(el => el === document.activeElement)).toBe(true);
    expect(await page.getByText("Alex", { exact: true }).count()).toBe(1);
    expect(await page.getByText("Jonah", { exact: true }).count()).toBe(1);
    expect(await page.getByText(literal, { exact: true }).count()).toBe(1);
    expect(await page.locator("#root b").count()).toBe(0);
    expect(await page.getByRole("button", { name: "Resolve", exact: true }).count()).toBe(0);
    expect(await page.locator("[data-comments-action-slot]").count()).toBe(1);
    const reply = page.getByLabel("Reply");
    const refreshed = structuredClone(data.view);
    refreshed.commentRevision++;
    refreshed.threads[1]!.messages.push({
      ...refreshed.threads[1]!.messages.at(-1)!, id: "incoming-message", body: "Incoming reply",
    });
    const selection = () => reply.evaluate(el => {
      const input = el as HTMLTextAreaElement;
      return [input === document.activeElement, input.value, input.selectionStart, input.selectionEnd, input.selectionDirection];
    });
    await reply.fill("writing a draft");
    await reply.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(4, 4, "forward"));
    await page.evaluate(view => (window as unknown as Harness).panel.update({ view }), refreshed);
    expect(await page.getByText("Incoming reply", { exact: true }).count()).toBe(1);
    expect(await selection()).toEqual([true, "writing a draft", 4, 4, "forward"]);
    await page.keyboard.type("X");
    expect(await reply.inputValue()).toBe("writXing a draft");
    await reply.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(2, 5, "backward"));
    await page.evaluate(view => (window as unknown as Harness).panel.update({ view }), refreshed);
    expect(await selection()).toEqual([true, "writXing a draft", 2, 5, "backward"]);
    await page.keyboard.type("Y");
    expect(await reply.inputValue()).toBe("wrYing a draft");
    const outside = page.getByRole("button", { name: "Outside panel" });
    await outside.focus();
    await page.evaluate(view => (window as unknown as Harness).panel.update({ view }), refreshed);
    expect(await outside.evaluate(el => el === document.activeElement)).toBe(true);
    expect(await reply.inputValue()).toBe("wrYing a draft");
    await page.getByLabel("Reply").fill("saved draft");
    await page.getByRole("button", { name: "Post reply" }).click();
    expect(await page.evaluate(() => (window as unknown as Harness).actions)).toEqual([{ kind: "reply", threadId: "thread-1", body: "saved draft" }]);
    await page.keyboard.press("Escape");
    expect(await card.evaluate(el => el === document.activeElement)).toBe(true);
    await page.locator('[data-comment-thread="thread-0"]').click();
    await page.getByLabel("Reply").fill("different draft");
    await page.getByRole("button", { name: "Back to all comments" }).click();
    await card.click();
    expect(await page.getByLabel("Reply").inputValue()).toBe("saved draft");
    await page.getByLabel("Reply").fill("newer draft");
    await page.evaluate(() => {
      const h = window as unknown as Harness;
      h.panel.acknowledgeDraft(h.actions[0]!);
    });
    expect(await page.getByLabel("Reply").inputValue()).toBe("newer draft");
    await page.evaluate(() => (window as unknown as Harness).panel.update({ error: true }));
    expect(await page.getByRole("status").innerText()).toContain("unavailable");
    expect(await page.getByLabel("Reply").count()).toBe(0);
    await page.evaluate(() => (window as unknown as Harness).panel.update({ error: false }));
    expect(await page.getByLabel("Reply").inputValue()).toBe("newer draft");
    await page.getByRole("button", { name: "Back to all comments" }).click();

    expect(await page.evaluate(({ view, blockId, cardId }) => {
      const m = (window as unknown as Harness).comments;
      return [
        m.cardCommentCount({ ...view, threads: [...view.threads, view.threads[1]!] }, blockId, cardId, true),
        m.cardCommentCount(view, blockId, cardId, false),
        m.commentRowLabel("one two three four five six seven eight"),
      ];
    }, data)).toEqual([2, 1, "one two three four five six seven eight"]);

    expect(await page.evaluate(anchors => (window as unknown as Harness).panel.beginCreate(anchors[0]!), data.anchors)).toBe(true);
    await page.getByLabel("New comment").fill("viewer creates");
    await page.getByRole("button", { name: "Post", exact: true }).click();
    expect(await page.evaluate(() => (window as unknown as Harness).actions.at(-1))).toEqual({ kind: "create", anchor: data.anchors[0], body: "viewer creates" });
    await page.keyboard.press("Escape");
    expect(await page.evaluate(anchors => (window as unknown as Harness).panel.beginCreate(anchors[3]!), data.anchors)).toBe(false);
    await page.evaluate(stale => (window as unknown as Harness).panel.update({ view: stale, canEdit: true }), data.stale);
    const orphaned = page.getByRole("button", { name: "Orphaned comments (1)" });
    expect(await orphaned.getAttribute("aria-expanded")).toBe("false");
    await orphaned.click();
    await page.locator('[data-comment-thread="thread-3"]').click();
    expect(await page.getByText("Orphaned · target unavailable", { exact: true }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Go to target" }).count()).toBe(0);
    await page.getByRole("button", { name: "Reattach…" }).click();
    expect(await page.evaluate(() => (window as unknown as Harness).actions.at(-1))).toEqual({ kind: "reattach", threadId: "thread-3" });
    await page.getByRole("button", { name: "Resolve", exact: true }).click();
    expect(await page.evaluate(() => (window as unknown as Harness).actions.at(-1))).toEqual({ kind: "resolve", threadId: "thread-3" });
    expect(await page.evaluate(() => (window as unknown as Harness).focused.includes("thread-3"))).toBe(false);
    await page.getByRole("button", { name: "Back to all comments" }).click();
    await page.getByRole("button", { name: "Resolved (1)" }).click();
    await page.locator('[data-comment-thread="thread-4"]').click();
    await page.getByRole("button", { name: "Reopen" }).click();
    expect(await page.evaluate(() => (window as unknown as Harness).actions.at(-1))).toEqual({ kind: "reopen", threadId: "thread-4" });

    await page.evaluate(view => (window as unknown as Harness).panel.update({ view, labelForAnchor: () => null, canComment: false, canEdit: false }), data.view);
    expect(await page.getByText("Orphaned · target unavailable", { exact: false }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Go to target" }).count()).toBe(0);
    expect(await page.getByLabel("Reply").count()).toBe(0);
    await page.evaluate(view => (window as unknown as Harness).panel.update({ view: { ...view, threads: [] } }), data.view);
    expect(await page.getByText("No open discussions.").count()).toBe(1);

    await page.evaluate(view => (window as unknown as Harness).panel.update({ view, canComment: true, labelForAnchor: () => "Target" }), data.view);
    await card.click();
    await reply.fill("disappearing thread draft");
    await page.evaluate(view => (window as unknown as Harness).panel.update({ view: { ...view, threads: view.threads.filter(thread => thread.id !== "thread-1") } }), data.view);
    expect(await reply.count()).toBe(0);
    await outside.focus();
    await page.evaluate(view => (window as unknown as Harness).panel.update({ view }), data.view);
    expect(await reply.count()).toBe(0);
    expect(await outside.evaluate(el => el === document.activeElement)).toBe(true);
    await card.click();
    expect(await reply.inputValue()).toBe("disappearing thread draft");
    await page.evaluate(view => (window as unknown as Harness).panel.update({ view: { ...view, projectId: "different-project" } }), data.view);
    expect(await reply.count()).toBe(0);
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("TEXTAREA");
    await card.click();
    expect(await reply.inputValue()).toBe("");
  } finally { await browser.close(); }
}, 30_000);

it("#995 a view refresh keeps the active composer attached and preserves equivalent focus", async () => {
  const data = fixture();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const source = readFileSync(new URL("../browser/comments-panel.js", import.meta.url), "utf8");
    const model = readFileSync(new URL("../browser/comment-model.js", import.meta.url), "utf8");
    const css = readFileSync(new URL("../browser/comments-panel.css", import.meta.url), "utf8");
    await page.route("https://comments.test/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/comments-panel.js") await route.fulfill({ contentType: "text/javascript", body: source });
      else if (path === "/comment-model.js") await route.fulfill({ contentType: "text/javascript", body: model });
      else if (path === "/comments-panel.css") await route.fulfill({ contentType: "text/css", body: css });
      else await route.fulfill({ contentType: "text/html", body: '<link rel="stylesheet" href="/comments-panel.css"><button id="outside">Outside panel</button><main style="width:340px" id="root"></main><script type="module">import * as comments from "/comments-panel.js"; window.comments = comments;</script>' });
    });
    await page.goto("https://comments.test/");
    await page.waitForFunction(() => !!(window as unknown as Harness).comments);
    await page.evaluate(({ data, author, viewer }) => {
      const h = window as unknown as Harness;
      h.actions = [];
      h.focused = [];
      h.panel = h.comments.mountCommentsPanel({
        root: document.querySelector("#root")!, view: data.view, canComment: true, canEdit: false,
        labelForActor: actor => actor === author ? "Alex" : actor === viewer ? "Jonah" : actor,
        labelForAnchor: anchor => h.comments.scriptCommentLabel(data.document, anchor, () => "Harbor footage"),
        focusTarget: (_anchor, threadId) => h.focused.push(threadId),
        actionPending: () => true,
        renderActions: parent => {
          if (!h.actionRoot) {
            h.actionRoot = document.createElement("div");
            h.actionRoot.dataset.commentsActionRoot = "";
          }
          if (h.actionRoot.parentNode !== parent) parent.append(h.actionRoot);
        },
        onAction: intent => h.actions.push(intent),
      });
    }, { data, author, viewer });

    await page.locator('[data-comment-thread="thread-1"]').click();
    const reply = page.getByLabel("Reply");
    await reply.fill("Keep this draft");
    await reply.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(3, 3, "forward"));
    await page.evaluate(() => {
      const h = window as unknown as Harness;
      const root = document.querySelector("#root")!;
      h.composerHost = root.querySelector(".comments-panel__composer")!;
      h.composerTextarea = h.composerHost.querySelector("textarea")!;
      h.actionSlot = root.querySelector("[data-comments-action-slot]")!;
      h.actionRoot = h.actionSlot.querySelector("[data-comments-action-root]")!;
      h.composerRemoved = false;
      h.actionRemoved = false;
      h.composerObserver = new MutationObserver(records => {
        for (const record of records) for (const removed of record.removedNodes) {
          if (removed === h.composerHost || removed.contains(h.composerHost ?? null)) h.composerRemoved = true;
          if (removed === h.actionSlot || removed.contains(h.actionSlot ?? null) ||
              removed === h.actionRoot || removed.contains(h.actionRoot ?? null)) h.actionRemoved = true;
        }
      });
      h.composerObserver.observe(root, { childList: true, subtree: true });
    });
    const refreshed = structuredClone(data.view);
    refreshed.commentRevision++;
    refreshed.threads[1]!.messages.push({
      ...refreshed.threads[1]!.messages.at(-1)!, id: "peer-update", body: "Peer update",
    });
    await page.evaluate(view => (window as unknown as Harness).panel.update({ view }), refreshed);
    const composer = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => {
      const h = window as unknown as Harness;
      const root = document.querySelector("#root")!;
      const original = h.composerTextarea;
      const current = document.querySelector("#root .comments-panel__composer textarea");
      h.composerObserver?.disconnect();
      resolve({
        removed: h.composerRemoved,
        hostConnected: h.composerHost?.isConnected ?? false,
        textareaConnected: original?.isConnected ?? false,
        sameTextarea: current === original,
        focused: document.activeElement === original,
        value: original?.value,
        selection: original ? [original.selectionStart, original.selectionEnd, original.selectionDirection] : null,
        actionRemoved: h.actionRemoved,
        actionSlotConnected: h.actionSlot?.isConnected ?? false,
        sameActionSlot: root.querySelector("[data-comments-action-slot]") === h.actionSlot,
        actionRootConnected: h.actionRoot?.isConnected ?? false,
        sameActionRoot: root.querySelector("[data-comments-action-root]") === h.actionRoot,
      });
    })));

    await page.keyboard.press("Escape");
    const threadItem = page.locator('[data-comment-thread="thread-0"]');
    await threadItem.focus();
    await page.evaluate(view => (window as unknown as Harness).panel.update({ view }), refreshed);
    const threadFocused = await page.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.dataset.commentThread === "thread-0");

    const outside = page.getByRole("button", { name: "Outside panel" });
    await outside.focus();
    await page.evaluate(view => (window as unknown as Harness).panel.update({ view }), refreshed);
    const outsideFocused = await outside.evaluate(el => el === document.activeElement);

    expect({ composer, threadFocused, outsideFocused }).toEqual({
      composer: {
        removed: false, hostConnected: true, textareaConnected: true, sameTextarea: true,
        focused: true, value: "Keep this draft", selection: [3, 3, "forward"],
        actionRemoved: false, actionSlotConnected: true, sameActionSlot: true,
        actionRootConnected: true, sameActionRoot: true,
      },
      threadFocused: true,
      outsideFocused: true,
    });
  } finally { await browser.close(); }
}, 30_000);

it("#1047 exact attachment evidence controls navigation and model-only refresh preserves the composer", async () => {
  const data = fixture();
  const attached = data.view.threads[0]!.attachment;
  expect(attached.status).toBe("attached");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const source = readFileSync(new URL("../browser/comments-panel.js", import.meta.url), "utf8");
    const model = readFileSync(new URL("../browser/comment-model.js", import.meta.url), "utf8");
    await page.route("https://comments.test/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/comments-panel.js" || path === "/comment-model.js") {
        await route.fulfill({ contentType: "text/javascript", body: path === "/comment-model.js" ? model : source });
      } else await route.fulfill({ contentType: "text/html", body: '<main id="root"></main><script type="module">import * as comments from "/comments-panel.js"; window.comments = comments;</script>' });
    });
    await page.goto("https://comments.test/");
    await page.waitForFunction(() => !!(window as unknown as Harness).comments);
    type EvidenceHarness = Harness & { model: ScriptDocumentV2; reply?: HTMLTextAreaElement };
    const changed = structuredClone(data.document);
    const row = changed.activeDraft.blocks[0] as NarrationBlockV2;
    // An insertion between unchanged endpoints invalidates the ordered evidence.
    row.tokens.splice(2, 0, { id: id(999), value: "old", startOffset: 0, endOffset: 0 });
    let offset = 0;
    for (const token of row.tokens) {
      token.startOffset = offset;
      token.endOffset = offset + token.value.length;
      offset = token.endOffset + 1;
    }
    row.text = row.tokens.map(token => token.value).join(" ");
    expect(row.tokens[1]!.id).toBe(id(102));
    expect(row.tokens[3]!.id).toBe(id(103));
    await page.evaluate(({ view, model }) => {
      const h = window as unknown as EvidenceHarness;
      h.model = model;
      h.focused = [];
      h.panel = h.comments.mountCommentsPanel({
        root: document.querySelector("#root")!, view, canComment: true, canEdit: true,
        labelForActor: actor => actor,
        labelForAnchor: (anchor, attachment) => h.comments.scriptCommentLabel(h.model, anchor, () => "Visual", attachment),
        focusTarget: (_anchor, threadId) => h.focused.push(threadId),
        onAction: () => {},
      });
      h.panel.openThread("thread-0");
    }, { view: data.view, model: changed });
    // Baseline failure: opening the discussion automatically focuses the wrong words.
    expect(await page.evaluate(() => (window as unknown as Harness).focused),
      "mismatched discussion must not focus").toEqual([]);
    expect(await page.getByRole("button", { name: "Go to target" }).count()).toBe(0);
    expect(await page.getByText("Orphaned · target unavailable", { exact: true }).count()).toBe(1);
    expect(await page.locator("blockquote").innerText()).toBe(attached.quotedText);
    expect(await page.getByText(literal, { exact: true }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Reattach…" }).count()).toBe(0);
    const reply = page.getByLabel("Reply");
    await reply.fill("keep this draft");
    await reply.evaluate(el => {
      const h = window as unknown as EvidenceHarness;
      h.reply = el as HTMLTextAreaElement;
      h.reply.setSelectionRange(2, 6);
    });
    const setModel = (model: ScriptDocumentV2) => page.evaluate(model => {
      const h = window as unknown as EvidenceHarness;
      h.model = model;
      h.panel.refreshTargets();
    }, model);
    await setModel(data.document);
    expect(await page.getByRole("button", { name: "Go to target" }).count()).toBe(1);
    expect(await reply.evaluate(el => {
      const h = window as unknown as EvidenceHarness;
      return el === h.reply && el === document.activeElement && h.reply?.selectionStart === 2 && h.reply.selectionEnd === 6;
    })).toBe(true);
    expect(await reply.inputValue()).toBe("keep this draft");
    await page.getByRole("button", { name: "Go to target" }).click();
    expect(await page.evaluate(() => (window as unknown as Harness).focused)).toEqual(["thread-0"]);
    // Same endpoint IDs but changed token value must also be unavailable.
    const wrongValue = structuredClone(data.document);
    (wrongValue.activeDraft.blocks[0] as NarrationBlockV2).tokens[1]!.value = "not-the-original";
    await setModel(wrongValue);
    expect(await page.getByRole("button", { name: "Go to target" }).count()).toBe(0);
    await page.getByRole("button", { name: "Back to all comments" }).click();
    expect(await page.getByRole("button", { name: "Orphaned comments (1)" }).count()).toBe(1);
    expect(await page.locator('[data-comment-thread="thread-0"]').innerText()).toContain("Original words");
    await setModel(data.document);
    expect(await page.getByRole("heading", { name: "Active (4)" }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Orphaned comments (1)" }).count()).toBe(0);
    await page.locator('[data-comment-thread="thread-0"]').click();
    expect(await page.getByRole("button", { name: "Go to target" }).count()).toBe(1);
    expect(await reply.inputValue()).toBe("keep this draft");
    expect(await page.evaluate(() => (window as unknown as Harness).focused)).toEqual(["thread-0", "thread-0"]);
  } finally { await browser.close(); }
}, 30_000);

it("#1278 names citations and production notes in colour, and offers no reply on a citation", async () => {
  const data = fixture();
  const view: CommentView = { ...data.view, threads: data.view.threads.map((thread, index) =>
    index === 0 ? { ...thread, type: "citation" } : index === 1 ? { ...thread, type: "productionNote" } : thread) };
  const stale: CommentView = { ...data.stale, threads: data.stale.threads.map(thread => thread.id === "thread-3" ? { ...thread, type: "citation" } : thread) };
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    const source = readFileSync(new URL("../browser/comments-panel.js", import.meta.url), "utf8");
    const model = readFileSync(new URL("../browser/comment-model.js", import.meta.url), "utf8");
    const css = readFileSync(new URL("../browser/comments-panel.css", import.meta.url), "utf8");
    await page.route("https://comments.test/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/comments-panel.js") await route.fulfill({ contentType: "text/javascript", body: source });
      else if (path === "/comment-model.js") await route.fulfill({ contentType: "text/javascript", body: model });
      else if (path === "/comments-panel.css") await route.fulfill({ contentType: "text/css", body: css });
      else await route.fulfill({ contentType: "text/html", body: '<link rel="stylesheet" href="/comments-panel.css"><main style="width:340px" id="root"></main><script type="module">import * as comments from "/comments-panel.js"; window.comments = comments;</script>' });
    });
    await page.goto("https://comments.test/");
    await page.waitForFunction(() => !!(window as unknown as Harness).comments);
    await page.evaluate(view => {
      const h = window as unknown as Harness;
      h.actions = [];
      h.panel = h.comments.mountCommentsPanel({ root: document.querySelector("#root")!, view, canComment: true, canEdit: true,
        labelForActor: actor => actor, labelForAnchor: () => "Target", focusTarget: () => {}, onAction: intent => h.actions.push(intent) });
    }, view);
    const item = (id: string) => page.locator(`[data-comment-thread="${id}"]`);
    const pill = (id: string) => item(id).locator("[data-comment-type]");
    const colours = (id: string) => pill(id).evaluate(node => { const style = getComputedStyle(node); return [style.color, style.backgroundColor, style.borderTopColor]; });
    expect(await pill("thread-0").innerText()).toBe("Citation");
    expect(await colours("thread-0")).toEqual(["rgb(53, 61, 110)", "rgb(230, 231, 240)", "rgb(86, 96, 154)"]);
    expect(await pill("thread-1").innerText()).toBe("Production note");
    expect(await colours("thread-1")).toEqual(["rgb(31, 90, 51)", "rgb(234, 245, 237)", "rgb(31, 90, 51)"]);
    expect(await pill("thread-2").count()).toBe(0);

    await item("thread-0").click();
    expect(await page.locator("#root [data-comment-type]").innerText()).toBe("Citation");
    expect(await page.locator("#root textarea").count()).toBe(0);
    expect(await page.getByText("Citations don’t take replies.", { exact: true }).count()).toBe(1);
    expect(await page.locator("[data-discussion-heading]").evaluate(node => node === document.activeElement)).toBe(true);
    // A refresh does not bring a reply box back, and an Editor can still resolve it.
    await page.evaluate(view => { (window as unknown as Harness).panel.update({ view }); }, { ...view, commentRevision: view.commentRevision + 1 });
    expect(await page.locator("#root textarea").count()).toBe(0);
    await page.getByRole("button", { name: "Resolve", exact: true }).click();
    expect(await page.evaluate(() => (window as unknown as Harness).actions)).toEqual([{ kind: "resolve", threadId: "thread-0" }]);
    await page.getByRole("button", { name: "Back to all comments" }).click();
    for (const id of ["thread-1", "thread-2"]) {
      await item(id).click();
      expect(await page.getByLabel("Reply").count()).toBe(1);
      expect(await page.getByText("Citations don’t take replies.").count()).toBe(0);
      await page.getByRole("button", { name: "Back to all comments" }).click();
    }
    await page.evaluate(view => { (window as unknown as Harness).panel.update({ view }); }, stale);
    await page.getByRole("button", { name: "Orphaned comments (1)" }).click();
    await item("thread-3").click();
    expect(await page.getByRole("button", { name: "Reattach…" }).count()).toBe(1);
  } finally { await browser.close(); }
}, 30_000);
