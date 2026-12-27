// The Research routes live on the same front door as Authoring. Use the
// Research session's CSRF token only after matching its person to this page.
import { uuid } from "./setting-controller.js";

export const catalogUnavailable = "The shared VERA catalog is unavailable on this host.";
const roles = ["owner", "administrator", "editor", "researcher", "viewer"];
export const catalogProducer = role => role === "owner" || role === "administrator";
const catalogVersion = value => Number.isSafeInteger(value) && value > 0;

export function createCatalogSettingsClient({ projectId, actorId, request = fetch }) {
  const path = "/api/projects/" + projectId;
  async function ask(url, signal, method = "GET", body, readRefusal = false) {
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
      const refusal = readRefusal ? (await response.json().catch(() => null))?.error : undefined;
      throw Object.assign(new Error("Catalog request refused"), { status: response.status, refusal });
    }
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
  return {
    settings(suffix, signal, method, body) {
      return ask(path + suffix, signal, method, body);
    },
    async project(signal, archived) {
      const projects = await ask("/api/projects" + (archived ? "?state=archived" : ""), signal);
      return checkProject(projects.find(project => project?.id === projectId));
    },
    async keywords(signal) {
      const result = await ask(path + "/keywords", signal);
      if (result?.projectId !== projectId || result.currentUserId !== actorId ||
          !Array.isArray(result.keywords) || !result.keywords.every(validKeyword)) throw new Error("Invalid keyword catalog");
      return result.keywords;
    },
    async createKeyword(body) {
      // Research creates the keyword and its optional phrases in one transaction.
      const result = await ask(path + "/keywords", undefined, "POST", body, true);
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
      return members.map(({ userId, role, version, displayName }) => ({ userId, role, version, displayName }));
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
