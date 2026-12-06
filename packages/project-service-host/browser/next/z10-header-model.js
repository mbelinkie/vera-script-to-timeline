// A saved snapshot, not a live synchronization or presence feed.
const roles = {
  producer: ["Producer", "Your role: Producer"],
  editor: ["Editor", "Your role: Editor"],
  viewer: ["Viewer · read only", "Your role: Viewer, read only"],
};

export function headerModel(receipt) {
  const context = receipt.headerContext;
  const role = Object.hasOwn(roles, context?.role) ? context.role : null;
  return {
    title: receipt.project.title,
    role,
    memberCount: role === "producer" && Number.isSafeInteger(context?.memberCount) &&
      context.memberCount > 0 ? context.memberCount : null,
    account: context?.mode === "local" ? "Local browser" : "Account",
    accountInitials: context?.mode === "local" ? "LB" : "A",
    saveStatus: role === "viewer" ? "" : "Saved",
    presence: null,
  };
}

export function headerLabels(model, viewport) {
  const [role, roleLabel] = Object.hasOwn(roles, model.role) ? roles[model.role] :
    ["Read only", "Your role: unavailable; read only"];
  const count = model.memberCount;
  return {
    role, roleLabel,
    context: viewport === "1280x800" && model.role === "producer" && Number.isSafeInteger(count) && count > 0
      ? `Timeline project · ${count} ${count === 1 ? "member" : "members"}` : "Timeline project",
    projectLabel: `Project: ${model.title}. Switch Script to Timeline project`,
    saveLabel: model.saveStatus ? `Save status: ${model.saveStatus}` : "",
  };
}
