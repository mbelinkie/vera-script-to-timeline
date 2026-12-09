import assert from "node:assert/strict";
import { assertUnique, verifyTemplate } from "./measure-region.mjs";

// All three S03 bodies must be direct siblings of the same Z40-owned header.
export async function verifySidePanelHeader({ page, viewport, title, bodySelector }) {
  const panel = page.locator("#next-side-panel");
  const selector = '#next-side-panel > [data-df-lift="z40-library-header"]';
  await verifyTemplate({ page, viewport, selector, template: "z40-library-header" });
  const header = page.locator(selector);
  const body = page.locator("#next-side-panel > " + bodySelector);
  assert.equal(await body.count(), 1);
  assert.equal(await page.locator(selector + " + " + bodySelector).count(), 1, "shared header immediately precedes the selected body");
  assert.equal(await header.locator(":scope > span").innerText(), title);
  assert.equal(await panel.locator("[data-cmt-side-close]").count(), 1);
  const close = header.locator(":scope > [data-cmt-side-close]");
  assert.equal(await close.count(), 1);
  assert.ok(await close.isDisabled());
  assert.equal(await close.getAttribute("aria-disabled"), "true");
  assert.equal(await close.evaluate(node => node.tabIndex), -1);
}

export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z40-library."),
  plan(region) {
    if (region.state !== "s03.default") return null;
    return {
      query: {},
      label: "live seeded read-only Library default (catalog not loaded)",
      async verify(args) {
        await assertUnique(args.page, region.app.selector, "app");
        await verifySidePanelHeader({ ...args, title: "Library", bodySelector: "[data-fpanel]" });
        assert.equal(await args.page.locator("#next-side-panel [data-fp-count]").innerText(), "Library count unavailable");
        assert.equal(await args.page.locator("[data-foot-btn]").getAttribute("aria-label"), "Library, 4 quotes and 10 clips. Closes the library panel.");
        await verifyTemplate({
          ...args,
          selector: "#next-side-panel [data-fpanel]",
          template: "z40-library-shell",
        });
      },
    };
  },
};
