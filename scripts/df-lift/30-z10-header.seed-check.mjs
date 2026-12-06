/* global document, URL */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { PNG } from "pngjs";
import { compareRgba, compareStructure, designSideOf } from "../visual-fidelity.mjs";
import { collectStructure, openDesign, pauseClock, screenshotRegion, settle } from "../visual-fidelity-capture.mjs";

export default {
  id: "z10-header",
  async afterLoad({ next, saved, viewport, responses, origin, projectId, receipt, url }) {
    const header = next.locator("#next-z10-header [data-topline1]");
    assert.equal(await header.count(), 1);
    assert.equal(await next.locator("#next-status").innerText(), "");
    assert.equal(await header.locator("[data-toptitle]").textContent(), saved.document.title);
    assert.equal(await header.locator("[data-r35proj-btn]").getAttribute("aria-label"),
      `Project: ${saved.document.title}. Switch Script to Timeline project`);
    assert.equal(await header.getAttribute("data-df-variant"), viewport);
    assert.equal(await header.locator("[data-r32chip]").innerText(), "Producer");
    assert.equal(await header.locator("[data-r32sync]").innerText(), "Saved");
    assert.equal(await header.locator("[data-r32pres]").count(), 0);
    assert.doesNotMatch(await header.textContent(), /Alex Rivera|alex@harborlights|Jonah edited/);
    const rosterResponse = responses.find((res) =>
      res.url === origin + "/authoring/projects/" + projectId + "/members" && res.status === 200);
    assert.ok(rosterResponse, "actual authorized roster response");
    const roster = await rosterResponse.response.json();
    assert.equal(roster.projectId, projectId);
    assert.ok(roster.members.length > 0);
    assert.equal(receipt.headerContext.memberCount, roster.members.length);
    assert.equal(await header.locator("[data-r35proj-btn]").textContent().then((value) => value.includes(
      `Timeline project · ${roster.members.length} ${roster.members.length === 1 ? "member" : "members"}`)),
      viewport === "1280x800");
    for (const button of await header.locator("button").all()) {
      assert.equal(await button.getAttribute("type"), "button");
      assert.equal(await button.getAttribute("aria-disabled"), "true");
      await button.evaluate((element) => element.click());
      await button.press("Enter");
    }
    assert.equal(next.url(), url);
    assert.equal(await header.count(), 1);
  },
  async perViewportStates({ next, inputs, viewport, requests, url, browser, server, staged, evidence, origin }) {
    // Measure the actual mounted row, not an isolated template or a
    // screenshot substituted for product content. Non-live states are
    // explicit synthetic fixtures derived from the real saved receipt.
    const states = ["default", "role-producer", "role-viewer", "sync-offline",
      "sync-hold", "presence-jonah", "long-title", "made-viewer"];
    for (const state of states) {
      const headerRegion = inputs.regions.regions.find((item) =>
        item.id === "s03.dfz-z10.header-row1." + state);
      assert.ok(headerRegion && headerRegion.status === "pending");
      assert.equal(headerRegion.design.selector, "[data-topline1]");
      assert.equal(headerRegion.app.selector, "#next-z10-header [data-topline1]");
      const header = next.locator(headerRegion.app.selector);
      const expected = await next.evaluate(async ({ viewport, state }) => {
        const { currentProject } = await import("/next/app.js");
        const { headerModel, headerLabels } = await import("/next/z10-header-model.js");
        const { renderHeader } = await import("/next/z10-header.js");
        const host = document.getElementById("next-z10-header");
        const actual = headerModel(currentProject());
        const base = { ...actual, role: "editor", memberCount: null };
        const cases = {
          default: base,
          "role-producer": actual,
          "role-viewer": { ...base, role: "viewer", saveStatus: "" },
          "sync-offline": { ...base, saveStatus: "Offline" },
          "sync-hold": base,
          "presence-jonah": { ...base, presence: { label: "Synthetic participant activity", initials: "SP" } },
          "long-title": { ...base, title: base.title.repeat(8) },
          "made-viewer": { ...base, role: "viewer", saveStatus: "" },
        };
        const model = cases[state];
        // Producer is measured from the actual live mount. Other
        // variants use the production renderer with synthetic inputs.
        if (state !== "role-producer") host.replaceChildren(renderHeader(document, viewport, model, state));
        return { title: model.title, role: headerLabels(model, viewport).role,
          presence: model.presence?.label ?? null, saveStatus: model.saveStatus };
      }, { viewport, state });
      try {
        assert.equal(await header.count(), 1);
        assert.equal(await header.getAttribute("data-df-lift"), "z10-header-" + state);
        assert.equal(await header.getAttribute("data-df-variant"), viewport);
        assert.equal(await header.locator("[data-toptitle]").textContent(), expected.title);
        assert.equal(await header.locator("[data-r35proj-btn]").getAttribute("aria-label"),
          `Project: ${expected.title}. Switch Script to Timeline project`);
        assert.equal(await header.locator("[data-r32chip]").textContent(), expected.role);
        assert.equal(await header.locator("[data-r32sync]").textContent(), expected.saveStatus);
        assert.equal(await header.locator("[data-r32pres]").count(), expected.presence ? 1 : 0);
        if (expected.presence) assert.equal(await header.locator("[data-r32pres]").getAttribute("aria-label"), expected.presence);
        const box = await header.boundingBox();
        assert.ok(box && box.width > 0 && box.height > 0);
        const controls = ["[data-r35suite-btn]", "[data-r35proj-btn]", "[data-r34ps-btn]",
          "[data-r33view-btn]", "[data-r35acct-btn]"];
        for (const control of controls) {
          assert.equal(await header.locator(control).count(), 1);
          assert.ok(await header.locator(control).isVisible());
        }
        const before = requests.length;
        for (const button of await header.locator("button").all()) {
          assert.equal(await button.getAttribute("aria-disabled"), "true");
          await button.evaluate((element) => element.click());
          await button.press("Enter");
        }
        assert.equal(next.url(), url);
        assert.equal(requests.length, before, "synthetic state controls make no requests");
        // Remove the test-induced focus from the inert button. The
        // real app has no synthetic clock installed; compare two
        // complete captures after fonts settle instead.
        await header.evaluate((element) => {
          if (element.contains(document.activeElement)) document.activeElement.blur();
        });
        await next.evaluate(() => document.fonts.ready);
        const initialShot = await screenshotRegion(next, headerRegion.app.selector);
        assert.ok(initialShot.equals(await screenshotRegion(next, headerRegion.app.selector)),
          "seeded header renders identically twice");
        const openedHeader = await openDesign(browser, server, inputs.references, staged,
          designSideOf(headerRegion, inputs.states), viewport, headerRegion.design.selector);
        try {
          await pauseClock(openedHeader.page);
          assert.ok((await settle(openedHeader.page, headerRegion.design.selector)).stable, "locked header settles");
          const designStructure = await collectStructure(openedHeader.page, headerRegion.design.selector);
          const appStructure = await collectStructure(next, headerRegion.app.selector);
          const designShot = await screenshotRegion(openedHeader.page, headerRegion.design.selector);
          const appShot = await screenshotRegion(next, headerRegion.app.selector);
          const result = { region: headerRegion.id, state, viewport,
            fixture: state === "role-producer" ? "live seeded producer" : "synthetic state on saved seed",
            structure: compareStructure(designStructure, appStructure),
            pixels: compareRgba(PNG.sync.read(designShot), PNG.sync.read(appShot)) };
          await writeFile(path.join(evidence, "z10-" + state + "-" + viewport + ".json"),
            JSON.stringify(result, null, 2) + "\n");
          console.log("Z10 seeded regional measurement:", JSON.stringify({ ...result,
            structure: { ...result.structure, differences: result.structure.differences.slice(0, 10) } }));
        } finally { await openedHeader.context.close(); }
      } finally {
        // Restore the live receipt without another network read.
        await next.evaluate(async (viewport) => {
          const { currentProject } = await import("/next/app.js");
          const { headerModel } = await import("/next/z10-header-model.js");
          const { renderHeader } = await import("/next/z10-header.js");
          document.getElementById("next-z10-header").replaceChildren(
            renderHeader(document, viewport, headerModel(currentProject())));
        }, viewport);
      }
    }
    assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
  },
  async afterAllViewports({ next, requests, saved }) {
    const resizeHeader = next.locator("#next-z10-header [data-topline1]");
    const resizeRequests = requests.length;
    await next.setViewportSize({ width: 1280, height: 800 });
    await next.locator('#next-z10-header [data-df-variant="1280x800"]').waitFor();
    assert.equal(await resizeHeader.count(), 1);
    assert.equal(await resizeHeader.locator("[data-toptitle]").textContent(), saved.document.title);
    assert.equal(requests.length, resizeRequests, "resize uses the loaded receipt, not another request");
  },

  async denied({ denied }) {
    assert.equal(await denied.locator("[data-topline1]").count(), 0);
  },
};
