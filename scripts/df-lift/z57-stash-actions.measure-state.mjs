// DF-57: the row actions menu is the live seeded default; the region's own app.setup
// opens the first row's ⋯. Nothing here stashes: the seeded project stays unchanged.
export const stateHook = {
  matches: region => /^s03\.dfz-z57-/u.test(region.id),
  plan() {
    return { query: {}, label: "seeded default, first row's ⋯ open" };
  },
};
