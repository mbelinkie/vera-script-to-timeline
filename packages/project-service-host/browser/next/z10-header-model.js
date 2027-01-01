import { isAuthoringRole, isAuthoringReadOnly } from "./authoring-role.js";

// A saved snapshot, not a live synchronization or presence feed.
const roles = {
  producer: ["Producer", "Your role: Producer"],
  editor: ["Editor", "Your role: Editor"],
  researcher: ["Researcher · read only", "Your role: Researcher, read only"],
  viewer: ["Viewer · read only", "Your role: Viewer, read only"],
};

// Only the account reader's verified custom header pair can authorize sign-out.
// Never forward a local enrollment proof or infer permission from project role.
export function accountSignOutHeaders(receipt) {
  const headers = receipt.requestHeaders;
  if (receipt.headerContext?.mode !== "account" || headers?.["X-VERA-Authoring"] !== "1" ||
      typeof headers["X-VERA-CSRF"] !== "string" || !headers["X-VERA-CSRF"].trim() ||
      Object.hasOwn(headers, "X-VERA-Session")) return null;
  return { "X-VERA-Authoring": "1", "X-VERA-CSRF": headers["X-VERA-CSRF"] };
}

export function headerModel(receipt) {
  const context = receipt.headerContext;
  // Never infer a role or grant membership from presentation data.
  const role = isAuthoringRole(context?.role) ? context.role : null;
  const local = context?.mode === "local", signedIn = context?.mode === "account";
  const accountName = signedIn ? context.accountName?.trim() : "";
  const initials = accountName?.split(/\s+/u).slice(0, 2).map(part => [...part][0]).join("").toUpperCase();
  return {
    title: receipt.project.title,
    role,
    memberCount: role === "producer" && Number.isSafeInteger(context?.memberCount) &&
      context.memberCount > 0 ? context.memberCount : null,
    account: local ? "Local browser" : signedIn ? accountName || "Account" : "Account unavailable",
    accountEmail: signedIn ? context.accountEmail ?? "" : "",
    downtimeEditorPath: signedIn ? context.downtimeEditorPath : undefined,
    accountInitials: local ? "LB" : signedIn ? initials || "A" : "?",
    canSignOut: accountSignOutHeaders(receipt) !== null,
    canOpenYourSettings: signedIn && receipt.youtubeCommentsSettings?.available() === true,
    saveStatus: isAuthoringReadOnly(role) ? "" : "Saved",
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
