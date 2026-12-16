import assert from "node:assert/strict";
import test from "node:test";
import { mountHistoryPanel } from "../packages/project-service-host/browser/history-panel.js";

// A minimal text-only DOM sink exercises the actual renderer, without Chromium.
function textRoot() {
  const ownerDocument = { activeElement: null, createElement: () => element() };
  function element() {
    return {
      ownerDocument, dataset: {}, classList: { add() {} }, textContent: "", children: [],
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      contains(child) { return child === this || this.children.some(c => c.contains(child)); },
      setAttribute() {},
    };
  }
  return element();
}
function texts(element) {
  return [element.textContent, ...element.children.flatMap(texts)];
}

test("History displays revision, checkpoint and approval instants in the viewer's zone without altering UTC values", async () => {
  const projectId = "synthetic";
  const revision = Object.freeze({ revision: 2, actorId: "editor", createdAt: "2026-01-02T00:15:00.000Z" });
  const approval = Object.freeze({ approvedBy: "producer", approvedAt: "2026-01-02T12:30:00.000Z" });
  const checkpoint = Object.freeze({ checkpointId: "cut", name: "Cut", sourceRevision: 2,
    createdBy: "editor", createdAt: "2026-01-02T00:45:00.000Z", approval });
  const root = textRoot();
  const panel = mountHistoryPanel({ root, api: {
    listDocumentRevisions: async () => ({ projectId, revisions: [revision], nextBeforeRevision: null }),
    listCheckpoints: async () => ({ projectId, checkpoints: [checkpoint], nextBeforeCheckpointId: null }),
  } });
  await panel.setContext({ projectId, capabilities: ["view_history"], savedHead: 2 });
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const formatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: zone });
  const format = instant => formatter.format(new Date(instant));
  const rendered = texts(root);
  assert.deepEqual(rendered.filter(text => /^(Revision 2 · editor|Approved · producer|editor) · /u.test(text)), [
    "Revision 2 · editor · " + format(checkpoint.createdAt),
    "Approved · producer · " + format(approval.approvedAt),
    "editor · " + format(revision.createdAt),
  ], "history labels should display viewer-local date/time in " + zone);
  assert.equal(revision.createdAt, "2026-01-02T00:15:00.000Z");
  assert.equal(checkpoint.createdAt, "2026-01-02T00:45:00.000Z");
  assert.equal(approval.approvedAt, "2026-01-02T12:30:00.000Z");
  panel.destroy();
});
