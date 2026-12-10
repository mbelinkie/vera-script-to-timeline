// DF-50: the typing regions are the live seeded default; the region's own app.setup
// focuses the first row's narration where a state needs it.
export const stateHook = {
  matches: region => /^s03\.dfz-z50-/u.test(region.id),
  plan(region) {
    return { query: {}, label: region.id.endsWith(".focused") ? "seeded default, narration focused" : "live seeded default" };
  },
};
