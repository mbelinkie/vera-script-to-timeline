import assert from "node:assert/strict";
import { assertUnique, verifyTemplate } from "./measure-region.mjs";

// The representative Wide card is several rows below the initial viewport.
// Scroll the actual card, not a replacement crop, after locked startup replay.
export async function prepareCameraCapture({ designPage, appPage, region, stateFrame }, settleScreen) {
  // The standalone Wide registrations replay the named state controls
  // and focuses the card because the fidelity gate cannot scroll a named region.
  const frame = stateFrame ?? (cameraState(region) ? "[data-frame]" : null);
  assert.ok(frame, "Z30 requires the locked design screen");
  if (!settleScreen) {
    const { pauseClock, settle } = await import("../visual-fidelity-capture.mjs");
    settleScreen = async (page, selector) => {
      await pauseClock(page);
      return settle(page, selector);
    };
  }
  assert.ok((await settleScreen(designPage, frame)).stable, "Z30 locked screen must settle before scrolling");
  const sides = [[designPage, region.design.selector, "design", "[data-scroller]"],
    [appPage, region.app.selector, "app", "#next-page-scroller"]];
  const position = async scroll => {
    for (const [page, selector, side, scrollerSelector] of sides) {
      await assertUnique(page, selector, side);
      const visible = await page.locator(selector).evaluate((el, { scroll, scrollerSelector }) => {
        const scroller = el.closest(scrollerSelector);
        if (!scroller) return false;
        if (scroll) el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
        const rect = el.getBoundingClientRect(), bounds = scroller.getBoundingClientRect();
        const win = el.ownerDocument.defaultView;
        return rect.width > 0 && rect.height > 0 &&
          rect.left >= Math.max(0, bounds.left) && rect.top >= Math.max(0, bounds.top) &&
          rect.right <= Math.min(win.innerWidth, bounds.right) && rect.bottom <= Math.min(win.innerHeight, bounds.bottom);
      }, { scroll, scrollerSelector });
      assert.ok(visible, `${side} Z30 whole card must be inside its scroller and viewport: ${selector}`);
    }
  };
  await position(true);
  return () => position(false);
}

export const cameraState = region => region.state ??
  ({ "s03.dfz-z30-oc-wide.default": "s03.default",
    "s03.dfz-z30-oc-wide.role-viewer": "s03.role-viewer" })[region.id] ?? null;

export const stateHook = {
  matches: region => /^s03\.dfz-z30-oc-(wide|tight)\./u.test(region.id),
  plan(region) {
    const state = cameraState(region);
    if (!["s03.default", "s03.role-viewer"].includes(state)) return null;
    const viewer = state === "s03.role-viewer";
    const framing = region.id.includes("-tight.") ? "tight" : "wide";
    return {
      query: viewer ? { "z30-state": "role-viewer" } : {},
      label: "saved full camera " + framing + (viewer ? " viewer" : ""),
      prepareCapture: prepareCameraCapture,
      verify: args => verifyTemplate({ ...args, selector: region.app.selector,
        template: "z30-oc-" + (viewer ? "viewer-" : "") + framing }),
    };
  },
};
