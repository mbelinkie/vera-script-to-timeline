import { selectText } from "./select-text.mjs";
import { verifyTemplate } from "./measure-region.mjs";

const prefix = "s03.dfz-z51-selection.";
const first = '#z20-script [data-prose="6935a008-6127-5892-81f6-f49e614efb86"]';
const second = '#z20-script [data-prose="1c101240-9434-5ef3-93ec-34b36bcfc578"]';
const toolbar = "[data-cmt-selbar]";
const menu = "[data-z51-selection-menu]";
const states = {
  middle: [7, 18], start: [0, 18], end: [327, "end"], whole: [0, "end"],
  "role-viewer": [7, 18], "invalid.role-viewer": [327, 8, true],
  menu: [7, 18], "menu-single": [7, 10],
};

// Real role gating remains in resolveState. Never substitute a producer for a Viewer.
export function selectionPlan(region) {
  const name = region.id.slice(prefix.length);
  if (!Object.hasOwn(states, name)) return null;
  const [start, end, cross] = states[name];
  const isMenu = name.startsWith("menu");
  return {
    query: {},
    label: "live seeded native selected words: " + name,
    async setup({ page }) {
      await selectText(page, page.locator(first), start, end, cross ? page.locator(second) : undefined);
      await page.locator(toolbar).waitFor();
      if (isMenu) {
        await page.locator(toolbar + ' [data-cmt-selbtn="visual"]').click();
        await page.locator(menu).waitFor();
      }
      await page.mouse.move(0, 0);
    },
    async verify({ page, viewport }) {
      await verifyTemplate({ page, viewport, selector: region.app.selector,
        template: isMenu ? "z51-menu" : "z51-selection-shell" });
      const keys = await page.locator(toolbar + " [data-cmt-selbtn]").evaluateAll(nodes =>
        nodes.map(node => node.getAttribute("data-cmt-selbtn")));
      if (isMenu) {
        if (keys.length || await page.locator(menu).count() !== 1) throw Error("selection menu is not exclusive");
        const heading = await page.locator(menu).getAttribute("aria-label");
        const expected = name === "menu-single" ? "Add a visual on “the”" : "Add a visual on “the” … “channel”";
        if (heading !== expected) throw Error("wrong selection heading: " + heading);
      } else if (name === "invalid.role-viewer") {
        if (keys.length || await page.locator(toolbar + " [role=status]").textContent() !== "Select words within one row") {
          throw Error("wrong invalid selected words state");
        }
      } else if (name === "role-viewer") {
        if (keys.join() !== "comment") throw Error("Viewer selection exposes editing");
      } else if (!keys.includes("visual")) throw Error("missing Add visual");
    },
  };
}

export const stateHook = {
  matches: region => /^s03\.dfz-z51-/u.test(region.id),
  plan(region) {
    if (region.id.startsWith(prefix)) return selectionPlan(region);
    return { query: {}, label: "live seeded default, menu opened by its own control" };
  },
};
