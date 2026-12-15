/* global document */
import assert from "node:assert/strict";
import { assertUnique, revealWhole, verifyTemplate } from "./measure-region.mjs";

export const z35RegionPrefix = "s03.dfz-z35-";
const portal = "#next-frame > [data-menu-pop]";
const labels = ["Footage", "On Camera", "Still Image", "Web Capture", "Graphic",
  "Onscreen Placeholder", "Need to Find", "Visual Undefined"];

function openAddZone(region) {
  const selector = region.app.selector;
  const trigger = selector + " [data-addvisual]";
  let stillWhole;
  let opening = false;
  return {
    query: {},
    label: "live seeded + Visual type menu",
    async setup({ page }) {
      assert.equal(await page.locator(portal).count(), 0, "expected closed menu before + Visual");
      stillWhole = await revealWhole(page, selector, "app");
      await assertUnique(page, trigger, "app + Visual");
      const button = page.locator(trigger);
      assert.ok(await button.isVisible(), "+ Visual trigger must be visible");
      // Scroll before clicking: a real menu may close on scroll.
      opening = true;
      await button.hover();
      await button.click();
      await page.locator(portal + '[aria-label="Add a visual"]').waitFor({ state: "visible" });
    },
    async verify({ page, viewport }) {
      await verifyTemplate({ page, selector, template: "z35-addzone-default", viewport });
      await assertUnique(page, trigger, "app + Visual");
      const button = page.locator(trigger);
      assert.ok(await button.isVisible(), "+ Visual trigger must be visible");
      assert.deepEqual(await button.evaluate(node => ({
        unwired: [...node.attributes].some(({ name }) => /^data-z\d+-unwired$/u.test(name)),
        expanded: node.hasAttribute("aria-expanded"),
        focused: node.ownerDocument.activeElement === node,
      })), { unwired: false, expanded: false, focused: true }, "expected the real wired + Visual trigger");
      await assertUnique(page, portal, "app menu");
      const menu = page.locator(portal);
      assert.ok(await menu.isVisible(), "expected visible + Visual menu");
      assert.deepEqual(await menu.evaluate(node => ({
        label: node.getAttribute("aria-label"), role: node.getAttribute("role"),
        heading: node.children[0]?.textContent,
        items: [...node.querySelectorAll("[role=menuitem]")].map(item => item.children[0]?.children[0]?.textContent),
      })), { label: "Add a visual", role: "menu", heading: "Add a visual", items: labels },
      "expected actual Add a visual menu in design order");
      await stillWhole();
    },
    async restore({ page }) {
      if (!opening) return;
      try {
        if (await page.locator(portal).count()) await page.keyboard.press("Escape");
        assert.equal(await page.locator(portal).count(), 0, "Escape must close the + Visual menu");
      } finally {
        opening = false;
        await page.evaluate(() => document.activeElement?.blur());
        await page.mouse.move(0, 0);
      }
    },
  };
}

// Viewer states remain governed by the shared real-session rule. Only the
// add-zone open state uses a live action; the default path is unchanged.
export const stateHook = {
  matches: region => region.id.startsWith(z35RegionPrefix),
  plan(region) {
    const kind = region.id.slice(z35RegionPrefix.length).split(".")[0];
    if (kind === "addzone" && region.state === "s03.add-visual") return openAddZone(region);
    if (!["return", "addzone"].includes(kind) || region.state !== "s03.default") return null;
    return {
      query: {},
      label: "live seeded default",
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z35-" + kind + "-default" }),
    };
  },
};
