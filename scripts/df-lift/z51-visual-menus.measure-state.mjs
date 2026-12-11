// DF-51: the visual menus open on the live seeded default; each region's own
// app.setup clicks the card's ⋯ or + Visual (and Change type…) as r36's state does.
export const stateHook = {
  matches: region => /^s03\.dfz-z51-/u.test(region.id),
  plan() {
    return { query: {}, label: "live seeded default, menu opened by its own control" };
  },
};
