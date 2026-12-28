import { answer, provisionZ74, rowId } from "./z74-transitions-fixture.mjs";

const panel = "[data-z74-transition-panel]";
const divider = from => `[data-z20-gap-from="${rowId(from)}"]`;
// The row before each state's cut. 3b has no app counterpart; its region says why.
const dividers = { "1a": 1, "1b": 1, "2a": 2, "2b": 3, "3a": 4, "builds-today": 1 };
// Opening the panel, or the project's list, asks the host what it offers. That read is a POST.
const readPosts = [/^\/authoring\/projection$/u];
const stateOf = region => region.state?.startsWith("s18.") ? region.state.slice(4) : null;

// Each state is reached with an author's own clicks on a separate saved project.
export const stateHook = {
  matches: region => stateOf(region) !== null,
  plan(region) {
    const state = stateOf(region);
    if (state === "4a") return {
      query: {}, label: "isolated saved transitions, the project's list in Project settings",
      provisionFixture: provisionZ74.both, readPosts,
      async setup({ page }) {
        await page.locator("[data-gear]").click();
        await page.locator('[data-set-sub="trlist"]').click();
        await page.getByRole("button", { name: "Remove Cross Dissolve", exact: true }).click();
      },
      async verify({ page }) { await page.getByRole("button", { name: "Remove from list", exact: true }).waitFor(); },
      async restore({ page }) { await page.keyboard.press("Escape"); },
    };
    const from = dividers[state];
    if (!from) return null;
    const saved = from > 1;
    return {
      query: {}, label: "isolated saved transitions, opened from the divider", provisionFixture: provisionZ74[saved ? from : "none"],
      readPosts,
      async setup({ page }) {
        await page.route("**/authoring/projection", async route => {
          // The browser's own same-origin headers, which an intercepted request leaves out.
          const headers = { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin", origin: new URL(page.url()).origin };
          const response = await route.fetch({ headers }), body = route.request().postDataJSON();
          const value = await response.json();
          if (!response.ok()) throw Error("projection " + response.status() + " " + JSON.stringify(value));
          await route.fulfill({ response, json: body.includeTransitionMenu ? answer(value, body, { edgeWipe: state !== "builds-today" }) : value });
        });
        const open = page.locator(`${divider(from)} [data-z20-gap-action="${saved ? "edit" : "add"}-transition"]`);
        await open.focus();
        if (state === "1a") return;
        await open.click();
        await page.locator(panel + (saved ? " .z74-done" : " .z74-choice")).first().waitFor();
      },
      async verify({ page }) {
        if (await page.locator(panel).count() !== (state === "1a" ? 0 : 1)) throw Error("wrong S18 panel for " + state);
      },
      async restore({ page }) { if (state !== "1a") await page.locator(panel + " .z74-close").click(); },
    };
  },
};
