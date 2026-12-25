import assert from "node:assert/strict";
import { provisionZ77Base, provisionZ77MissingCamera } from "./z77-prompter-fixture.mjs";

export const stateHook = {
  matches: region => /^s04\.dfz-z77-(column|actions)\.(base|missing-camera)$/u.test(region.id),
  plan(region) {
    const missing = region.id.endsWith(".missing-camera");
    const state = missing ? "missing-camera" : "base";
    return {
      query: { float: "prompter" },
      label: "isolated saved Prompter " + state,
      provisionFixture: missing ? provisionZ77MissingCamera : provisionZ77Base,
      async verify({ page }) {
        const root = page.locator('[data-z77-prompter="' + state + '"]');
        await root.waitFor({ state: "visible", timeout: 15000 });
        assert.equal(await page.locator(region.app.selector).count(), 1);
        assert.equal(await root.getByRole("button", { name: "Create prompter script" }).isEnabled(), true);
        assert.equal(await root.getByText("1 passage has no OC or VO yet", { exact: true }).count(), missing ? 1 : 0);
      },
    };
  },
};
