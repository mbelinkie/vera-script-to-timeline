/* global document */
// DF-10 (#1138): header row 1's own tooltips on the live seeded header. The
// measurement hovers the control, as the design's state does.
import { verifyTemplate } from "./measure-region.mjs";

const tips = Object.freeze({
  "s03.dfz-z10.gear-tip.default": { state: "tl1104.gear-tooltip", control: "[data-gear]", template: "z10-gear-tip" },
  // r3 draws "Not available yet" from the mode switch; /next/ shows it for Research.
  "s03.dfz-z10.na-tip.research": { state: "tl1104.authoring-not-available-tip", control: '[data-mode="research"]',
    template: "z10-na-tip" },
});

export function rowTipFixtureFor(region) {
  const entry = tips[region.id];
  return entry && region.state === entry.state ? entry : null;
}

export async function hoverControl({ page, control }) {
  await page.locator("#next-z10-header " + control).hover();
  return page.evaluate(() => document.querySelector('#next-z10-header [role="tooltip"]')?.textContent ?? null);
}

export async function leaveControl({ page }) {
  await page.mouse.move(1, 1);
}

export const stateHook = {
  matches: region => rowTipFixtureFor(region) !== null,
  plan(region) {
    const entry = rowTipFixtureFor(region);
    if (!entry) return null;
    return {
      query: {},
      label: "live seeded header, hover " + entry.control,
      setup: args => hoverControl({ ...args, control: entry.control }),
      restore: leaveControl,
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: entry.template }),
    };
  },
};
