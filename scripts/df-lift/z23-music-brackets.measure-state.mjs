// s03.default on the seeded saved bed. measure.mjs brings each part whole into view
// (revealWhole); the gate uses the regions' own app.setup steps.
export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z23-"),
  plan(region) {
    if (!region.id.endsWith(".default")) return null;
    const selector = region.app.selector;
    return {
      query: {},
      label: "saved music bed (rowAudioSpans) " + region.id.slice("s03.dfz-z23-".length),
      async verify({ page, viewport }) {
        const found = page.locator(selector);
        if (await found.count() !== 1) throw new Error("wrong seeded state: expected one saved music bracket part " + selector);
        const variant = await found.evaluate(el => el.getAttribute("data-df-variant"));
        if (variant !== viewport) throw new Error("wrong seeded state: music bracket part is not drawn for " + viewport);
      },
    };
  },
};
