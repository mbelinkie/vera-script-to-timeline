/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { stateHook } from "./z41-library-footage.measure-state.mjs";

const selector = "[data-z41-card]";
// The logged note is the card title (DF-41), as r36's f.title.
const title = clip => clip.notes?.trim() || clip.video.title.trim();
function expectedUsage(saved) {
  return JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { indexResearchClipUsageV2 } from "@vera/contracts/authoring-v2";
    console.log(JSON.stringify(indexResearchClipUsageV2(JSON.parse(readFileSync(0, "utf8")))));
  `], { cwd: REPOSITORY_ROOT, input: JSON.stringify(saved.document), encoding: "utf8" }));
}
async function assertCards(next, viewport, expected) {
  const actual = await next.locator(selector).evaluateAll(nodes => nodes.map(node => ({
    id: node.getAttribute("data-z41-card"), projectId: node.getAttribute("data-z41-project"),
    version: Number(node.getAttribute("data-z41-version")),
    title: node.querySelector("[data-ftitle]").textContent.trim(),
    labels: [...node.querySelectorAll("[data-flabfilter]")].map(l => l.textContent.trim()),
    transcript: node.querySelector("[data-ftr]").textContent.trim(),
    start: Number(node.getAttribute("data-z41-start-ms")), end: Number(node.getAttribute("data-z41-end-ms")),
    scriptCount: Number(node.getAttribute("data-z41-script-count")), stashCount: Number(node.getAttribute("data-z41-stash-count")),
    variant: node.getAttribute("data-df-variant"), media: node.getAttribute("data-z41-media"),
    owner: node.parentElement.getAttribute("aria-label"),
    // Only "Used once" is wired (the footage jump); the rest say "Not available yet".
    inert: [...node.querySelectorAll("button")].every(b => !b.disabled &&
      b.hasAttribute("data-z41-unwired") !== (b.hasAttribute("data-fpill") && node.getAttribute("data-z41-script-count") === "1")),
    unsafe: !!node.querySelector("img, video, audio, a[href], iframe, [draggable=true]") ||
      node.querySelector("[data-ftrmark]").textContent !== "",
  })));
  assert.deepEqual(actual, expected.map(card => ({ ...card, variant: viewport, media: "unavailable",
    owner: "Project footage", inert: true, unsafe: false })));
}
export default {
  id: "z41-library-footage",
  async setup({ saved, report, inputs }) {
    assert.ok(report.research?.projectId);
    const usage = expectedUsage(saved);
    const regions = inputs.regions.regions.filter(stateHook.matches);
    assert.equal(regions.filter(r => r.id.startsWith("s03.dfz-z41-footage-")).length, 9);
    return { usage, regions, projectId: report.research.projectId,
      identities: Object.values(report.research.clips).map(c => c.id) };
  },
  async afterLoad({ next, receipt, saved, responses, requests, origin, projectId, viewport }, state) {
    const base = origin + "/authoring/research/" + projectId + "/projects";
    const projectResponse = responses.find(r => r.url === base && r.status === 200);
    assert.ok(projectResponse, "authorized Research project list");
    const { projects } = await projectResponse.response.json();
    assert.ok(projects.some(p => p.id === state.projectId));
    const listResponse = responses.find(r => r.url === base + "/" + state.projectId + "/clips" && r.status === 200);
    assert.ok(listResponse, "authorized Research clip list");
    const { clips } = await listResponse.response.json();
    assert.deepEqual(new Set(clips.map(c => c.id)), new Set(state.identities));
    const ordered = [...clips].sort((a,b) => (Date.parse(b.createdAt ?? "") || 0) - (Date.parse(a.createdAt ?? "") || 0) ||
      title(a).localeCompare(title(b), undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id));
    const expected = ordered.map(c => {
      assert.equal(c.projectId, state.projectId);
      const usage = state.usage.find(u => u.clipId === c.id && u.researchProjectId === c.projectId);
      return { id: c.id, projectId: c.projectId, version: c.version,
        title: title(c), labels: c.tags ?? [], transcript: (c.englishText || c.selection.text).trim(),
        start: c.selection.exportStartMs, end: c.selection.exportEndMs,
        scriptCount: usage?.scriptCount ?? 0, stashCount: usage?.stashCount ?? 0 };
    });
    assert.ok(expected.some(c => c.scriptCount === 0 && c.stashCount === 0), "unplaced catalog clip");
    assert.ok(expected.some(c => c.scriptCount > 1), "multiple saved uses");
    assert.ok(expected.some(c => c.labels.length > 1), "several labels");
    await assertCards(next, viewport, expected);
    const note = locator => locator.evaluate(node => getComputedStyle(node, "::after").content);
    const unwired = next.locator(selector + " [data-ftitle]").first();
    assert.equal(await note(unwired), "none");
    await unwired.hover();
    assert.equal(await note(unwired), '"Not available yet"');
    await next.mouse.move(0, 0);
    const once = expected.find(c => c.scriptCount === 1);
    const jumps = await next.evaluate(([cards, clipId]) => new Promise(resolve => {
      const seen = [];
      document.addEventListener("vera:footage-jump", event => seen.push(event.detail));
      document.querySelector(cards + '[data-z41-card="' + clipId + '"] [data-fpill]').click();
      setTimeout(() => resolve(seen), 0);
    }), [selector, once.id]);
    assert.deepEqual(jumps, [{ clipId: once.id, index: 0 }]);
    const before = requests.length, url = next.url();
    await next.locator(selector + " button").evaluateAll(nodes => nodes.forEach(node => {
      node.click();
      node.dispatchEvent(new node.ownerDocument.defaultView.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    }));
    assert.equal(next.url(), url);
    assert.equal(requests.length, before);
    assert.deepEqual(receipt.head, saved);
    assert.ok(requests.every(r => r.method === "GET" && new URL(r.url).origin === origin));
    state.expected = expected;
  },
  async resized({ next, viewport }, state) {
    await assertCards(next, viewport, state.expected);
  },
  async empty({ next, emptySaved }) {
    assert.equal(await next.locator(selector).count(), 0, "ambiguous catalog does not fall through to another project");
    const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
    assert.deepEqual(receipt.head, emptySaved);
  },
  async denied({ denied }) {
    assert.equal(await denied.locator(selector).count(), 0);
  },
};
