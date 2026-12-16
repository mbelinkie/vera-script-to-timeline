// DF-61: project the writer's acknowledged state, not its last message or
// revision number. A receipt-only fallback is presentation, never authority.
export function savePresentation(state, fallback = "") {
  if (!state) return { label: fallback, tone: fallback ? "saved" : "none", retry: false };
  switch (state.save) {
    case "saved": return { label: "Saved", tone: "saved", retry: false };
    case "saving": return { label: "Saving…", tone: "saving", retry: false };
    case "failed": return { label: "Sync failed", tone: "failed", retry: state.writable === true };
    case "conflict":
    case "uncertain": return { label: "Sync failed", tone: "failed", retry: false };
    default: return { label: "", tone: "none", retry: false };
  }
}
