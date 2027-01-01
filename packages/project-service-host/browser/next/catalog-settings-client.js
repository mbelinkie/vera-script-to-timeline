// The Research routes live on the same front door as Authoring. Use the
// Research session's CSRF token only after matching its person to this page.
import { uuid } from "./setting-controller.js";
import { catalogInviteCommand, catalogRoleCommand, readCatalogInvitation, readCatalogInvitations } from "./catalog-members.js";

export const catalogUnavailable = "The shared VERA catalog is unavailable on this host.";
const roles = ["owner", "administrator", "editor", "researcher", "viewer"];
export const catalogProducer = role => role === "owner" || role === "administrator";
const catalogVersion = value => Number.isSafeInteger(value) && value > 0;
const nonnegativeInteger = value => Number.isSafeInteger(value) && value >= 0;
export const rightsBasisLabels = Object.freeze({
  fair_use: "Fair use (research and commentary)",
  licensed_or_public_domain: "Licensed or public domain",
  permission_on_file: "Permission on file",
});

export function createCatalogSettingsClient({ projectId, actorId, request = fetch }) {
  const path = "/api/projects/" + projectId;
  async function ask(url, signal, method = "GET", body, expectedStatus) {
    if (!uuid(actorId) || !uuid(projectId)) throw new Error("No verified catalog session");
    const timeout = AbortSignal.timeout(12_000);
    const shared = { credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
    const session = await request("/api/session", shared);
    const identity = session.ok ? await session.json() : null;
    if (identity?.authenticated !== true || identity.user?.id !== actorId ||
        typeof identity.csrfToken !== "string" || !identity.csrfToken.trim()) throw new Error("Catalog session changed");
    const response = await request(url, { ...shared, method, headers: { "X-VERA-CSRF": identity.csrfToken,
      ...(body && { "Content-Type": "application/json" }) }, ...(body && { body: JSON.stringify(body) }) });
    if (!response.ok) {
      const refusal = (await response.json().catch(() => null))?.error;
      throw Object.assign(new Error("Catalog request refused"), { status: response.status, code: refusal?.code, refusal });
    }
    if (expectedStatus !== undefined && response.status !== expectedStatus) throw new Error("Invalid catalog receipt status");
    return response.status === 204 ? null : response.json();
  }
  function checkProject(project) {
    if (project?.id !== projectId || !catalogVersion(project.version) || typeof project.name !== "string" ||
        !roles.includes(project.currentUserRole)) {
      throw new Error("Invalid catalog project");
    }
    return project;
  }
  function validKeyword(keyword) {
    return keyword?.projectId === projectId && uuid(keyword.id) && typeof keyword.label === "string" &&
      typeof keyword.enabled === "boolean" && (keyword.description === undefined || typeof keyword.description === "string") &&
      Array.isArray(keyword.aliases) && keyword.aliases.every(alias => typeof alias?.phrase === "string" &&
        typeof alias.language === "string" && typeof alias.normalizedPhrase === "string" && typeof alias.enabled === "boolean");
  }
  function checkRights(value) {
    const confirmed = value?.state === "confirmed";
    const evidence = confirmed ?
      catalogVersion(value.version) && typeof value.basis === "string" && Object.hasOwn(rightsBasisLabels, value.basis) &&
        uuid(value.confirmedBy?.userId) && typeof value.confirmedBy.displayName === "string" &&
        typeof value.confirmedAt === "string" && Number.isFinite(Date.parse(value.confirmedAt)) :
      value?.state === "not_confirmed" && value.version === 0 &&
        value.basis === undefined && value.confirmedBy === undefined && value.confirmedAt === undefined;
    if (value?.projectId !== projectId || !nonnegativeInteger(value.exportsCovered) || !evidence) {
      throw new Error("Invalid catalog rights basis");
    }
    return value;
  }
  return {
    async rightsBasis(signal) {
      return checkRights(await ask(path + "/rights-basis", signal));
    },
    async confirmRightsBasis(command, signal) {
      const saved = checkRights(await ask(path + "/rights-basis", signal, "PUT", command));
      if (saved.basis !== command.basis || saved.version !== command.expectedVersion + 1 ||
          saved.previousExportsCovered !== command.expectedExportsCovered || saved.confirmedBy.userId !== actorId) {
        throw new Error("Unconfirmed catalog rights basis");
      }
      return saved;
    },
    settings(suffix, signal, method, body) {
      return ask(path + suffix, signal, method, body);
    },
    async project(signal, archived) {
      const projects = await ask("/api/projects" + (archived ? "?state=archived" : ""), signal);
      return checkProject(projects.find(project => project?.id === projectId));
    },
    /** The keywords, with how far their match counts have got. */
    async keywordCatalog(signal) {
      const result = await ask(path + "/keywords", signal);
      if (result?.projectId !== projectId || result.currentUserId !== actorId ||
          !Array.isArray(result.keywords) || !result.keywords.every(validKeyword)) throw new Error("Invalid keyword catalog");
      const number = value => nonnegativeInteger(value) ? value : 0;
      return { keywords: result.keywords, version: result.keywordSetVersion, updating: result.counts?.updating === true,
        pending: number(result.counts?.pendingSourceCount), failed: number(result.counts?.failedSourceCount) };
    },
    /** suffix "" turns a keyword on or off; "/details" saves its words. */
    async changeKeyword(keyword, suffix, body) {
      const result = await ask(path + "/keywords/" + encodeURIComponent(keyword.id) + suffix, undefined, "PATCH",
        { ...body, expectedKeywordVersion: keyword.version });
      if (result?.projectId !== projectId || !validKeyword(result.keyword) || result.keyword.id !== keyword.id) throw new Error("Invalid keyword receipt");
      return result.keyword;
    },
    async createKeyword(body) {
      // Research creates the keyword and its optional phrases in one transaction.
      const result = await ask(path + "/keywords", undefined, "POST", body);
      if (result?.projectId !== projectId || !validKeyword(result.keyword)) throw new Error("Invalid keyword receipt");
      return result.keyword;
    },
    async members(signal) {
      const members = await ask(path + "/members", signal);
      if (!Array.isArray(members) || members.some(person => person?.projectId !== projectId || !uuid(person.userId) ||
          !roles.includes(person.role) || !catalogVersion(person.version) || typeof person.displayName !== "string" ||
          !person.displayName.trim()) || new Set(members.map(person => person.userId)).size !== members.length) {
        throw new Error("Invalid catalog roster");
      }
      return members.map(({ userId, role, version, displayName }) => ({ projectId, userId, role, version, displayName }));
    },
    async invitations(signal) {
      return readCatalogInvitations(await ask(path + "/invitations?names=1&inviteeNames=1", signal), projectId);
    },
    async inviteByEmail(email, role, idempotencyKey, signal) {
      const command = catalogInviteCommand(email, role, idempotencyKey);
      const saved = readCatalogInvitation(
        await ask(path + "/members/by-email", signal, "POST", command, 201), projectId);
      // A replay may return the original pending receipt even after acceptance.
      // The caller must reconcile the current list/roster; never infer admission.
      if (saved.role !== command.role || saved.state !== "pending" ||
          saved.invitee.id === actorId || saved.invitedEmail !== undefined) {
        throw new Error("Unconfirmed catalog invitation");
      }
      return saved;
    },
    async changeMemberRole(member, role, signal) {
      const command = catalogRoleCommand(member, role, projectId);
      await ask(path + "/members/" + encodeURIComponent(member.userId), signal, "PATCH", command, 204);
    },
    async transfer(targetUserId, expectedOwnerVersion, expectedTargetVersion, signal) {
      const receipt = await ask(path + "/members/transfer", signal, "POST",
        { targetUserId, expectedOwnerVersion, expectedTargetVersion });
      if (receipt !== null) throw new Error("Invalid ownership transfer receipt");
    },
    async patch(suffix, project, fields, signal, idempotencyKey = crypto.randomUUID()) {
      return checkProject(await ask(path + suffix, signal, "PATCH", {
        ...fields, expectedVersion: project.version, idempotencyKey,
      }));
    },
  };
}
