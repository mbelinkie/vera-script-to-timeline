export const stateHook = {
  matches: region => region.id === "s03.dfz-z43-library.empty" ||
    region.id === "s03.dfz-z43-library.media",
  // The populated Harbor Lights seed cannot attest either state. Explicit
  // fixture renderer tests are not live seeded measurement evidence.
  plan() { return null; },
};
