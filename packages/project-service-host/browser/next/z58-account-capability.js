// Narrow, page-scoped account authority for comment editing only. No lease on read,
// no local session proof, no document writer and no lease stored in the saved receipt.
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(value);
const editor = role => role === "producer" || role === "editor";
const denied = () => Object.assign(new Error("Comment editing access changed."), {status: 403});

export function createCommentAccountCapability({mode, projectId, access, headers, request = fetch}) {
  if (mode !== "account" || !uuid(projectId) || !uuid(access?.actorId) || !editor(access.role) ||
      !Number.isSafeInteger(access.membershipVersion) || access.membershipVersion < 1 ||
      typeof headers?.["X-VERA-CSRF"] !== "string" || !headers["X-VERA-CSRF"]) return null;
  const basis = {...access};
  const accountHeaders = {"X-VERA-Authoring": "1", "X-VERA-CSRF": headers["X-VERA-CSRF"]};
  const lifetime = new AbortController();
  const path = "/authoring/projects/" + projectId;
  let busy = false;
  const dispose = () => lifetime.abort();
  const check = () => { if (lifetime.signal.aborted) throw denied(); };
  async function send(suffix, method = "GET", body, lease) {
    check();
    const response = await request(path + suffix, {method, credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)]),
      headers: {...accountHeaders, ...(body && {"Content-Type": "application/json"}),
        ...(lease && {"X-VERA-Write-Session": lease})}, ...(body && {body: JSON.stringify(body)})});
    check();
    const data = await response.json().catch(() => null);
    check();
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) dispose();
      throw Object.assign(new Error("Comment request failed."), {status: response.status, body: data});
    }
    return data;
  }
  async function verify() {
    const current = await send("/access");
    if (current?.actorId !== basis.actorId || current.role !== basis.role || current.membershipVersion !== basis.membershipVersion) {
      dispose();
      throw denied();
    }
  }
  return Object.freeze({
    get active() { return !lifetime.signal.aborted; },
    projectId,
    dispose,
    async status(input) {
      if (busy || !["resolve", "reopen"].includes(input?.operation?.kind)) throw denied();
      busy = true;
      try {
        await verify();
        const result = await send("/write-session", "POST", {});
        if (!uuid(result?.writeSessionId)) throw denied();
        await verify();
        return await send("/comments/operations", "POST", input, result.writeSessionId);
      } finally { busy = false; }
    },
    async read() {
      await verify();
      const result = await send("/comments");
      await verify();
      return result;
    },
  });
}
