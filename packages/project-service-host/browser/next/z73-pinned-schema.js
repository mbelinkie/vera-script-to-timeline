// The real Authoring UI loads the existing host-pinned metadata. Keep this
// HTTP dependency out of the pure Table model and shared writing controller.
// Missing metadata remains unavailable rather than substituting a revision.
export const pinnedTableSchema = typeof window === "undefined" ? undefined :
  await import("/ev24-table-schema.js").then(module => module.default, () => undefined);
