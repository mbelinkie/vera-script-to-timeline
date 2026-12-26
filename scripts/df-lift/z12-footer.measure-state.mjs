// #1921: the footer is measured against r36 with the approved Preview button. The live seeded default shows it as it is.
export const stateHook = {
  matches: region => region.id === "s03.dfz-footer.default",
  plan: region => region.state === "s03.1921-preview-button" ? { query: {}, label: "live seeded default" } : null,
};
