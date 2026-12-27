// The shared measurement seed is read-only. View settings does not write;
// a real stash receipt is exercised on a separate disposable copy by acceptance.
export const stateHook = {
  matches: region => region.id === "s03.view-settings.view-settings",
  plan() {
    return { query: {}, label: "live seeded default, View settings opened by its own control",
      async setup({ page }) { await page.locator("[data-vs-btn]").click(); },
      async verify({ page }) { await page.locator("#r33-view").waitFor(); },
    };
  },
};
