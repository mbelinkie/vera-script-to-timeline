// The existing default seeded receipt. Real pointer actions are region routes;
// no fixture state or query switch is necessary.
export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z53-"),
  plan() { return { query: {}, label: "seeded local Producer, real card preview and cancellation" }; },
};
