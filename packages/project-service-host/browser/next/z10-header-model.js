// A saved snapshot, not a live synchronization or presence feed.
const receiptRoles = new Set(["producer", "editor", "viewer"]);
const roles = {
  producer: ["Producer", "Your role: Producer"],
  editor: ["Editor", "Your role: Editor"],
  researcher: ["Researcher · read only", "Your role: Researcher, read only"],
  viewer: ["Viewer · read only", "Your role: Viewer, read only"],
};

export function headerModel(receipt) {
  const context = receipt.headerContext;
  // Researcher is a presentation role only; the current authorized receipt
  // contract has three roles. Never infer a role or grant membership here.
  const role = receiptRoles.has(context?.role) ? context.role : null;
  return {
    title: receipt.project.title,
    role,
    memberCount: role === "producer" && Number.isSafeInteger(context?.memberCount) &&
      context.memberCount > 0 ? context.memberCount : null,
    account: context?.mode === "local" ? "Local browser" : "Account",
    accountInitials: context?.mode === "local" ? "LB" : "A",
    saveStatus: role === "viewer" || role === null ? "" : "Saved",
    presence: null,
  };
}

export function headerLabels(model) {
  const [role, roleLabel] = Object.hasOwn(roles, model.role) ? roles[model.role] :
    ["Read only", "Your role: unavailable; read only"];
  return {
    role, roleLabel,
    saveLabel: model.saveStatus ? `Save status: ${model.saveStatus}` : "",
  };
}
