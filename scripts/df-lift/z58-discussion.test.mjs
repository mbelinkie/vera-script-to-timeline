// DF-58 (#1165): a saved discussion opened from the Comments list, in r36's
// discussion view (S03 Comment Discussion r32), with a real reply.
/* global structuredClone, Response */
import assert from "node:assert/strict";
import { test } from "node:test";
import { commentDestination, discussionView, openableThreads, replyRequest, discussionPictureRequest, initialDiscussionFocus, beginReattach, reattachRequest, reattachCards } from "../../packages/project-service-host/browser/next/z58-discussion-model.js";
import { commentPanelView } from "../../packages/project-service-host/browser/next/z45-comments-model.js";
import { renderDiscussion, paintDiscussionPicture } from "../../packages/project-service-host/browser/next/z58-discussion.js";
import { stateHook } from "./z58-discussion.measure-state.mjs";
import { canFocusReopen, restoredDiscussionFocus } from "../../packages/project-service-host/browser/next/98-z58-discussion.region.js";
import { postReply, readDiscussions } from "../../packages/project-service-host/browser/next/z58-discussion-state.js";

const projectId = "11111111-1111-4111-8111-111111111111";
const long = "When the harbor bell sounded at dusk the keeper climbed the long stair again to check the light.";
const blocks = [
  {id: "r1", type: "narration", text: "Saved words here", tokens: [{id: "w1", startOffset: 0, endOffset: 5, value: "Saved"}],
    primaryVisualSequence: {slots: [{kind: "content", id: "card1", payload: {payloadId: "p1", displayName: "Harbor"}}]}},
  {id: "r2", type: "narration", text: "[beat] " + long, tokens: []},
  {id: "r3", type: "narration", text: "", tokens: []},
];
const head = {projectId, revision: 4, digest: "sha256:" + "a".repeat(64),
  document: {projectId, schemaVersion: "script-document/v2", activeDraft: {blocks, supportingItems: []}}};
const msg = (id, body) => ({id, actorId: "actor-" + id, body, mentionActorIds: []});
const unattributed = (body, system = false) => ({system, body, authorLabel: "Unknown author"});
function thread(id, anchor, {resolved = false, status = "attached", tokens = [], quotedText = null, messages, history} = {}) {
  messages ??= [msg(id + "-m0", "Saved message " + id)];
  history ??= messages.map((_, index) => ({kind: index ? "reply" : "create", actorId: "actor"}));
  return {id, resolved, attachment: {anchor, status, tokens, quotedText}, messages, history};
}
const text = thread("text", {kind: "text", blockId: "r1", startTokenId: "w1", endTokenId: "w1"},
  {tokens: [{id: "w1", value: "Saved"}], quotedText: "Saved", messages: [msg("a", "First"), msg("b", "Second @someone")]});
const done = thread("done", {kind: "block", blockId: "r2"}, {resolved: true,
  messages: [msg("c", "Settled"), msg("d", "Later")],
  history: [{kind: "create", actorId: "x"}, {kind: "resolve", actorId: "x"}, {kind: "reopen", actorId: "y"},
    {kind: "reply", actorId: "y"}, {kind: "resolve", actorId: "y"}]});
const threads = [text, done,
  thread("empty-row", {kind: "block", blockId: "r3"}),
  thread("card", {kind: "card", blockId: "r1", cardId: "card1"}),
  thread("gap", {kind: "between_blocks", afterBlockId: "r1", beforeBlockId: "r2"}),
  thread("stale", {kind: "block", blockId: "r1"}, {status: "stale"}),
  thread("edited", {kind: "text", blockId: "r1", startTokenId: "w9", endTokenId: "w9"}, {tokens: [{id: "w9", value: "Gone"}], quotedText: "Gone"}),
  thread("deleted", {kind: "block", blockId: "gone"}, {resolved: true}),
];
const raw = {projectId, documentRevision: 4, commentRevision: 9, threads};

test("Z58 deliberate open focuses Reply except for an actionable empty resolved discussion", () => {
  const open = discussionView(raw, head, "text");
  const resolved = discussionView(raw, head, "done");
  const composer = "data-cmt-composer", reopen = "data-cmt-resolve";
  for (const [view, draft, canReopen, expected] of [
    [null, "", true, null],
    [open, "", true, composer],
    [open, "draft", true, composer],
    [resolved, "", true, reopen],
    [resolved, "  ", true, reopen],
    [resolved, "draft", true, composer],
    [resolved, "", false, composer],
    [resolved, "", undefined, composer],
    [{...resolved, creating: true}, "", true, composer],
  ]) assert.equal(initialDiscussionFocus(view, draft, canReopen), expected);
});

test("Z58 Reopen focus requires an actual enabled and wired control", () => {
  const status = (disabled, attrs) => ({disabled,
    getAttribute: key => attrs[key] ?? null, hasAttribute: key => key in attrs});
  assert.equal(canFocusReopen(null), false);
  assert.equal(canFocusReopen(status(false, {"aria-disabled": "false"})), true);
  assert.equal(canFocusReopen(status(true, {"aria-disabled": "false"})), false);
  assert.equal(canFocusReopen(status(false, {"aria-disabled": "true"})), false);
  assert.equal(canFocusReopen(status(false, {"data-z58-unwired": ""})), false);
});

test("Z58 ordinary rerender restores tracked controls without stealing external focus", () => {
  const body = {isConnected: true}, inside = {isConnected: true}, outside = {isConnected: true};
  const disconnected = {isConnected: false};
  const node = {contains: active => active === inside};
  for (const place of ["data-cmt-composer", "data-cmt-close", "data-cmt-resolve"]) {
    for (const active of [null, body, disconnected, inside]) {
      assert.equal(restoredDiscussionFocus(active, body, node, place), place);
    }
    assert.equal(restoredDiscussionFocus(outside, body, node, place), null);
  }
  for (const active of [null, body, disconnected, inside, outside]) {
    assert.equal(restoredDiscussionFocus(active, body, node, null), null);
  }
});

test("Z58 measurement preserves natural open and resolved focus, verifying rather than setting it", async () => {
  for (const state of ["open", "reply", "resolved"]) {
    const clicks = [];
    let active = state === "resolved" ? "[data-cmt-resolve]" : "[data-cmt-composer]";
    let draft = "";
    const locator = selector => ({
      locator, first: () => locator(selector),
      click: async () => {
        clicks.push(selector);
        if (selector === "[data-cmt-msgs]") active = null;
      },
      fill: async value => { draft = value; },
      waitFor: async () => {},
      innerText: async () => state === "resolved" ? "Reopen" : "Resolve",
      inputValue: async () => draft,
      evaluate: async fn => {
        const element = {ownerDocument: {}};
        element.ownerDocument.activeElement = active === selector ? element : null;
        return fn(element);
      },
    });
    const page = {locator};
    const plan = stateHook.plan({id: "s03.dfz-z58-discussion." + state});
    await plan.setup({page});
    assert.equal(clicks.includes("[data-cmt-msgs]"), state === "reply");
    await plan.verify({page});
    if (state !== "reply") {
      active = null;
      await assert.rejects(plan.verify({page}), /natural discussion focus/);
    }
  }
});

test("Z58 opens all validated saved thread kinds, including resolved orphans", () => {
  assert.deepEqual([...openableThreads(raw, head)], threads.map(thread => thread.id));
  assert.equal(discussionView(raw, head, "missing"), null);
  for (const invalid of [null, {...raw, projectId: "other"}, {...raw, documentRevision: 3},
    {...raw, threads: [text, text]}, {...raw, threads: [...threads, {...text, id: "duplicate-message"}]},
    {...raw, threads: [{...text, messages: []}]},
    {...raw, threads: [{...text, attachment: {...text.attachment, anchor: {kind: "card", blockId: "r1"}}}]}]) {
    assert.deepEqual([...openableThreads(invalid, head)], []);
    assert.equal(discussionView(invalid, head, "text"), null);
  }
});

test("Z58 uses exact saved card and gap targets and never substitutes a current row for lost context", () => {
  const card = discussionView(raw, head, "card");
  assert.equal(card.kindLabel, "Visual · Harbor");
  assert.equal(card.context, "Visual · Harbor");
  assert.deepEqual(card.entries, [unattributed("Saved message card")]);
  assert.equal(card.location, undefined);
  const gap = discussionView(raw, head, "gap");
  assert.equal(gap.contextLines[0].text, "End of “Saved words here”");
  assert.equal(gap.contextLines[2].text, "Start of “When the harbor bell sounded…”");
  assert.equal(gap.location, undefined);
  const edited = discussionView(raw, head, "edited");
  assert.equal(edited.context, "“Gone”");
  assert.equal(edited.statusLabel, "Orphaned");
  assert.equal(edited.location.reason, "Words edited");
  assert.equal(edited.location.rowState, "active");
  const deleted = discussionView(raw, head, "deleted");
  assert.equal(deleted.resolved, true);
  assert.equal(deleted.statusLabel, "Resolved");
  assert.equal(deleted.location.reason, "Row deleted");
  assert.equal(deleted.context, "");
  assert.deepEqual(deleted.entries, [unattributed("Saved message deleted")]);
  assert.equal(discussionView(raw, head, "stale").location.rowState, "active");
  const extra = [
    thread("missing-card", {kind: "card", blockId: "r1", cardId: "absent"}),
    thread("moved-gap", {kind: "between_blocks", afterBlockId: "r1", beforeBlockId: "r3"}),
    thread("stashed", {kind: "block", blockId: "stash"}, {status: "stale"}),
    thread("stale-card", {kind: "card", blockId: "r1", cardId: "card1"}, {status: "stale"}),
  ];
  const nextHead = {...head, document: {...head.document, stash: [{rows: [{id: "stash", text: "Original row"}]}]}};
  const next = {...raw, threads: extra};
  assert.equal(discussionView(next, nextHead, "missing-card").location.reason, "Visual removed");
  assert.equal(discussionView(next, nextHead, "moved-gap").location.reason, "Rows moved apart");
  assert.equal(discussionView(next, nextHead, "stashed").location.rowState, "stash");
  assert.equal(discussionView(next, nextHead, "stale-card").context, "", "a stale card is not the current visual");
});

test("original navigation uses stable exact identities and the current authorized projection without writing", () => {
  const stale = thread("parked", {kind: "block", blockId: "saved-stash"}, {status: "stale", resolved: true});
  const saved = structuredClone(head);
  saved.document.activeDraft.blocks.push({...blocks[0], id: "same-text"});
  saved.document.stash = [{id: "bundle", rows: [{id: "saved-stash", text: blocks[0].text},
    {id: "other-stash", text: blocks[0].text}]}];
  const view = {...raw, threads: [...threads, stale]};
  const before = structuredClone({saved, view});
  const destination = (id, role = "editor", v = view, h = saved) => commentDestination(v, h, id, role);
  for (const role of ["editor", "producer", "viewer", "researcher"]) {
    assert.deepEqual(destination("edited", role), {kind: "row", rowId: "r1", projectId, documentRevision: 4, threadId: "edited"});
  }
  for (const role of ["editor", "producer"]) {
    assert.deepEqual(destination("parked", role), {kind: "stash", rowId: "saved-stash", projectId, documentRevision: 4, threadId: "parked"});
  }
  for (const role of ["viewer", "researcher", "unknown"]) assert.equal(destination("parked", role), null);
  assert.equal(destination("edited", "unknown"), null);
  for (const id of ["missing", "deleted", "text"]) assert.equal(destination(id), null);
  for (const bad of [{...view, waiting: true}, {...view, documentRevision: 3}, {...view, projectId: "elsewhere"},
    {...view, threads: [...view.threads, stale]}]) assert.equal(destination("parked", "editor", bad), null);
  assert.deepEqual({saved, view}, before);
  for (const bad of [
    h => h.document.stash[0].rows.push(h.document.stash[0].rows[0]),
    h => h.document.activeDraft.blocks.push({id: "saved-stash", type: "narration", text: "same", tokens: []}),
    h => h.document.stash[0].rows = h.document.stash[0].rows.filter(row => row.id !== "saved-stash"),
    h => h.document.stashOutline = [],
  ]) {
    const copy = structuredClone(saved); bad(copy);
    assert.equal(destination("parked", "editor", view, copy), null);
  }
  const duplicate = structuredClone(saved);
  duplicate.document.activeDraft.blocks.push(duplicate.document.activeDraft.blocks[0]);
  assert.equal(destination("edited", "viewer", view, duplicate), null);
  const parked = discussionView(view, saved, "parked");
  for (const viewport of ["1280x800", "1024x768"]) {
    assert.deepEqual(find(renderDiscussion(doc, viewport, parked), "data-cmt-act").map(n => n.getAttribute("data-cmt-act")), ["show-stash"]);
    assert.equal(find(renderDiscussion(doc, viewport, parked, "", {stashNavigation: false}), "data-cmt-act").length, 0);
  }
});

test("Z58 shows a discussion in r36's words from the saved thread only", () => {
  const original = structuredClone(raw);
  assert.deepEqual(discussionView(raw, head, "text"), {
    id: "text", aria: "Discussion · Words in “Saved words here”", kindLabel: "Words in “Saved words here”",
    resolved: false, statusLabel: "", context: "“Saved”",
    entries: [unattributed("First"), unattributed("Second @someone")],
    placeholder: "Reply…", resolveLabel: "Resolve",
  });
  // A whole row quotes its first fourteen words (r36 cmPanel); stage directions are not words.
  const resolved = discussionView(raw, head, "done");
  // The kind line is the Comments list's own target for the thread (Z45).
  const listed = commentPanelView(raw, head).groups.flatMap(group => group.items).find(item => item.id === "done");
  assert.equal(resolved.kindLabel, listed.target);
  assert.equal(resolved.aria, "Discussion · " + listed.target);
  assert.equal(resolved.context, "“When the harbor bell sounded at dusk the keeper climbed the long stair again…”");
  assert.equal(resolved.resolved, true);
  assert.equal(resolved.statusLabel, "Resolved by Unknown author");
  assert.equal(resolved.resolveLabel, "Reopen");
  // Resolve and reopen are system lines in the order they happened (r36 cmResolve).
  assert.deepEqual(resolved.entries, [unattributed("Settled"), unattributed("Resolved.", true),
    unattributed("Reopened.", true), unattributed("Later"), unattributed("Resolved.", true)]);
  assert.equal(discussionView(raw, head, "empty-row").context, "Empty row");
  // History that does not account for every message falls back to the messages alone.
  const odd = {...raw, threads: [{...text, history: [{kind: "create", actorId: "x"}]}]};
  assert.deepEqual(discussionView(odd, head, "text").entries, [unattributed("First"), unattributed("Second @someone")]);
  assert.deepEqual(raw, original);
  assert.doesNotMatch(JSON.stringify(discussionView(raw, head, "text")), /actor/);
});

function attributedThread() {
  const at = minute => new Date(2026, 11, 15, 9, minute).toISOString();
  return {...done, messages: [
    {...msg("a1", "Same"), actorId: "opaque", authorLabel: "  dana  ", timeLabel: "Tue 09:02"},
    {...msg("a2", "Same"), actorId: "opaque", authorLabel: "Jonah", timeLabel: null},
    {...msg("a3", "Same"), authorLabel: 17, timeLabel: " Thu 09:10 "},
    {...msg("a4", "Same"), authorLabel: "actor-a4", timeLabel: {}},
  ], history: [
    {kind: "create", actorId: "not-a-label"}, {kind: "resolve", actorId: "not-a-label", authorLabel: "dana", actedAt: at(10)},
    {kind: "reopen", actorId: "not-a-label", actedAt: at(15)}, {kind: "reply", actorId: "not-a-label"},
    {kind: "reply", actorId: "not-a-label"}, {kind: "reply", actorId: "not-a-label"},
    {kind: "resolve", actorId: "not-a-label", authorLabel: "mira", actedAt: at(20)},
  ]};
}

test("Z58 keeps optional attribution on the exact message, including history fallback", t => {
  t.mock.timers.enable({apis: ["Date"], now: new Date(2026, 11, 15, 9, 20)});
  const thread = attributedThread();
  const view = {...raw, threads: [thread, text]};
  const before = structuredClone(view);
  const people = [
    {system: false, body: "Same", authorLabel: "@dana", timeLabel: "Tue 09:02"},
    {system: false, body: "Same", authorLabel: "@Jonah"},
    {...unattributed("Same"), timeLabel: "Thu 09:10"},
    unattributed("Same"),
  ];
  assert.deepEqual(discussionView(view, head, "done").entries, [
    people[0], {system: true, body: "Resolved.", authorLabel: "@dana", timeLabel: "Tue 09:10"},
    {...unattributed("Reopened.", true), timeLabel: "Tue 09:15"}, ...people.slice(1),
    {system: true, body: "Resolved.", authorLabel: "@mira", timeLabel: "Just now"},
  ]);
  assert.deepEqual(discussionView(view, head, "text").entries, discussionView(raw, head, "text").entries);
  for (const history of [undefined, thread.history.slice(0, 3), [...thread.history, {kind: "reply", actorId: "extra"}]]) {
    assert.deepEqual(discussionView({...view, threads: [{...thread, history}]}, head, "done").entries, people);
  }
  assert.deepEqual(discussionView({...view, threads: [{...thread, messages: [...thread.messages].reverse()}]}, head, "done")
    .entries.filter(entry => !entry.system), [...people].reverse());
  assert.deepEqual(view, before);
});

test("Z58 builds an exact reply operation against the saved comment revision, or none", () => {
  let n = 0;
  const id = () => ["00000000-0000-4000-8000-00000000000" + n++][0];
  assert.deepEqual(replyRequest(raw, "text", "  Agreed.\n", id), {
    expectedCommentRevision: 9, clientMutationId: "00000000-0000-4000-8000-000000000000",
    operation: {kind: "reply", threadId: "text", messageId: "00000000-0000-4000-8000-000000000001", body: "Agreed.", mentionActorIds: []},
  });
  assert.equal(replyRequest(raw, "text", "   ", id), null, "an empty draft posts nothing");
  assert.equal(replyRequest(raw, "missing", "Hi", id), null);
  assert.equal(replyRequest(null, "text", "Hi", id), null);
  assert.equal(replyRequest(raw, "text", "x".repeat(20001), id), null, "longer than the service accepts");
});

async function conflictingReply(readback) {
  const posts = [];
  const ids = ["mutation", "reply"];
  const request = async (_path, options) => {
    if (options.method === "GET") return Response.json(readback);
    posts.push(JSON.parse(options.body));
    return Response.json({error: "version_conflict", currentCommentRevision: 10}, {status: 409});
  };
  const result = await postReply({head, commentDiscussions: {view: raw}}, "text", "Mine",
    {request, makeId: () => ids.shift()});
  return {posts, result};
}

test("Z58 recognizes a committed reply by message ID after a 409 without sending it again", async () => {
  const saved = {...text, messages: [...text.messages, msg("reply", "Mine")]};
  const {posts, result} = await conflictingReply({...raw, commentRevision: 10, threads: [saved]});
  assert.equal(result.posted, true);
  assert.equal(posts.length, 1);
  assert.deepEqual(result.view.threads[0].messages, saved.messages);
});

test("Z58 leaves a failed reply in place when the readback cannot safely refresh its discussion", async () => {
  for (const view of [raw, null, {...raw, commentRevision: 10, documentRevision: 3},
    {...raw, commentRevision: 10, threads: [done]}]) {
    const {posts, result} = await conflictingReply(view);
    assert.equal(posts.length, 1);
    assert.equal(result.posted, false);
    assert.equal(result.view, undefined, "keep the original composer available");
  }
});

test("Z58 sends a reply once more after a newer script save, which a reply does not depend on (#1075)", async () => {
  const {posts} = await conflictingReply({...raw, commentRevision: 10, documentRevision: 5});
  assert.deepEqual(posts.map(post => post.expectedCommentRevision), [9, 10]);
  assert.equal(new Set(posts.map(post => post.clientMutationId)).size, 1);
});

for (const [reason, readback] of [
  ["failed GET", null], ["old revision", raw], ["different document", {...raw, commentRevision: 10, documentRevision: 5}],
  ["missing message", {...raw, commentRevision: 10}], ["missing thread", {...raw, commentRevision: 10, threads: [done]}],
]) {
  test("Z58 retains a receipt-backed reply after readback trouble: " + reason, async () => {
    const ids = ["mutation", "reply"];
    const request = async (_path, options) => {
      if (options.method === "POST") return Response.json({projectId, clientMutationId: "mutation", commentRevision: 10});
      if (!readback) throw new Error("offline");
      return Response.json(readback);
    };
    const result = await postReply({head, commentDiscussions: {view: raw}}, "text", " Mine ",
      {request, makeId: () => ids.shift()});
    assert.equal(result.posted, true);
    assert.deepEqual(result.discussions?.confirmed, [{threadId: "text", messageId: "reply", body: "Mine"}]);
    assert.equal(result.discussions.view, raw, "only the last verified view supplies anchors and history");
  });
}

test("Z58 uses the confirmed revision until a safe read includes both saved replies", async () => {
  const ids = ["mutation-1", "first", "mutation-2", "second"];
  const saved = {head, commentDiscussions: {view: raw}};
  const requests = [];
  const messages = [...text.messages, msg("first", "Same"), msg("second", "Same")];
  const request = async (_path, options) => {
    if (options.method === "POST") {
      const input = JSON.parse(options.body);
      requests.push(input);
      return Response.json({projectId, clientMutationId: input.clientMutationId, commentRevision: 9 + requests.length});
    }
    if (requests.length === 1) return new Response(null, {status: 503});
    return Response.json({...raw, commentRevision: 11, threads: [{...text, messages}]});
  };
  const post = () => postReply(saved, "text", "Same", {request, makeId: () => ids.shift()});
  saved.commentDiscussions = (await post()).discussions;
  const result = await post();
  assert.deepEqual(requests.map(input => input.expectedCommentRevision), [9, 10]);
  assert.deepEqual(requests.map(input => input.operation.messageId), ["first", "second"]);
  assert.equal(result.posted, true);
  assert.equal(result.discussions.confirmed, undefined);
  assert.deepEqual(result.view.threads[0].messages, messages);
});

test("Z58 never displays a reply on an unrelated receipt and an unavailable read", async () => {
  const request = async (_path, options) => options.method === "POST" ?
    Response.json({projectId, clientMutationId: "unrelated", commentRevision: 10}) : new Response(null, {status: 503});
  const result = await postReply({head, commentDiscussions: {view: raw}}, "text", "Mine", {request});
  assert.equal(result.posted, false);
  assert.equal(result.discussions, undefined);
});

function fakeNode(tag) {
  return {tag, attrs: {}, children: [], textContent: "", parent: null, value: "", style: {},
    setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; },
    hasAttribute(k) { return k in this.attrs; }, removeAttribute(k) { delete this.attrs[k]; },
    append(...nodes) { for (const n of nodes) n.parent = this; this.children.push(...nodes); },
    prepend(...nodes) { for (const n of nodes) n.parent = this; this.children.unshift(...nodes); },
    get firstElementChild() { return this.children.find(n => n.tag) ?? null; }};
}
const walk = n => [n, ...(n.children ?? []).flatMap(walk)];
const doc = {createTextNode: text => ({textContent: text}), createElementNS: (_ns, tag) => fakeNode(tag), createElement: fakeNode};
const words = root => walk(root).filter(n => !n.tag).map(n => n.textContent);
const find = (root, attr) => walk(root).filter(n => n.attrs && attr in n.attrs);

test("Z58 renders the saved reattachment events in order with optional metadata and truthful legacy wording", () => {
  const history = [
    {kind: "create"}, {kind: "reattach", actorId: "opaque-user"},
    {kind: "reply"}, {kind: "reattach", targetLabel: "“Removed card”", authorLabel: "Dana"},
    {kind: "reattach_history"}, {kind: "reattach_history"},
  ];
  const view = discussionView({...raw, threads: [{...text, history}]}, head, "text");
  for (const viewport of ["1280x800", "1024x768"]) {
    const panel = renderDiscussion(doc, viewport, view, "");
    const timeline = find(panel, "data-cmt-msgs")[0];
    assert.deepEqual(timeline.children.map(words), [
      ["Unknown author", "First"], ["Reattached."], ["Unknown author", "Second @someone"], ["@Dana", "Reattached to “Removed card”."],
    ]);
  }
});

test("Z58 renders the lifted parts with real data at both sizes", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    const open = renderDiscussion(doc, viewport, discussionView(raw, head, "text"), "");
    assert.equal(open.attrs["data-df-lift"], "z58-panel-open");
    assert.equal(open.attrs["data-df-variant"], viewport);
    assert.equal(open.attrs["aria-label"], "Discussion · Words in “Saved words here”");
    assert.equal(open.attrs["data-cmt-panel"], "text");
    assert.deepEqual(words(open), ["‹ All comments", "Words in “Saved words here”", "“Saved”",
      "Unknown author", "First", "Unknown author", "Second @someone",
      "Post", "Resolve", "⌘↵ posts · Esc closes and keeps your draft"]);
    assert.equal(find(open, "data-cmt-discard").length, 0);
    assert.equal(find(open, "data-cmt-post")[0].attrs["aria-disabled"], "true");
    const [composer] = find(open, "data-cmt-composer");
    assert.equal(composer.attrs.disabled, undefined, "the composer takes typing");
    assert.equal(composer.attrs.placeholder, "Reply…");
    assert.equal(find(open, "data-cmt-status").length, 0);

    const typed = renderDiscussion(doc, viewport, discussionView(raw, head, "text"), "Agreed.");
    assert.equal(find(typed, "data-cmt-post")[0].attrs["aria-disabled"], "false");
    assert.deepEqual(find(typed, "data-cmt-discard").map(n => words(n)[0]), ["Discard draft"]);
    assert.equal(find(typed, "data-cmt-composer")[0].value, "Agreed.");

    const resolved = renderDiscussion(doc, viewport, discussionView(raw, head, "done"), "");
    assert.equal(resolved.attrs["data-df-lift"], "z58-panel-resolved");
    assert.deepEqual(find(resolved, "data-cmt-status").map(n => [n.attrs["data-cmt-status"], words(n)[0]]),
      [["res", "Resolved by Unknown author"]]);
    const system = walk(resolved).filter(n => n.attrs?.["data-df-lift"] === "z58-message-system");
    assert.deepEqual(system.map(n => words(n)), [
      ["Unknown author", "Resolved."], ["Unknown author", "Reopened."], ["Unknown author", "Resolved."],
    ]);
    assert.deepEqual(find(resolved, "data-cmt-resolve").map(n => words(n)[0]), ["Reopen"]);
    // Resolving and reopening are not wired yet: as designed, with the note on hover or focus.
    assert.ok(find(resolved, "data-cmt-resolve").every(n => "data-z58-unwired" in n.attrs));
    const draftResolved = renderDiscussion(doc, viewport, discussionView(raw, head, "done"), "More");
    assert.deepEqual(find(draftResolved, "data-cmt-resolve").map(n => words(n)[0]), ["Reopen"]);
    for (const button of walk(typed).filter(n => n.tag === "button")) {
      assert.equal(button.attrs.type, "button");
      assert.ok(Object.keys(button.attrs).every(k => !/^on|^href$|^formaction$/u.test(k)));
    }
  }
});

test("Z58 renders saved attribution, status times and the last resolver in the lifted slots at both sizes", t => {
  t.mock.timers.enable({apis: ["Date"], now: new Date(2026, 11, 15, 9, 20)});
  const thread = attributedThread();
  thread.messages[1].authorLabel = "<img src=x onerror=alert(1)>";
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const [resolved, draft] of [[false, ""], [false, "A reply"], [true, ""]]) {
      const saved = {...thread, resolved, history: resolved ? thread.history : thread.history.slice(0, -1)};
      const view = discussionView({...raw, threads: [saved]}, head, "done");
      // The receipt-only entry is intentionally body-only until a verified read.
      view.entries.push({system: false, body: "Same"});
      const root = renderDiscussion(doc, viewport, view, draft);
      const people = walk(root).filter(n => n.attrs?.["data-df-lift"] === "z58-message-person");
      assert.deepEqual(people.map(words), [["@dana", "Tue 09:02", "Same"],
        ["@<img src=x onerror=alert(1)>", "Same"], ["Unknown author", "Thu 09:10", "Same"], ["Unknown author", "Same"], ["Same"]]);
      assert.deepEqual(people.map(n => n.children.map(child => child.attrs["data-df-node"])),
        [["0.0", "0.1"], ["0.0", "0.1"], ["0.0", "0.1"], ["0.0", "0.1"], ["0.1"]]);
      assert.deepEqual(people.slice(0, 3).map(n => n.children[0].children.map(child => child.attrs["data-df-node"])),
        [["0.0.0", "0.0.1"], ["0.0.0"], ["0.0.0", "0.0.1"]]);
      assert.ok(!walk(root).some(n => n.tag === "img" || Object.keys(n.attrs ?? {}).some(key => /^on/u.test(key))));
      const system = walk(root).filter(n => n.attrs?.["data-df-lift"] === "z58-message-system");
      const before = [["@dana", "Tue 09:10", "Resolved."], ["Unknown author", "Tue 09:15", "Reopened."]];
      assert.deepEqual(system.map(words), resolved ? [...before, ["@mira", "Just now", "Resolved."]] : before);
      assert.deepEqual(find(root, "data-cmt-status").map(words), resolved ? [["Resolved by @mira · Just now"]] : []);
    }
  }
});

test("Z58 renders card, gap and orphan context without inventing saved content", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    const card = renderDiscussion(doc, viewport, discussionView(raw, head, "card"));
    assert.ok(words(card).includes("Visual · Harbor"));
    const gap = renderDiscussion(doc, viewport, discussionView(raw, head, "gap"));
    assert.ok(words(gap).includes("End of “Saved words here”"));
    assert.ok(words(gap).includes("Start of “When the harbor bell sounded…”"));
    const orphan = renderDiscussion(doc, viewport, discussionView(raw, head, "edited"), "Draft", {canReattach:true});
    assert.deepEqual(find(orphan, "data-cmt-status").map(n => words(n)[0]), ["Orphaned"]);
    assert.ok(words(orphan).includes("Saved context"));
    assert.ok(words(orphan).includes("“Gone”"));
    assert.ok(words(orphan).includes("Not attached to the script"));
    assert.ok(words(orphan).includes("The selected words were edited, so the discussion isn’t attached to anything."));
    assert.deepEqual(find(orphan, "data-cmt-act").map(n => n.hasAttribute("data-z58-unwired")), [false, false]);
    assert.deepEqual(find(orphan, "data-cmt-act").map(n => n.getAttribute("data-cmt-act")), ["show-row", "reattach"]);
    assert.equal(find(orphan, "data-cmt-composer")[0].value, "Draft");
    const deleted = renderDiscussion(doc, viewport, discussionView(raw, head, "deleted"));
    assert.ok(words(deleted).includes("No longer in the script"));
    assert.equal(find(deleted, "data-cmt-echo").length, 0);
    assert.equal(find(deleted, "data-cmt-act").length, 0);
  }
});

test("Z58 reads only validated account discussions", async () => {
  const get = async () => Response.json(raw);
  assert.deepEqual([...(await readDiscussions(get, head, "account", new Map())).openable], threads.map(t => t.id));
  assert.equal(await readDiscussions(async () => Response.json({...raw, threads: [{...text, messages: []}]}), head, "account", new Map()), null);
  assert.equal(await readDiscussions(() => assert.fail("local read"), head, "local", new Map()), null);
});

test("Z58 card context requests only the exact supported saved occurrence", () => {
  const pin = {researchProjectId: "rp", clipId: "clip", clipVersion: 2};
  const binding = {clipId: "clip", clipVersion: 2, mediaReferenceId: "media", loggedStartFrame: 0, loggedEndFrame: 100};
  const payload = id => ({kind: "visual", pictureKind: "clip", payloadId: id, displayName: "Saved clip",
    source: {kind: "media_reference", mediaReferenceId: "media"}, researchClip: pin, frameBinding: binding,
    selectedSourceRange: {startFrame: 12, durationFrames: 9}});
  const h = {...head, document: {...head.document, activeDraft: {blocks: [
    {...blocks[0], primaryVisualSequence: {slots: [{kind: "content", id: "card1", boundaryBefore: {kind: "row_start"}, payload: payload("p1")}]},
      unattachedVisuals: [{slotId: "waiting", payload: payload("p2")}]},
    {id: "standalone", type: "visual_only", payload: payload("p3"), researchClip: pin, frameBinding: binding,
      visualOnlyTiming: {selectedSourceRange: {startFrame: 30, durationFrames: 5}},
      additionalVisuals: [{payload: payload("extra"), researchClip: pin, frameBinding: binding,
        visualOnlyTiming: {selectedSourceRange: {startFrame: 31, durationFrames: 5}}}]}
  ]}}};
  const request = (blockId, cardId, status = "attached") => {
    const t = thread("clip-thread", {kind: "card", blockId, cardId}, {status});
    return discussionPictureRequest(discussionView({...raw, threads: [t]}, h, t.id), h);
  };
  const expected = {timelineProjectId: projectId, expectedRevision: 4, expectedDigest: head.digest,
    expectedRowEditRevision: 0, action: "frame"};
  assert.deepEqual(request("r1", "card1"), {...expected, payloadId: "p1", frame: 12});
  assert.deepEqual(request("r1", "waiting"), {...expected, payloadId: "p2", frame: 12});
  assert.deepEqual(request("standalone", "p3"), {...expected, clipRowId: "standalone", frame: 30});
  assert.equal(request("standalone", "extra"), null);
  assert.equal(request("r1", "p1"), null);
  assert.equal(request("standalone", "card1"), null);
  assert.equal(request("r1", "card1", "stale"), null);
  assert.equal(discussionPictureRequest(discussionView(raw, head, "gap"), head), null);
});

test("Z58 paints only a validated image data URL in attached card context", () => {
  for (const viewport of ["1280x800", "1024x768"]) {
    const card = renderDiscussion(doc, viewport, discussionView(raw, head, "card"));
    const image = "data:image/png;base64,YQ==";
    for (const invalid of [null, "https://example.invalid/picture.png", "data:image/svg+xml;base64,YQ=="]) {
      assert.equal(paintDiscussionPicture(doc, card, invalid), false);
    }
    assert.equal(paintDiscussionPicture(doc, card, image), true);
    assert.equal(find(card, "data-z58-thumb").length, 1);
    assert.equal(paintDiscussionPicture(doc, card, image), false);
    for (const id of ["text", "gap", "edited", "deleted"]) {
      assert.equal(paintDiscussionPicture(doc, renderDiscussion(doc, viewport, discussionView(raw, head, id)), image), false);
    }
  }
});

test("reattach freezes the old CAS and selected evidence, refuses waiting, changed and cancelled intents", () => {
  const intent = beginReattach(raw, head, "edited");
  assert.ok(intent);
  const anchor = {kind:"text",blockId:"r1",startTokenId:"w1",endTokenId:"w1"};
  const capture = {projectId,documentRevision:4,liveSequence:7,anchor,
    liveText:{quote:"Saved",startRelative:"abc",endRelative:"def",characterDigest:"a".repeat(64)}};
  const request = reattachRequest(intent, raw, head, capture, () => "repair");
  assert.deepEqual(request.operation.anchorCapture, capture);
  assert.equal(request.expectedCommentRevision, 9);
  capture.liveText.quote = "modified";
  assert.equal(request.operation.anchorCapture.liveText.quote, "Saved");
  assert.equal(reattachRequest(null, raw, head, capture), null);
  assert.equal(reattachRequest(intent, {...raw,waiting:true}, head, capture), null);
  assert.equal(reattachRequest(intent, {...raw,commentRevision:10}, head, capture), null);
  assert.equal(beginReattach(raw, head, "deleted"), null);
  assert.equal(beginReattach(raw, head, "text"), null);
  const card = reattachCards(head)[0];
  assert.deepEqual(card.anchor, {kind:"card",blockId:"r1",cardId:"card1"});
  const cardIntent = {...intent, mode:"card"};
  const cardCapture = {projectId,documentRevision:4,liveSequence:7,anchor:card.anchor};
  assert.deepEqual(reattachRequest(cardIntent, raw, head, cardCapture, () => "repair").operation.anchor, card.anchor);
  assert.equal(reattachRequest(cardIntent, raw, head, {...cardCapture,anchor:{...card.anchor,cardId:"p1"}}), null);
  for (const viewport of ["1280x800","1024x768"]) {
    const root = renderDiscussion(doc, viewport, discussionView(raw,head,"edited"), "kept",
      {canReattach:true,reattach:{...cardIntent,capture:cardCapture,preview:card.label},cards:[card]});
    assert.equal(find(root,"data-cmt-reat").length,1);
    assert.equal(find(root,"data-cmt-reat-opt").length,1);
    assert.ok(words(root).includes("Selected: " + card.label));
    assert.equal(find(root,"data-cmt-act").find(n=>n.getAttribute("data-cmt-act")==="attach").getAttribute("aria-disabled"),"false");
    assert.equal(find(renderDiscussion(doc,viewport,discussionView(raw,head,"edited"),"",{canReattach:false}),"data-cmt-reat").length,0);
  }
});
