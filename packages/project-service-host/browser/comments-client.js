// Transport only: callers inject an authorized fetch-compatible request.
export function createCommentsClient(request) {
  async function send(projectId, suffix, options) {
    const response = await request("/v1/projects/" + encodeURIComponent(projectId) + "/comments" + suffix, options);
    if (!response.ok) throw Object.assign(new Error("Comments request failed"), { status: response.status });
    return await response.json();
  }
  return {
    read: (projectId, signal) => send(projectId, "", { method: "GET", signal }),
    submit: (projectId, input, signal) => send(projectId, "/operations", {
      method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
    }),
  };
}
