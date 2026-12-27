import assert from "node:assert/strict";
import { test } from "node:test";
// These tests fake setTimeout, and share one process with every other pure test. Node keeps the fake
// for good in a timers module that is first loaded meanwhile, so load the real ones before that.
import "node:timers";
import "node:timers/promises";
import { adoptComments, REFRESH_MS, refreshComments } from "../../packages/project-service-host/browser/next/comment-refresh.js";
import { discussionWork, projectComments, saveEdit } from "../../packages/project-service-host/browser/next/z58-discussion-state.js";

import { warnForUnsentComments } from "../../packages/project-service-host/browser/next/comment-work.js";

const projectId = "11111111-1111-4111-8111-111111111111", me = "me";
const head = {projectId, revision: 4, document: {projectId, schemaVersion: "script-document/v2",
  activeDraft: {blocks: [{id: "row", type: "narration", text: "hello", tokens: []}], supportingItems: []}}};
const thread = (id, body, extra = {}) => ({id, type: "ordinary", resolved: false, history: [{kind: "create", actorId: me}],
  attachment: {anchor: {kind: "block", blockId: "row"}, status: "attached", tokens: [], quotedText: null},
  messages: [{id: id + "-m", actorId: me, body, mentionActorIds: [], ...extra}]});
const view = (commentRevision, threads, documentRevision = 4) => ({projectId, documentRevision, commentRevision, threads});
const savedAt = first => {
  const saved = {head};
  return Object.assign(saved, {commentDiscussions: projectComments(first, saved).discussions});
};
const bodies = saved => saved.commentDiscussions.view.threads.map(item => item.messages[0].body);

test("only a newer read is taken, and only a visible change redraws", () => {
  const saved = savedAt(view(5, [thread("a", "One")]));
  assert.equal(adoptComments(saved, view(5, [thread("a", "Same revision")])), false);
  assert.equal(adoptComments(saved, view(4, [thread("a", "Older")])), false);
  assert.equal(adoptComments(saved, null), false);
  assert.equal(adoptComments(saved, {...view(9, []), projectId: "other"}), false);
  assert.deepEqual(bodies(saved), ["One"]);
  assert.equal(adoptComments(saved, view(6, [thread("a", "One")])), false);
  assert.equal(saved.commentDiscussions.view.commentRevision, 6, "the next change is based on the newest revision");
  assert.equal(adoptComments(saved, view(7, [thread("a", "Two")])), true);
  assert.deepEqual(bodies(saved), ["Two"]);
});

test("a page showing an older script still takes edits and removals, keeps places and waits for new threads", () => {
  const saved = savedAt(view(5, [thread("a", "One"), thread("b", "Private")]));
  const moved = thread("a", "Edited");
  moved.attachment = {...moved.attachment, status: "stale"};
  assert.equal(adoptComments(saved, view(9, [moved, thread("new", "Later")], 6)), true);
  assert.deepEqual(bodies(saved), ["Edited"]);
  assert.equal(saved.commentDiscussions.view.documentRevision, 4);
  assert.equal(saved.commentDiscussions.view.threads[0].attachment.status, "attached");
  assert.doesNotMatch(JSON.stringify(saved), /Private|Later/u);
});

function editing(replies) {
  const saved = savedAt(view(5, [thread("a", "One")])), sent = [];
  let current = view(5, [thread("a", "One")]);
  saved.commentAccount = {active: true, projectId, read: async () => current, async own(input) {
    sent.push(input);
    const next = replies.shift()(input);
    if (next.view) current = next.view;
    if (next.error) throw next.error;
    return {projectId, clientMutationId: input.clientMutationId, commentRevision: input.expectedCommentRevision + 1, digest: "sha256:" + "a".repeat(64), duplicateDelivery: false};
  }};
  return {saved, sent};
}
const failure = (status, body) => ({error: Object.assign(Error("no"), {status, body})});

test("an edit that loses the race is sent once more with the same identity; a lost receipt keeps the exact request", async () => {
  const race = editing([() => ({...failure(409, {error: "version_conflict", currentCommentRevision: 6}), view: view(6, [thread("a", "One"), thread("b", "Other")])}),
    input => ({view: view(7, [thread("a", input.operation.body), thread("b", "Other")])})]);
  assert.equal((await saveEdit(race.saved, {threadId: "a", messageId: "a-m", text: " Two "})).saved, true);
  assert.deepEqual(race.sent.map(input => [input.expectedCommentRevision, input.operation.body]), [[5, "Two"], [6, "Two"]]);
  assert.equal(race.sent[0].clientMutationId, race.sent[1].clientMutationId);
  const lost = editing([() => ({error: TypeError("network")}), input => ({view: view(6, [thread("a", input.operation.body)])})]);
  const first = await saveEdit(lost.saved, {threadId: "a", messageId: "a-m", text: "Two"});
  assert.equal(first.saved, false);
  assert.equal((await saveEdit(lost.saved, {threadId: "a", messageId: "a-m", text: "Two", retry: first.retry})).saved, true);
  assert.deepEqual(lost.sent[1], lost.sent[0]);
  const gone = editing([() => ({...failure(409, {error: "version_conflict", currentCommentRevision: 6}), view: view(6, [thread("b", "Other")])})]);
  assert.equal((await saveEdit(gone.saved, {threadId: "a", messageId: "a-m", text: "Two"})).saved, false);
  assert.equal(gone.sent.length, 1, "a message that is gone is not written again");
});

test("with another tab showing, only the count and the marked words follow, never the words of a comment", () => {
  const saved = {head, commentView: view(5, []), commentPanelView: null};
  assert.equal(adoptComments(saved, view(6, [thread("a", "Private words"), {...thread("b", "Settled"), resolved: true}])), true);
  assert.deepEqual(saved.commentPanelView.groups.map(group => [group.key, group.count]), [["active", 1], ["res", 1]]);
  assert.doesNotMatch(JSON.stringify(saved), /Private words|Settled/u);
  // The page's saved project stays plain data.
  assert.deepEqual(JSON.parse(JSON.stringify(saved.commentPanelView)), saved.commentPanelView);
});

test("what someone has written belongs to the signed-in page, not to one drawing of it", () => {
  const account = {}, first = discussionWork(account);
  first.drafts.set("a", {text: "Half a reply"});
  first.editing = {threadId: "a", messageId: "a-m", text: "Half an edit", status: "failed"};
  assert.equal(discussionWork(account), first);
  assert.equal(discussionWork({}).drafts.size, 0);
  assert.notEqual(discussionWork(null), discussionWork(null));
});

test("ordinary unload warns for unsent comment work, without exposing another account or project", () => {
  const account = {actorId: me, projectId}, otherAccount = {actorId: "other", projectId},
    otherProject = {actorId: me, projectId: "other"};
  const work = discussionWork(account);
  const warns = who => {
    const event = {prevented: false, returnValue: true, preventDefault() { this.prevented = true; }};
    warnForUnsentComments(event, who, view(5, [thread("a", "One")]));
    assert.equal(event.returnValue, event.prevented ? "" : true);
    return event.prevented;
  };
  assert.equal(warns(account), false);
  work.drafts.set("new", {text: "Private unsent note"});
  assert.equal(warns(account), true);
  assert.equal(warns(otherAccount), false);
  assert.equal(warns(otherProject), false);
  assert.equal(warns(null), false);
  work.drafts.clear();
  work.drafts.set("new", {text: "  "});
  assert.equal(warns(account), false);
  work.failedReplies.set("a", {});
  assert.equal(warns(account), true);
  work.failedReplies.clear();
  work.unsaved.set("a", {});
  assert.equal(warns(account), true);
  work.unsaved.clear();
  work.editing = {threadId: "a", messageId: "a-m", text: "One"};
  assert.equal(warns(account), false);
  work.editing.text = "Changed";
  assert.equal(warns(account), true);
});

test("a refused read is not repeated until the page has new access headers", async context => {
  context.mock.timers.enable({apis: ["setTimeout"]});
  const saved = savedAt(view(5, [thread("a", "One")])), sent = [];
  saved.requestHeaders = {"X-VERA-CSRF": "old"};
  const events = [], target = {addEventListener() {}, removeEventListener() {}, dispatchEvent: event => events.push(event.type)};
  let answer = () => new Response("{}", {status: 403});
  const stop = refreshComments({document: {hidden: false}, frame: target, savedProject: saved}, async (_path, options) => {
    sent.push(new Headers(options.headers).get("X-VERA-CSRF"));
    return answer();
  });
  const tick = async () => { context.mock.timers.tick(REFRESH_MS); for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
  await tick(); await tick(); await tick();
  assert.deepEqual(sent, ["old"]);
  saved.requestHeaders = {"X-VERA-CSRF": "new"};
  answer = () => Response.json(view(6, [thread("a", "Two")]));
  await tick();
  assert.deepEqual(sent, ["old", "new"]);
  assert.deepEqual([bodies(saved), events], [["Two"], ["vera-comments-changed"]]);
  stop();
  await tick();
  assert.equal(sent.length, 2);
});

test("a script redrawn again and again never puts the next refresh off", async context => {
  context.mock.timers.enable({apis: ["setTimeout"]});
  const saved = savedAt(view(5, [thread("a", "One")]));
  const target = {addEventListener() {}, removeEventListener() {}, dispatchEvent() {}};
  const mount = due => refreshComments({document: {hidden: false}, frame: target, savedProject: saved}, async () => Response.json(view(6, [thread("a", "Two")])), due);
  const now = performance.now;
  try {
    let clock = 0, stop;
    performance.now = () => clock;
    for (let redraw = 0; redraw < 4; redraw++) {
      const due = stop?.due();
      stop?.();
      stop = mount(due);
      clock += 700;
      context.mock.timers.tick(700);
      for (let i = 0; i < 20; i++) await new Promise(setImmediate);
    }
    assert.deepEqual(bodies(saved), ["Two"]);
    stop();
  } finally { performance.now = now; }
});

test("a page already showing the newly saved script takes new threads; one that is behind takes them once it has caught up", () => {
  const added = view(9, [thread("a", "One"), thread("new", "Later")], 6);
  const drawn = {...savedAt(view(5, [thread("a", "One")])), showsRevision: revision => revision === 6};
  assert.equal(adoptComments(drawn, added), true);
  assert.deepEqual(bodies(drawn), ["One", "Later"]);
  let caughtUp = false;
  const behind = {...savedAt(view(5, [thread("a", "One")])), showsRevision: () => caughtUp};
  assert.equal(adoptComments(behind, added), false);
  assert.deepEqual(bodies(behind), ["One"]);
  caughtUp = true;
  assert.equal(adoptComments(behind, added), true, "the same comments again, now with somewhere to put the new thread");
  assert.deepEqual(bodies(behind), ["One", "Later"]);
  const hidden = {head, commentView: view(5, []), commentPanelView: null, showsRevision: () => true};
  assert.equal(adoptComments(hidden, added), true);
  assert.equal(hidden.commentPanelView.groups[0].count, 2);
});
