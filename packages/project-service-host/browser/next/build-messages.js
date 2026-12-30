export const kinds = { rough_cut: "Rough cut", finished_video: "Finished video" };
export const producerOf = request => request.producerName ?? "the Producer";

export function drawBuildMessage(banner, request, ready, open) {
  banner.dataset.tone = ready ? "ready" : "incoming";
  const title = document.createElement("strong");
  title.textContent = ready
    ? (request.kind === "rough_cut" ? "Your rough cut" : "Your video") + " is ready to watch"
    : producerOf(request) + " asked you for a " + kinds[request.kind].toLowerCase();
  const action = document.createElement("button");
  action.type = "button";
  action.className = "ps-btn ps-btn-tall";
  action.textContent = ready ? "Watch video" : "Open request";
  action.addEventListener("click", open);
  banner.replaceChildren(title, action);
}

/** Notices for projects without an open Build panel on this page. */
export function mountBuildMessages(frame, currentProject = () => undefined) {
  const bar = document.createElement("section");
  bar.className = "handoff-messages";
  bar.setAttribute("aria-label", "Build requests");
  bar.setAttribute("aria-live", "polite");
  frame.prepend(bar);
  let shown, pending;

  async function refresh() {
    if (pending || document.hidden) return;
    const controller = pending = new AbortController();
    try {
      const response = await fetch("/authoring/account?build-requests=unread", {
        headers: { "X-VERA-Authoring": "1" }, credentials: "same-origin", cache: "no-store", redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
      });
      if (![200, 401, 403, 404].includes(response.status)) return;
      const { requests, sharedCatalog } = response.ok ? await response.json() : { requests: [] };
      if (controller.signal.aborted) return;
      const projectId = currentProject();
      const visible = requests.filter(request => request.projectId !== projectId);
      const key = JSON.stringify(visible);
      if (key === shown) return;
      shown = key;
      bar.replaceChildren(...visible.map(request => {
        const banner = document.createElement("div");
        banner.className = "handoff-banner";
        drawBuildMessage(banner, request, request.ready, () => {
          const projectId = encodeURIComponent(request.projectId);
          const project = sharedCatalog ? "/p/" + projectId + "/authoring" : "/?project=" + projectId;
          const destination = new URL(project + "#build-request=" + encodeURIComponent(request.id), location.origin);
          if (destination.pathname === location.pathname && destination.search === location.search) {
            // This page did not mount a Build panel. A fragment change alone cannot retry it.
            history.replaceState(history.state, "", destination);
            location.reload();
          } else location.assign(destination);
        });
        return banner;
      }));
    } catch { /* Keep the last confirmed notices during a temporary outage. */ }
    finally { if (pending === controller) pending = undefined; }
  }

  const timer = setInterval(refresh, 5_000);
  document.addEventListener("visibilitychange", refresh);
  addEventListener("pageshow", refresh);
  addEventListener("pagehide", event => {
    pending?.abort();
    pending = shown = undefined;
    bar.replaceChildren();
    if (!event.persisted) clearInterval(timer);
  });
  void refresh();
}
