// DF-52: the bracket-drag regions are the live seeded default (a writable local
// Producer); each region's own app.setup focuses or hovers the bracket.
export const stateHook = {
  matches: region => /^s03\.dfz-z52-/u.test(region.id),
  plan(region) {
    // Each region carries its own design window and steps: only the default screen.
    if (region.state !== undefined && region.state !== "s03.default") return null;
    return { query: {}, label: "seeded default, bracket " + (region.id.endsWith(".hover") ? "hovered" : "focused") };
  },
};
