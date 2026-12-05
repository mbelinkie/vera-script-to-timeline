const projectIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const digestPattern = /^sha256:[0-9a-f]{64}$/u;

/** Existing account session or local enrollment; never create a lease or write a document. */
export async function readProject(projectId, sessionProof, request = fetch) {
  if (typeof projectId !== "string" || !projectIdPattern.test(projectId)) {
    throw new Error("Invalid project link.");
  }
  const headers = { "X-VERA-Authoring": "1" };
  const get = (path) => request(path, {
    method: "GET", headers: { ...headers }, credentials: "same-origin", cache: "no-store",
    redirect: "error", signal: AbortSignal.timeout(12_000),
  });
  const account = await get("/authoring/account");
  const identity = await account.json();
  if (account.status === 404 && identity?.mode === "local") {
    if (typeof sessionProof !== "string" || !/^[0-9a-f]{64}$/u.test(sessionProof)) {
      throw new Error("Open the project in an enrolled browser.");
    }
    headers["X-VERA-Session"] = sessionProof;
  } else if (account.ok && identity?.mode === "account" &&
      typeof identity.csrfToken === "string" && identity.csrfToken.length > 0) {
    headers["X-VERA-CSRF"] = identity.csrfToken;
  } else {
    throw new Error("Project access unavailable.");
  }
  const path = `/authoring/projects/${projectId}`;
  const [metadata, saved] = await Promise.all([get(path), get(path + "/document")]);
  if (!metadata.ok || !saved.ok) throw new Error("Project access unavailable.");
  const [{ project }, head] = await Promise.all([metadata.json(), saved.json()]);
  const document = head?.document;
  if (project?.projectId !== projectId || typeof project.title !== "string" ||
      head?.projectId !== projectId || document?.projectId !== projectId ||
      !Number.isSafeInteger(head.revision) || head.revision < 0 ||
      typeof head.digest !== "string" || !digestPattern.test(head.digest) ||
      document.schemaVersion !== "script-document/v2" ||
      !Array.isArray(document.activeDraft?.blocks) || !Array.isArray(document.activeDraft?.supportingItems)) {
    throw new Error("Invalid saved project.");
  }
  return { project, head };
}
