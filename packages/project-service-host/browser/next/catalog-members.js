// Catalog roles and receipts stay distinct from Authoring's projected roster.
// The Research service is the only membership writer.
import { uuid } from "./setting-controller.js";

export const assignableCatalogRoles = Object.freeze(["administrator", "editor", "researcher", "viewer"]);
export const isAssignableCatalogRole = role => assignableCatalogRoles.includes(role);
export const membershipRoleLabel = role => role === "owner" || role === "administrator" ? "Producer" :
  isAssignableCatalogRole(role) ? role[0].toUpperCase() + role.slice(1) : "";
export const toAuthoringMember = member => ({
  actorId: member.userId,
  role: member.role === "owner" || member.role === "administrator" ? "producer" : member.role,
  displayName: member.displayName,
  catalogMember: member,
});

const version = value => Number.isSafeInteger(value) && value > 0;
const nonblank = value => typeof value === "string" && !!value.trim();
const timestamp = value => typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value) &&
  Number.isFinite(Date.parse(value));
// Client sanity check only; the catalog validates the actual email schema.
const emailAddress = value => typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value);
const identity = value => uuid(value?.id) && typeof value.handle === "string" &&
  /^[a-z0-9_.]{2,32}$/u.test(value.handle) && !value.handle.includes("..") &&
  (value.displayName === undefined || (nonblank(value.displayName) && value.displayName.length <= 160));
const states = ["pending", "accepted", "rejected", "revoked", "expired"];

export function readCatalogInvitation(value, projectId) {
  if (!uuid(projectId) || !uuid(value?.id) || value.projectId !== projectId ||
      !nonblank(value.projectName) || value.projectName.length > 160 ||
      !identity(value.invitee) || !identity(value.inviter) || value.invitee.id === value.inviter.id ||
      !isAssignableCatalogRole(value.role) || !states.includes(value.state) || !version(value.version) ||
      !timestamp(value.expiresAt) || !timestamp(value.createdAt) || !timestamp(value.updatedAt) ||
      (value.invitedEmail !== undefined && !emailAddress(value.invitedEmail))) {
    throw new Error("Invalid catalog invitation");
  }
  // Retain only fields needed by the Members panel. Do not retain arbitrary
  // server fields or contacts from the accepted roster.
  return { id: value.id, projectId, invitee: { id: value.invitee.id, handle: value.invitee.handle,
    ...(value.invitee.displayName !== undefined && { displayName: value.invitee.displayName }) },
    ...(value.invitedEmail !== undefined && { invitedEmail: value.invitedEmail }),
    role: value.role, version: value.version, state: value.state, expiresAt: value.expiresAt };
}

export function readCatalogInvitations(value, projectId) {
  if (!uuid(projectId) || !Array.isArray(value)) throw new Error("Invalid catalog invitations");
  const entries = value.map(row => readCatalogInvitation(row, projectId));
  if (new Set(entries.map(row => row.id)).size !== entries.length) throw new Error("Duplicate catalog invitation");
  return entries.filter(row => row.state === "pending");
}

export function invitationName({ invitedEmail, invitee }) {
  return invitedEmail ?? invitee.displayName ??
    (/^user_[0-9a-f]{20}$/u.test(invitee.handle) ? "Email unavailable" : "@" + invitee.handle);
}

export function catalogInviteCommand(email, role, key) {
  const normalized = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!emailAddress(normalized) || !isAssignableCatalogRole(role) || !uuid(key)) {
    throw new TypeError("Enter a valid registered email address and role.");
  }
  return { email: normalized, role, idempotencyKey: key, expiresInDays: 7 };
}

export function catalogRoleCommand(member, role, projectId) {
  if (!uuid(projectId) || member?.projectId !== projectId || !uuid(member.userId) ||
      !version(member.version) || !isAssignableCatalogRole(member.role) || !isAssignableCatalogRole(role)) {
    throw new TypeError("This member’s role cannot be changed.");
  }
  return { role, expectedVersion: member.version };
}

// Known structured refusals only. No server HTML or unbounded error payload.
export function membershipFailure(error, action) {
  if (error?.status === 401 || error?.status === 403)
    return "The catalog refused this change. Check your current project access.";
  if (error?.status === 409) {
    if (action === "invite" && error.code === "conflict" &&
        error.refusal?.message === "This user is already a project member.")
      return "This person is already a project member. To change their access, use their role in the Members list.";
    if (action === "invite" && error.code === "conflict" &&
        error.refusal?.message === "A pending invitation already proposes another role.")
      return "A pending invitation already proposes another role. Check the current invitations.";
    return "Membership changed in another session. Review the refreshed list and try again.";
  }
  if (error?.status === 429) return "Too many sharing attempts. Try again in 10 minutes.";
  if (error instanceof TypeError && error.message === "Enter a valid registered email address and role.")
    return error.message;
  if (error?.status === 400) return action === "invite" ? "Enter a valid registered email address and role." :
    "The catalog refused the role change. Review the current members.";
  if (action === "invite" && error?.status === 404 && error.code === "member_account_unavailable")
    return "No eligible verified VERA account was found. Ask the recipient to verify their account or contact the account administrator. No invitation was sent.";
  return action === "invite" ? "Could not confirm the invitation. Check the current list before retrying." :
    "Could not confirm the role change. Check the current list before retrying.";
}
