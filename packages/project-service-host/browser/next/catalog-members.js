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

// Project-lifetime coordinator: closing the panel does not abandon a write or
// discard an uncertain invitation's key. Only an authoritative read enables edits.
export function createCatalogMembers({ client, projectId, actorId, allowed, signal, recheckAccess, newKey = () => crypto.randomUUID() }) {
  const listeners = new Set(), keys = new Map();
  let generation = 0, pending;
  let state = { snapshot: null, busy: false, message: "", draft: { email: "", role: "researcher" }, revision: 0 };
  const publish = patch => {
    if (signal.aborted) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener(state);
  };
  const live = epoch => !signal.aborted && allowed() && epoch === generation;
  async function read(epoch) {
    const project = await client.project(signal, false);
    if (!live(epoch)) return null;
    if (!["owner", "administrator"].includes(project.currentUserRole)) {
      await recheckAccess();
      throw new Error("Catalog Producer access changed");
    }
    const members = await client.members(signal);
    if (!live(epoch)) return null;
    if (members.filter(member => member.role === "owner").length !== 1 ||
        members.find(member => member.userId === actorId)?.role !== project.currentUserRole) {
      await recheckAccess();
      throw new Error("Catalog membership changed");
    }
    const invitations = await client.invitations(signal);
    return live(epoch) ? { members, invitations } : null;
  }
  const refused = error => [401, 403].includes(error?.status);
  async function reread(epoch) {
    try { return await read(epoch); }
    catch (error) {
      if (live(epoch) && refused(error)) await recheckAccess();
      return null;
    }
  }
  function run(operation) {
    if (pending || !live(generation)) return pending;
    const epoch = generation;
    publish({ busy: true, message: "" });
    pending = Promise.resolve().then(async () => {
      if (!live(epoch)) return;
      await operation(epoch);
    }).finally(() => {
      pending = undefined;
      publish({ busy: false });
    });
    return pending;
  }
  function refresh() {
    if (pending) return pending;
    return run(async epoch => {
      publish({ snapshot: null, message: "Reading shared members…" });
      const snapshot = await reread(epoch);
      if (live(epoch)) publish({ snapshot, message: snapshot ? "" : "Could not read shared members. Retry to check current access." });
    });
  }
  function invite(email, role) {
    if (pending || !state.snapshot || !live(generation)) return;
    let command;
    try { command = catalogInviteCommand(email, role, newKey()); }
    catch (error) { publish({ message: membershipFailure(error, "invite") }); return; }
    const intent = JSON.stringify([command.email, role]);
    const retrying = keys.has(intent);
    const key = keys.get(intent) ?? command.idempotencyKey;
    keys.set(intent, key);
    return run(async epoch => {
      let receipt, failure;
      try { receipt = await client.inviteByEmail(command.email, role, key, signal); }
      catch (error) { failure = error; }
      if (!live(epoch)) return;
      // Definitive refusals did not dispatch a successful invitation; uncertain
      // transport/receipt failures retain the same key across reopen and retry.
      if (!retrying && failure?.status >= 400 && failure.status < 500 && failure.status !== 408) keys.delete(intent);
      if (refused(failure)) await recheckAccess();
      const snapshot = await reread(epoch);
      if (!live(epoch)) return;
      const confirmed = receipt && snapshot && (snapshot.invitations.some(row =>
        row.id === receipt.id && row.role === receipt.role && row.invitee.id === receipt.invitee.id) ||
        snapshot.members.some(row => row.userId === receipt.invitee.id));
      if (confirmed) keys.delete(intent);
      publish({ snapshot, revision: state.revision + 1,
        ...(confirmed && { draft: { email: "", role: "researcher" } }),
        message: confirmed ? "Invitation confirmed." : membershipFailure(retrying && failure?.status === 404 ? undefined : failure, "invite") });
    });
  }
  function changeRole(member, role) {
    if (pending || !live(generation) || !state.snapshot) return;
    const current = state.snapshot.members.find(row => row.userId === member.userId);
    if (current !== member || current.role === role) return;
    try { catalogRoleCommand(current, role, projectId); }
    catch (error) { publish({ message: membershipFailure(error, "role") }); return; }
    return run(async epoch => {
      let failure;
      try { await client.changeMemberRole(current, role, signal); }
      catch (error) { failure = error; }
      if (!live(epoch)) return;
      if (refused(failure) || current.userId === actorId) await recheckAccess();
      const snapshot = await reread(epoch);
      if (!live(epoch)) return;
      const saved = snapshot?.members.find(row => row.userId === current.userId);
      const confirmed = !failure && saved?.role === role && saved.version > current.version;
      publish({ snapshot, revision: state.revision + 1,
        message: confirmed ? "Role changed." : membershipFailure(failure, "role") });
    });
  }
  return {
    refresh, invite, changeRole,
    state: () => state,
    setDraft(email, role) { if (!pending && live(generation)) state = { ...state, draft: { email, role } }; },
    subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener); },
    accessChanged() {
      if (allowed()) return;
      generation += 1;
      keys.clear();
      publish({ snapshot: null, message: "", draft: { email: "", role: "researcher" } });
    },
  };
}
