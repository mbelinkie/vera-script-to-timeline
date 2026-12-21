// Run separately on the existing synthetic host; do not register a new region
// owner or modify the shared seed dispatcher (#1856 owns composition coverage).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { LAUNCH_ARGS } from "../visual-fidelity-capture.mjs";
import { loadFidelityInputs, REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { enrolledContext, recordNextRequests, withSeed } from "./measure-seed.mjs";
import { fixtureRoutes, ready, receiptOf } from "./z43-library-fixtures.mjs";
import { changedPixels, controlFindings, observeControl } from "./1880-coverage-observation.mjs";

const viewports = [{ width: 1280, height: 800 }, { width: 1024, height: 768 }, { width: 1152, height: 784 }];
const card = "#z20-script [data-z31-footage] [data-vmore]";
const row = "#z20-script [data-rowmenu]";
const emptyAction = '#next-side-panel [data-z43-status="empty"] button';

async function mutate(element, styles, run) {
  const original = await element.evaluate((node, values) => {
    const prior = node.getAttribute("style");
    for (const [key, value] of Object.entries(values)) node.style.setProperty(key, value, "important");
    return prior;
  }, styles);
  try { return await run(); }
  finally {
    await element.evaluate((node, prior) => {
      if (prior === null) node.removeAttribute("style");
      else node.setAttribute("style", prior);
    }, original);
  }
}

test("1880: full-window adversarial evidence and independent hidden-affordance regression", { timeout: 600_000 }, async () => {
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPOSITORY_ROOT, encoding: "utf8" }).trim();
  assert.match(sha, /^[a-f0-9]{40}$/u);
  const directory = path.join(REPOSITORY_ROOT, "out", "df-lift", "1880", sha);
  await mkdir(directory, { recursive: true });
  const inputs = await loadFidelityInputs();
  const footer = inputs.regions.regions.find(region => region.id === "s03.dfz-footer.default");
  assert.equal(footer?.status, "locked", "one existing locked crop used as a representative negative control");
  const results = [];
  const matrix = () => writeFile(path.join(directory, "matrix.json"), JSON.stringify({
    sha, visualInspection: "NEEDS_EVIDENCE", representativeCrop: footer.id,
    note: "Exact before/mutant pixel differences, not a design comparison or verdict on all existing crops.",
    results,
  }, null, 2) + "\n");

  await withSeed(async ({ page, origin, projectId, saved, readSaved, report }) => {
    const browser = await chromium.launch({ args: LAUNCH_ARGS });
    try {
      const context = await enrolledContext(browser, page);
      const next = await context.newPage();
      const traffic = recordNextRequests(next, origin, { allowLibraryReads: true });
      const url = origin + "/next/?project=" + projectId;
      const roles = async () => {
        const receipt = await receiptOf(next);
        assert.deepEqual(receipt.head, saved);
        assert.ok(receipt.headerContext?.role, "record actual enrolled role");
        return receipt.headerContext.role;
      };
      const capture = async name => {
        await next.evaluate(() => globalThis.document.fonts.ready);
        await traffic.settled();
        const artifact = name + ".png";
        const bytes = await next.screenshot({ path: path.join(directory, artifact), animations: "disabled" });
        const png = PNG.sync.read(bytes);
        assert.deepEqual({ width: png.width, height: png.height }, next.viewportSize());
        return { artifact, png };
      };
      const inspect = async target => {
        await traffic.settled();
        const observed = await target.evaluate(observeControl);
        return { ...observed, findings: controlFindings(observed), playwrightVisible: await target.isVisible() };
      };
      async function exercise({ name, state, authority, target, element = target, styles, negative = false }) {
        const size = next.viewportSize();
        const prefix = size.width + "x" + size.height + "-" + name;
        const role = await roles();
        const before = await inspect(target);
        const originalText = negative ? await target.innerText() : null;
        const crop = await next.locator(footer.app.selector).boundingBox();
        assert.ok(crop, "the representative footer crop is present");
        const normal = await capture(prefix + "-before");
        let during, mutated, restored;
        try {
          await mutate(element, styles, async () => {
            during = await inspect(target);
            if (negative) {
              assert.equal(await target.count(), 1);
              assert.equal(await target.innerText(), originalText);
            }
            mutated = await capture(prefix + "-mutant");
          });
        } finally {
          restored = await inspect(target);
          const recovery = await capture(prefix + "-restored");
          results.push({
            name, state, authority, viewport: size, role, renderer: "Chrome /next/ synthetic enrolled host",
            before, during, restored, artifacts: { before: normal.artifact, mutant: mutated?.artifact, restored: recovery.artifact },
            fullWindowChanged: mutated ? changedPixels(normal.png, mutated.png) : null,
            representativeCropChanged: mutated ? changedPixels(normal.png, mutated.png, crop) : null,
            observation: "NEEDS_EVIDENCE: independent image inspection pending",
          });
          await matrix();
        }
        assert.deepEqual(restored, before, name + ": mutation restored");
        if (negative) {
          assert.ok(!before.findings.includes("not-painted"), "approved empty-state CTA must be painted");
          assert.equal(before.playwrightVisible, true);
          assert.equal(during.playwrightVisible, true, "the usual layout visibility check misses opacity 0");
          assert.equal(during.width, before.width);
          assert.equal(during.height, before.height);
          assert.ok(during.findings.includes("not-painted"), "independent detector must catch missing painted CTA");
          assert.ok(results.at(-1).fullWindowChanged > 0, "negative control must visibly change the capture");
        }
      }
      for (const size of viewports) {
        await next.setViewportSize(size);
        await next.goto(url);
        await ready(next);
        const footage = next.locator(card).first();
        await footage.scrollIntoViewIfNeeded();
        await footage.hover({ force: true });
        await exercise({ name: "clipped-card-action", state: "s03.default (hovered footage action)", authority: "s03-r36",
          target: footage, styles: { "clip-path": "inset(0 70% 0 0)" } });
        const rowAction = next.locator(row).first();
        await rowAction.scrollIntoViewIfNeeded();
        await rowAction.hover({ force: true });
        await exercise({ name: "truncated-row-control", state: "s03.default (hovered row action)", authority: "s03-r29 row frame, carried by r36",
          target: rowAction, styles: { "clip-path": "inset(0 0 70% 0)" } });
        const panel = next.locator("#next-side-panel");
        const targetBox = await rowAction.boundingBox();
        const panelBox = await panel.boundingBox();
        assert.ok(targetBox && panelBox);
        await exercise({ name: "covering-side-panel", state: "s03.default (hovered row action)", authority: "s03-r29 row frame, carried by r36",
          target: rowAction, element: panel, styles: {
            transform: "translate(" + (targetBox.x - panelBox.x) + "px, " + (targetBox.y - panelBox.y) + "px)",
            "z-index": "9999",
          } });
        const routes = fixtureRoutes(origin, projectId, report.research.projectId, "empty");
        for (const [match, handler] of routes) await next.route(match, handler);
        try {
          await next.goto(url);
          await ready(next);
          assert.equal((await receiptOf(next)).libraryStatus, "empty");
          const target = next.locator(emptyAction);
          assert.equal(await target.count(), 1);
          assert.match(await target.innerText(), /Research/u);
          await target.scrollIntoViewIfNeeded();
          await exercise({ name: "missing-empty-affordance", state: "s03.library-empty", authority: "s03-r30 (carried by r36)",
            target, styles: { opacity: "0" }, negative: true });
        } finally {
          for (const [match, handler] of routes) await next.unroute(match, handler);
        }
        await next.goto(url);
        await ready(next);
        assert.equal((await receiptOf(next)).libraryStatus, null);
        assert.deepEqual(await readSaved(), saved, "all mutations remain private to the synthetic browser");
      }
    } finally { await browser.close(); }
  });
});
