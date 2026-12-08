// This existing public, same-origin schema module has no project data and no
// write path. Its absence is unknown metadata, never an installation verdict.
// Node discovery/pure tests do not load browser-only HTTP modules.
export const pinnedLowerThirdSchema = typeof window === "undefined" ? undefined :
  await import("/ev24-lower-third-schema.js").then(module => module.default, () => undefined);
