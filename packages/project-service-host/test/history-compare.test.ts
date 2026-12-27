import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { chromium } from "playwright";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { compareDocuments, type CheckpointSummary, type DocumentRevisionView } from "@vera/project-documents";
import { documentFor } from "../../project-documents/test/helpers.js";
import { loadHistoryComparison } from "../browser/history-compare.js";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}` as const;
const projectId = id(1);
const base = { ...documentFor(projectId), id: id(2) };
function row(n: number, text: string): NarrationBlockV2 {
  return { id: id(n), type: "narration", orderKey: String(n), text,
    tokens: [{ id: id(n + 5000), value: text, startOffset: 0, endOffset: text.length }],
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1 };
}
function snapshot(blocks: NarrationBlockV2[]): ScriptDocumentV2 {
  return { ...base, activeDraft: { blocks, supportingItems: [] } };
}
function fixture(documents: ScriptDocumentV2[]) {
  const revisions = documents.map((doc, revision): DocumentRevisionView => {
    const digest = "sha256:" + String(revision).padStart(64, "0");
    return { projectId, revision, digest, document: doc, attribution: {
      revision, digest, expectedRevision: revision ? revision - 1 : null, actorId: id(3),
      clientMutationId: id(1000 + revision), createdAt: "2026-01-01T00:00:00Z", restoreOrigin: null,
    } };
  });
  const checkpoint = (revision: number, approved = false): CheckpointSummary => ({
    checkpointId: id(100 + revision), name: approved ? "Approved review cut" : "Cut for Dana",
    documentId: base.id, sourceRevision: revision, sourceDigest: revisions[revision]!.digest,
    createdBy: id(3), createdAt: "2026-01-01T00:00:00Z",
    approval: approved ? { approvedBy: "Dana", approvedAt: "2026-01-01T00:00:00Z" } : null,
  });
  const getRevision = (project: string, revision: number) => {
    expect(project).toBe(projectId);
    return Promise.resolve(revisions[revision]!);
  };
  const compareRevisions = (project: string, from: number, to: number) => {
    expect(project).toBe(projectId);
    const a = revisions[from]!, b = revisions[to]!;
    const changes = compareDocuments(a.document, b.document);
    return Promise.resolve({ projectId, from: a.attribution, to: b.attribution, changes: changes.slice(0, 200),
      totalChanges: changes.length, truncated: changes.length > 200 });
  };
  return { checkpoint, getRevision, compareRevisions, revisions };
}
const a = row(10, "The original fox"), b = row(11, "Another row");
const changed = { ...a, text: "The edited fox" };
const documents = [snapshot([a, b]), snapshot([row(10, "The middle fox"), b]), snapshot([b, changed])];

describe("saved text comparison", () => {
  it("matches stable row IDs, uses actual semantic #717 order and compares two checkpoint revisions against one head without mutation", async () => {
    const f = fixture(documents);
    const original = structuredClone(f.revisions);
    const first = await loadHistoryComparison({ ...f, projectId, checkpoint: f.checkpoint(0, true), savedHead: 2 });
    const second = await loadHistoryComparison({ ...f, projectId, checkpoint: f.checkpoint(1), savedHead: 2 });
    const modified = first.changes.find(change => change.heading === "Modified Row 1 → 2");
    expect(modified?.fields).toContain("Relative row order");
    expect(modified?.fields).toContain("Prose");
    expect(modified?.prose).toEqual({ before: { text: "The original fox", truncated: false },
      after: { text: "The edited fox", truncated: false } });
    expect(first.changes.find(change => change.heading === "Reordered Row 2 → 1")?.prose).toBeNull();
    expect(second.changes[0]!.prose?.before.text).toBe("The middle fox");
    expect(await loadHistoryComparison({ ...f, projectId, checkpoint: f.checkpoint(2), savedHead: 2 }))
      .toEqual({ changes: [], totalChanges: 0, truncated: false });
    expect(f.revisions).toEqual(original);
  });

  it("bounds change count and long excerpts, including late edited words; distinguishes anchors and cards", async () => {
    const prefix = "same ".repeat(200);
    const left = snapshot([row(10, prefix + "original"), ...Array.from({ length: 201 }, (_, i) => row(i + 20, "old"))]);
    const right = snapshot([row(10, prefix + "replacement"), ...Array.from({ length: 201 }, (_, i) => row(i + 20, "new"))]);
    const f = fixture([left, right]);
    const result = await loadHistoryComparison({ ...f, projectId, checkpoint: f.checkpoint(0), savedHead: 1 });
    expect(result).toMatchObject({ totalChanges: 202, truncated: true });
    expect(result.changes).toHaveLength(200);
    expect(result.changes[0]!.prose?.before.text).toContain("original");
    expect(result.changes[0]!.prose?.before.truncated).toBe(true);
    expect(result.changes[0]!.prose?.after.text).toContain("replacement");
    expect(result.changes[0]!.prose?.after.truncated).toBe(true);
    expect(result.changes[0]!.prose!.before.text!.length).toBeLessThanOrEqual(482);
    const old = { ...snapshot([a]), activeDraft: { blocks: [a], supportingItems: [
      { id: id(80), version: 1, orderKey: "a", role: "citation" as const, content: "old quote",
        placement: { kind: "unplaced" as const, reason: "old" } },
    ] } };
    const next = { ...old, activeDraft: { blocks: [a], supportingItems: [
      { ...old.activeDraft.supportingItems[0]!, content: "new quote", placement: { kind: "unplaced" as const, reason: "new" } },
    ] } };
    const g = fixture([old, next]);
    expect((await loadHistoryComparison({ ...g, projectId, checkpoint: g.checkpoint(0), savedHead: 1 })).changes[0])
      .toMatchObject({ heading: "Modified Supporting card 1", fields: ["Content", "Placement / anchors"],
        prose: { before: { text: "old quote" }, after: { text: "new quote" } } });
  });

  it("refuses missing or mismatched exact revision evidence instead of falling back to current content", async () => {
    const f = fixture(documents);
    const options = { ...f, projectId, checkpoint: f.checkpoint(0), savedHead: 2 };
    await expect(loadHistoryComparison({ ...options, savedHead: null })).rejects.toThrow("unavailable");
    await expect(loadHistoryComparison({ ...options, getRevision: () => Promise.resolve(f.revisions[1]!) })).rejects.toThrow("unavailable");
    await expect(loadHistoryComparison({ ...options, checkpoint: { ...options.checkpoint, sourceDigest: "wrong" } })).rejects.toThrow("unavailable");
    await expect(loadHistoryComparison({ ...options, compareRevisions: () => Promise.reject(new Error("offline")) })).rejects.toThrow("offline");
  });

  it("renders named approval labels and exact prose, retains picker focus and discards a late selection in Chromium", async () => {
    const f = fixture(documents);
    const checkpoints = [f.checkpoint(0, true), f.checkpoint(1)];
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const startedRead = new Promise<void>(resolve => { started = resolve; });
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.exposeFunction("readRevision", f.getRevision);
      await page.exposeFunction("readCompare", async (project: string, from: number, to: number) => {
        if (from === 0) { started(); await held; }
        return f.compareRevisions(project, from, to);
      });
      await page.route("http://localhost/**", async route => {
        // Serve the module and the model it imports, as the host does. An HTML reply to either stops the page.
        const { pathname } = new URL(route.request().url());
        if (pathname === "/history-compare.js" || pathname === "/history-comparison-model.js") {
          await route.fulfill({ contentType: "text/javascript", body: await readFile(new URL("../browser" + pathname, import.meta.url), "utf8") });
        } else {
          await route.fulfill({ contentType: "text/html", body: `<main></main><script type="module">
            import { mountHistoryCompare } from '/history-compare.js';
            window.comparison = mountHistoryCompare({root: document.querySelector('main'), projectId: ${JSON.stringify(projectId)},
              checkpoint: ${JSON.stringify(checkpoints[0])}, checkpoints: ${JSON.stringify(checkpoints)}, savedHead: 2,
              getRevision: readRevision, compareRevisions: readCompare});
          </script>` });
        }
      });
      await page.goto("http://localhost/");
      await startedRead;
      const picker = page.getByLabel("Checkpoint");
      expect(await picker.locator("option").allTextContents()).toEqual([
        "Approved review cut · revision 0 · Approved", "Cut for Dana · revision 1 · Not approved",
      ]);
      expect(await page.locator("main").innerText()).toContain("Approved by Dana");
      await picker.focus();
      await picker.selectOption(checkpoints[1]!.checkpointId);
      await page.getByText("The middle fox", { exact: true }).waitFor();
      expect(await page.locator("main").innerText()).toContain("The edited fox");
      expect(await page.locator("main").innerText()).toContain("Cut for Dana (revision 1) → saved revision 2");
      release();
      await page.evaluate(async () => {
        await (window as unknown as { comparison: { ready: Promise<void> } }).comparison.ready;
      });
      expect(await page.locator("main").innerText()).not.toContain("The original fox");
      expect(await picker.evaluate(el => document.activeElement === el)).toBe(true);
    } finally { release(); await browser.close(); }
  }, 30_000);
});
