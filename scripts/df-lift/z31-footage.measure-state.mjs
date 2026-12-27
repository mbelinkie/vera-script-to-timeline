import assert from "node:assert/strict";
import { verifyTemplate } from "./measure-region.mjs";

// Regions with no `state` name their view variant in the id's last part.
export const footageVariant = region => region.id.split(".").at(-1);

export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z31-"),
  plan(region) {
    const state = footageVariant(region);
    // The Footage renderer has no real presentation-setting input yet.
    // A narration-only fixture query must not certify a Footage variant.
    if (state !== "default") return null;
    // K1 and K2 have actual saved card threads in the canonical account seed.
    // Local enrollment cannot read them; do not manufacture the design's Research count.
    const signedIn = /-k[12]\.default$/u.test(region.id);
    const template = region.app.selector.includes('[data-z31-kind="primary"]')
      ? "z31-footage-narrated" : signedIn ? "z31-footage-wordless-comment" : "z31-footage-wordless";
    return {
      query: {},
      ...(signedIn ? { signedIn: true } : {}),
      label: "live saved footage " + state + (signedIn ? " (account card thread)" : ""),
      async verify(args) {
        await verifyTemplate({ ...args, selector: region.app.selector, template });
        if (signedIn) {
          const marker = args.page.locator(region.app.selector).locator("[data-cmt-marker]");
          assert.equal(await marker.count(), 1, "saved card thread marker");
          assert.equal(await marker.innerText(), "❝ 1", "one saved script thread, not message or Research count");
        }
      },
    };
  },
};
