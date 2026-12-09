import assert from "node:assert/strict";
import { verifySidePanelHeader } from "./z40-library.measure-state.mjs";
import { assertUnique, verifyTemplate } from "./measure-region.mjs";

const root = '[data-df-lift="z44-stash-populated"]';
const prefix = "s03.dfz-z44-stash.";
export const stateHook = {
  matches: region => region.id.startsWith(prefix),
  plan(region) {
    // Shared measure uses the populated Harbor Lights saved receipt. Only the
    // separate seed acceptance empty hook visits a genuinely empty document.
    if (region.id === prefix + "empty") return null;
    if (!["controls", "unsectioned", "openings", "ending"].includes(region.id.slice(prefix.length))) return null;
    return {
      query: { "z11-state": "stash" },
      label: "seeded read-only Stash",
      async verify(args) {
        await verifySidePanelHeader({ ...args, title: "Stash", bodySelector: "[data-cmt-stash]" });
        assert.equal(await args.page.locator("#next-side-panel [data-breakdown]").innerText(), "8 items · 5 notes · 3 clips · 0 saved rows");
        assert.equal(await args.page.locator("[data-stash-btn]").getAttribute("aria-label"), "Stash, 8 items. Closes Stash in the sidebar.");
        await verifyTemplate({ ...args, selector: root, template: "z44-stash-populated" });
        await assertUnique(args.page, region.app.selector, "app");
      },
    };
  },
};
