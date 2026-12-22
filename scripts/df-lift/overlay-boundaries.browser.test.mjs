/* global document, window, requestAnimationFrame */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { LAUNCH_ARGS } from "../visual-fidelity-capture.mjs";
import { enrolledContext, withSeed, recordNextRequests } from "./measure-seed.mjs";
import { assertContained, assertMenuAnchor, assertStacking } from "./overlay-boundaries.mjs";

const menu = '#next-frame > [data-menu-pop]';
const frame = '#next-frame[data-state="ready"]';
const player = '.z55-player[role="dialog"]';
const sizes = [{ width: 1280, height: 800 }, { width: 1024, height: 768 }, { width: 1152, height: 784 }];
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const focused = locator => locator.evaluate(node => node.ownerDocument.activeElement === node);

// Measure rendered rectangles and hit-test the center of the visible heading
// and several points inside the panel. A bounding box alone misses occlusion.
async function observe(overlay, triggerSelector = null) {
  return overlay.evaluate((node, triggerSelector) => {
    const rect = element => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return { left, top, right, bottom };
    };
    const box = rect(node);
    const root = rect(document.querySelector('#next-frame'));
    const viewport = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    const bounds = { left: Math.max(0, root.left), top: Math.max(0, root.top),
      right: Math.min(viewport.right, root.right), bottom: Math.min(viewport.bottom, root.bottom) };
    const trigger = triggerSelector ? rect(document.querySelector(triggerSelector)) : null;
    if (trigger) {
      const script = rect(document.querySelector('#next-page-scroller'));
      bounds.top = Math.max(bounds.top, script.top);
      bounds.bottom = Math.min(bounds.bottom, script.bottom);
    } else {
      const footer = document.querySelector('#next-footer');
      if (footer) bounds.bottom = Math.min(bounds.bottom, rect(footer).top);
    }
    const samples = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75], [0.5, 0.5]].map(([u, v]) => {
      const x = box.left + (box.right - box.left) * u, y = box.top + (box.bottom - box.top) * v;
      const hit = document.elementFromPoint(x, y);
      return { x, y, hit: hit === node || node.contains(hit) };
    });
    return { box, bounds, trigger, samples, scrollable: node.scrollHeight > node.clientHeight + 1 };
  }, triggerSelector);
}

// Choose a genuinely reachable existing control, then scroll the real script
// (not a fabricated rectangle) so it sits near the requested vertical edge.
async function edgeTrigger(page, attribute, edge) {
  const selected = await page.evaluate(({ attribute, edge }) => {
    const scroller = document.querySelector('#next-page-scroller');
    const bounds = scroller.getBoundingClientRect();
    const max = scroller.scrollHeight - scroller.clientHeight;
    const candidates = [...document.querySelectorAll(`#z20-script [${attribute}]`)].flatMap(node => {
      const r = node.getBoundingClientRect();
      if (!r.width || !r.height || node.disabled || !node.getAttribute(attribute)) return [];
      const selector = `#z20-script [${attribute}="${CSS.escape(node.getAttribute(attribute))}"]`;
      if (document.querySelectorAll(selector).length !== 1) return [];
      const desired = edge === 'top' ? bounds.top + 12 : bounds.bottom - 12 - r.height;
      const scroll = Math.max(0, Math.min(max, scroller.scrollTop + r.top - desired));
      return [{ selector, scroll, error: Math.abs(r.top - (scroll - scroller.scrollTop) - desired) }];
    }).sort((a, b) => a.error - b.error || b.scroll - a.scroll);
    const best = candidates[0];
    if (!best) return null;
    const from = scroller.scrollTop;
    scroller.scrollTop = best.scroll;
    return { ...best, from, to: scroller.scrollTop };
  }, { attribute, edge });
  assert.ok(selected, `${attribute}: a real trigger is required`);
  assert.ok(selected.error <= 55, `${attribute}: no reachable ${edge} anchor: ${JSON.stringify(selected)}`);
  await paint(page);
  return selected;
}

async function dragTo(page, header, x, y) {
  const b = await header.boundingBox();
  assert.ok(b, 'player header is rendered');
  await page.mouse.move(b.x + 12, b.y + b.height / 2);
  await page.mouse.down();
  try { await page.mouse.move(x, y, { steps: 8 }); }
  finally { await page.mouse.up(); }
  await paint(page);
}

test('actual synthetic Authoring overlay boundary sweep', { timeout: 300_000 }, async () => {
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPOSITORY_ROOT, encoding: 'utf8' }).trim();
  // Managed focused-check receipts preserve the log, not arbitrary checkout
  // artifacts. Keep these synthetic screenshots in a private, uniquely named
  // Linux-local directory outside the disposable checkout and log its path.
  const evidenceRoot = process.env.DF_OVERLAY_EVIDENCE_DIR ?? (process.env.VERA_GATE_EXECUTION
    ? await mkdtemp(path.join(os.tmpdir(), 'vera-overlay-evidence-'))
    : path.join(REPOSITORY_ROOT, 'out', 'df-lift', 'overlay-boundaries'));
  const evidence = path.join(evidenceRoot, sha);
  await mkdir(evidence, { recursive: true });
  console.log('Overlay evidence:', evidence);
  const records = [];
  const capture = async (page, size, state, authority, geometry, check) => {
    const artifact = `${size.width}x${size.height}-${state}.png`;
    await page.screenshot({ path: path.join(evidence, artifact), animations: 'disabled', fullPage: false });
    const entry = { sha, viewport: size, role: 'synthetic local Producer', renderer: 'Chromium /next/', state, authority, artifact,
      geometry, visualAcceptance: 'NEEDS_EVIDENCE', structural: 'FAIL' };
    records.push(entry);
    try { check(); entry.structural = 'PASS'; }
    catch (error) { entry.finding = error.message; throw error; }
    finally { await writeFile(path.join(evidence, 'observations.json'), JSON.stringify(records, null, 2) + '\n'); }
  };
  await withSeed(async ({ page: seed, origin, projectId, report }) => {
    const browser = await chromium.launch({ args: LAUNCH_ARGS });
    try {
      for (const size of sizes) {
        const context = await enrolledContext(browser, seed);
        try {
          const page = await context.newPage();
          await page.setViewportSize(size);
          const { requests, settled } = recordNextRequests(page, origin, { allowLibraryReads: true });
          await page.goto(`${origin}/next/?project=${projectId}`);
          await page.locator(frame).waitFor({ timeout: 30_000 });
          await settled();
          const overlay = page.locator(menu);
          for (const attribute of ['data-addvisual', 'data-vmore']) {
            for (const edge of ['top', 'bottom']) {
              const anchor = await edgeTrigger(page, attribute, edge);
              const trigger = page.locator(anchor.selector);
              await trigger.hover();
              await trigger.click();
              await overlay.waitFor({ state: 'visible' });
              const observation = { ...await observe(overlay, anchor.selector), align: attribute === 'data-vmore' ? 'right' : 'left' };
              const check = value => {
                assertMenuAnchor(value, `${attribute} ${edge}`);
                assertStacking(value.samples, `${attribute} ${edge}`);
              };
              await capture(page, size, `${attribute}-${edge}`, attribute === 'data-vmore' ? 's03-r29 via r36' : 's03-r36',
                { ...observation, scroll: anchor }, () => check(observation));
              if (attribute === 'data-vmore' && edge === 'bottom' && size.width === 1024) {
                // Actual rendered negative control. Restore the exact inline
                // property even if the assertion unexpectedly accepts it.
                const original = await overlay.evaluate(node => {
                  const original = node.style.left;
                  node.style.left = '-160px';
                  return original;
                });
                try {
                  const mutated = { ...await observe(overlay, anchor.selector), align: 'right' };
                  await capture(page, size, 'negative-control-offscreen', 'intentional temporary mutation', mutated,
                    () => assert.throws(() => check(mutated), /escapes bounds/));
                } finally { await overlay.evaluate((node, original) => { node.style.left = original; }, original); }
                check({ ...await observe(overlay, anchor.selector), align: 'right' });
              }
              await page.keyboard.press('Escape');
              await overlay.waitFor({ state: 'detached' });
              assert.ok(await focused(trigger), `${attribute}: Escape restores actual opener focus`);
              await trigger.click();
              await overlay.waitFor({ state: 'visible' });
              await page.mouse.click(5, size.height - 5);
              await overlay.waitFor({ state: 'detached' });
              await trigger.click();
              await overlay.waitFor({ state: 'visible' });
              const moved = await page.evaluate(() => {
                const scroller = document.querySelector('#next-page-scroller');
                const old = scroller.scrollTop;
                scroller.scrollTop += old >= 40 ? -40 : 40;
                return old !== scroller.scrollTop;
              });
              assert.ok(moved, 'real scroll must occur');
              await overlay.waitFor({ state: 'detached' });
            }
          }
          const clip = report.research.clips.harbor;
          assert.ok(clip?.id, 'synthetic media-capable Library clip');
          const opener = page.locator(`[data-z41-card="${clip.id}"] [data-ftitle]`);
          await opener.click();
          const dialog = page.locator(player);
          await dialog.waitFor({ state: 'visible' });
          await page.waitForFunction(selector => {
            const panel = document.querySelector(selector);
            const image = panel?.querySelector('img');
            return panel?.hasAttribute('data-z55-frame') && image?.complete && image.naturalWidth > 0;
          }, player, { timeout: 120_000 });
          const inspectPlayer = async state => {
            const observation = await observe(dialog);
            await capture(page, size, state, 's03-r30 via r36', observation, () => {
              assertContained(observation.box, observation.bounds, state);
              assertStacking(observation.samples, state);
            });
            return observation;
          };
          await inspectPlayer('library-player-open');
          const header = dialog.locator('.z55-header');
          await dragTo(page, header, 0, 0);
          const upper = await inspectPlayer('library-player-upper-left');
          assert.ok(upper.box.left - upper.bounds.left <= 12 && upper.box.top - upper.bounds.top <= 12, 'upper-left clamp reached');
          await dragTo(page, header, size.width - 1, size.height - 1);
          const lower = await inspectPlayer('library-player-lower-right');
          assert.ok(lower.bounds.right - lower.box.right <= 12 && lower.bounds.bottom - lower.box.bottom <= 12, 'lower-right clamp reached');
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'detached' });
          assert.ok(await focused(opener), 'player Escape restores actual Library title');
          assert.ok(requests.every(r => r.method === 'GET'), `read-only sweep: ${JSON.stringify(requests.filter(r => r.method !== 'GET'))}`);
        } finally { await context.close(); }
      }
    } finally { await browser.close(); }
  });
});
