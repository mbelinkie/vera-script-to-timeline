import { verifyTemplate } from "./measure-region.mjs";
import { provisionZ72Fixture, provisionZ72MismatchFixture } from "./z72-lower-third-fixture.mjs";

const panel = "[data-z72-panel]";
export const fieldsRegionId = "s17.dfz-z72-fields";
export const unavailableRegionId = "s17.dfz-z72-lookup-unavailable";
export const missingRegionId = "s17.dfz-z72-template-missing";
// A whole state, or a part of its open panel compared on its own.
const shows = (region, id) => region.id === id || region.id.startsWith(id + ".");

async function openFields(page) {
  await page.locator("[data-z33-card][data-z33-template-revision]").click();
  await page.locator(panel).waitFor();
}

// The host serves its schema module without the automatic text, as it does when it can't read the template.
async function withoutLookup(page) {
  await page.route("**/ev24-lower-third-schema.js", async route => {
    const response = await route.fetch();
    const schema = JSON.parse((await response.text()).replace(/^export default /u, "").replace(/;\n$/u, ""));
    delete schema.automatic;
    await route.fulfill({ response, body: `export default ${JSON.stringify(schema)};\n` });
  });
  await page.reload();
  await page.locator('#next-frame[data-state="ready"]').waitFor();
}

// Each state is the panel an author reaches from a saved lower third, not the read-only preview.
export const stateHook = {
  matches: region => region.id.startsWith("s17.dfz-z72-"),
  plan(region) {
    if (region.id === missingRegionId) return {
      query: {},
      label: "isolated saved lower third whose template VERA doesn't have",
      provisionFixture: provisionZ72MismatchFixture,
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z72-template-missing" }),
    };
    const unavailable = shows(region, unavailableRegionId);
    if (!unavailable && !shows(region, fieldsRegionId)) return null;
    return {
      query: {},
      label: "isolated saved lower third, opened from its card" + (unavailable ? ", without the automatic text" : ""),
      provisionFixture: provisionZ72Fixture,
      async setup({ page }) {
        if (unavailable) await withoutLookup(page);
        await openFields(page);
      },
      async verify(args) {
        await verifyTemplate({ ...args, selector: panel, template: "z70-floating-shell" });
        await verifyTemplate({ ...args, selector: panel + ' > [data-df-family="z72-fields"]',
          template: unavailable ? "z72-fields-lookup-unavailable" : "z72-fields-default" });
        if (await args.page.locator("[data-z70-dark-panel]").count()) throw Error("Z72 must be the only floating panel");
      },
      async restore({ page }) { await page.locator(panel + ' [data-f="fclose"]').click(); },
    };
  },
};
