import { verifyTemplate } from "./measure-region.mjs";

const queries = { default: {}, "thumbs-off": { thumbs: "0" }, "text-small": { text: "small" } };

// Some registrations carry no `state`: the gate must scroll the card into view for
// its design self-capture, so the view variant is read from the id.
export const withState = region => region.state ? region : { ...region, state: "s03." + region.id.split(".").at(-1) };

export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z31-"),
  plan(region) {
    const state = withState(region).state.slice("s03.".length);
    // The live seed is enrolled as a producer; a query cannot confer viewer
    // permissions. Do not measure a synthetic or default substitute.
    if (!Object.hasOwn(queries, state)) return null;
    const template = region.app.selector.includes('[data-z31-kind="primary"]')
      ? "z31-footage-narrated" : "z31-footage-wordless";
    return {
      query: { ...queries[state] },
      label: "live saved footage " + state,
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template }),
    };
  },
};

// Whole-card crops deep in the script must be visible in the real scroller.
// Use native scrolling only, never change styles or shrink the crop. The
// existing comparator and screenshot implementation remain unchanged.
async function revealWholeCard(page, selector, side) {
  const { assertUnique } = await import("./measure-region.mjs");
  await assertUnique(page, selector, side);
  await page.locator(selector).evaluate(el => el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }));
  await assertWholeCardVisible(page, selector, side);
}

async function assertWholeCardVisible(page, selector, side) {
  const geometry = await page.locator(selector).evaluate(el => {
    const rect = el.getBoundingClientRect();
    let left = 0, top = 0, right = globalThis.innerWidth, bottom = globalThis.innerHeight;
    for (let ancestor = el.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const css = globalThis.getComputedStyle(ancestor);
      const bounds = ancestor.getBoundingClientRect();
      if (["auto", "scroll", "hidden", "clip"].includes(css.overflowX)) {
        left = Math.max(left, bounds.left + ancestor.clientLeft);
        right = Math.min(right, bounds.left + ancestor.clientLeft + ancestor.clientWidth);
      }
      if (["auto", "scroll", "hidden", "clip"].includes(css.overflowY)) {
        top = Math.max(top, bounds.top + ancestor.clientTop);
        bottom = Math.min(bottom, bounds.top + ancestor.clientTop + ancestor.clientHeight);
      }
    }
    // Subpixel edge rounding only; no geometry/pixel comparator tolerance.
    return { visible: Math.round(rect.left) >= Math.round(left) && Math.round(rect.top) >= Math.round(top)
      && Math.round(rect.right) <= Math.round(right) && Math.round(rect.bottom) <= Math.round(bottom),
      root: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      clip: { left, top, right, bottom } };
  });
  if (!geometry.visible) throw new Error(side + " whole footage crop is clipped: " + selector + " " + JSON.stringify(geometry));
}

export async function measureFootageReference({ browser, server, inputs, staged, page, region: registered, viewport, fixture }) {
  const region = withState(registered);
  const { openDesign, pauseClock, settle } = await import("../visual-fidelity-capture.mjs");
  const { designSideOf } = await import("../visual-fidelity.mjs");
  const { measureCapturedRegion } = await import("./measure-region.mjs");
  const existing = new Set(browser.contexts());
  try {
    const stateFrame = inputs.states.states.find(s => s.id === region.state)?.frame;
    const opened = await openDesign(browser, server, inputs.references, staged,
      designSideOf(region, inputs.states), viewport, stateFrame);
    await pauseClock(opened.page);
    const ready = await settle(opened.page, stateFrame);
    if (!ready.stable) throw new Error("locked footage screen did not settle: " + region.id);
    await revealWholeCard(opened.page, region.design.selector, "design");
    await revealWholeCard(page, region.app.selector, "app");
    const result = await measureCapturedRegion({ designPage: opened.page, appPage: page,
      region, viewport, fixture, designReadySelector: stateFrame });
    await assertWholeCardVisible(opened.page, region.design.selector, "design");
    await assertWholeCardVisible(page, region.app.selector, "app");
    return result;
  } finally {
    for (const context of browser.contexts()) if (!existing.has(context)) await context.close();
  }
}
