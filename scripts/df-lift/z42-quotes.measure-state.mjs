// The default saved project is measurable. Filter, caret, selection and
// simulated missing-picture/placement states are not live read-only actions.
export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z42-"),
  plan(region) {
    if (!region.id.endsWith(".default")) return null;
    return {
      query: {},
      label: "live authorized saved quote (picture not loaded in draft)",
      async verify({ page, viewport }) {
        const root = page.locator(region.app.selector);
        if (root.waitFor) await root.waitFor({ timeout: 30_000 });
        if (await root.count() !== 1 || await root.getAttribute("data-df-variant") !== viewport ||
            !await root.getAttribute("data-z42-project") || !await root.getAttribute("data-z42-card")) {
          throw Error("wrong seeded state: Z42 authorized quote or viewport");
        }
      },
    };
  },
};
