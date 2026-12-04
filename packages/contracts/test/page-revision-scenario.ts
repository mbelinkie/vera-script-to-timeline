import {
  applyPageEdit, createPage, oneBoxFromLines, type PageCaptureRef, type PageEdit, type PageHistory, type PageRect, type PageRegion,
  pageHead,
} from "../src/page-revision.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const ids = {
  page: id(1), source: id(2), cap1: id(10), cap2: id(11), cap3: id(12),
  revenue: id(100), qualification: id(101), topComment: id(102),
  rRevenueText: id(200), rRevenueBox: id(201), rQual: id(202), rTop: id(203),
  placementA: id(300), placementB: id(301), placementC: id(302), evidence: id(400),
};
export const digest = (c: string) => `sha256:${c.repeat(64)}`;
export const capture = (captureId: string, c: string): PageCaptureRef => ({ captureId, rasterDigest: digest(c), width: 1920, height: 1200 });

const r = (x: number, y: number, width: number, height: number): PageRect => ({ x, y, width, height });
export const revenueLines = [r(100, 200, 600, 30), r(100, 232, 420, 30)];

export const revenueText: PageRegion = {
  id: ids.rRevenueText, kind: "text", shape: "lines", box: oneBoxFromLines(revenueLines, capture(ids.cap1, "a")),
  lineBoxes: revenueLines, confirmationId: id(4104), wordRange: { start: 12, end: 31 },
};
export const revenueBox: PageRegion = { id: ids.rRevenueBox, kind: "box", shape: "box", box: r(800, 200, 300, 200) };
export const qualText: PageRegion = {
  id: ids.rQual, kind: "text", shape: "lines", box: r(90, 500, 640, 73), lineBoxes: [r(100, 510, 620, 25), r(100, 538, 400, 25)],
  confirmationId: id(4106), wordRange: { start: 70, end: 88 },
};
export const topCommentBox: PageRegion = { id: ids.rTop, kind: "box", shape: "box", box: r(100, 900, 700, 120) };

/** Controlled history: mixed boxed/line regions, groups renamed, reordered, a region removed. */
export function buildBaseHistory(): PageHistory {
  let history = createPage({ pageId: ids.page, sourceId: ids.source, capture: capture(ids.cap1, "a"), savedAt: "2026-12-01T10:00:00.000Z" });
  const steps: PageEdit[] = [
    { kind: "add_group", groupId: ids.revenue, name: "Revenue", region: revenueText },
    { kind: "add_region", groupId: ids.revenue, region: revenueBox },
    { kind: "add_group", groupId: ids.qualification, name: "Qualification", region: qualText },
    { kind: "add_group", groupId: ids.topComment, name: "Top comment", region: topCommentBox },
    { kind: "rename_group", groupId: ids.revenue, name: "Revenue figures" },
    { kind: "reorder_groups", order: [ids.topComment, ids.revenue, ids.qualification] },
    { kind: "reorder_groups", order: [ids.revenue, ids.qualification, ids.topComment] },
  ];
  steps.forEach((edit, i) => {
    const result = applyPageEdit(history, pageHead(history), edit, `2026-12-01T10:0${i + 1}:00.000Z`);
    if (!result.ok) throw new Error(`scenario step ${i} failed: ${result.reason}`);
    history = result.history;
  });
  return history;
}
