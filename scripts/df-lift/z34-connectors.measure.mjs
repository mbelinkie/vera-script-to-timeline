#!/usr/bin/env node
/* global document, requestAnimationFrame */
import assert from "node:assert/strict";
import { URL } from "node:url";
import { loadFidelityInputs, VIEWPORTS, stageDesign, REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { LAUNCH_ARGS, startStaticServer, STAGING_ROOT } from "../visual-fidelity-capture.mjs";
import { withSeed, enrolledContext } from "./measure-seed.mjs";
import { formatMeasurement, selectPairs } from "./measure-region.mjs";
import { matchesZ34, measureZ34, z34Plan } from "./z34-connectors.measure-state.mjs";
import { parseArgs } from "./measure.mjs";
import { chromium } from "playwright";

const inputs = await loadFidelityInputs();
const args = parseArgs(process.argv.slice(2));
const owned = inputs.regions.regions.filter(matchesZ34);
assert.equal(owned.length, 6);
const pairs = selectPairs(owned, VIEWPORTS, args);
await withSeed(async ({ page, origin, projectId, saved, readSaved }) => {
  assert.equal(saved.document.title, "Harbor Lights Explainer");
  const design = inputs.references.designs.find(item => item.id === "s03-r36");
  const staged = new Map([[design.id, await stageDesign(design, { stagingRoot: STAGING_ROOT })]]);
  const server = await startStaticServer(REPOSITORY_ROOT);
  try {
    const browser = await chromium.launch({ args: LAUNCH_ARGS });
    try {
      const context = await enrolledContext(browser, page);
      try {
        for (const { region, viewport } of pairs) {
          const next = await context.newPage();
          const requests = [], errors = [];
          next.on("request", req => requests.push({ url: req.url(), method: req.method() }));
          next.on("pageerror", err => errors.push(err.message));
          try {
            await next.setViewportSize(VIEWPORTS[viewport]);
            const url = new URL("/next/", origin);
            url.searchParams.set("project", projectId);
            for (const [key, value] of Object.entries(z34Plan(region).query)) url.searchParams.set(key, value);
            await next.goto(url.href);
            await next.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 30_000 });
            await next.evaluate(async () => {
              await document.fonts.ready;
              await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            });
            const receipt = () => next.evaluate(async () => (await import("/next/app.js")).currentProject());
            assert.deepEqual((await receipt()).head, saved);
            const result = await measureZ34({ browser, server, inputs, staged, next, viewport, region });
            assert.deepEqual((await receipt()).head, saved);
            assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
            assert.deepEqual(errors, []);
            console.log(formatMeasurement(result));
          } finally { await next.close(); }
        }
        assert.deepEqual(await readSaved(), saved);
      } finally { await context.close(); }
    } finally { await browser.close(); }
  } finally { await server.close(); }
});
