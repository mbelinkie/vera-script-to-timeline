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
  let reading = false, seen, controller;

  async function refresh() {
    if (reading || document.hidden) return;
    reading = true;
    controller = new AbortController();
    try {
      const response = await fetch("/authoring/account?build-requests=unread", {
        headers: { "X-VERA-Authoring": "1" }, credentials: "same-origin", cache: "no-store", redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
      });
      if (!response.ok) {
        if ([401, 403, 404].includes(response.status)) { seen = undefined; bar.replaceChildren(); }
        return;
      }
      const { requests, sharedCatalog } = await response.json();
      const projectId = currentProject();
      const visible = requests.filter(request => request.projectId !== projectId);
      const key = JSON.stringify(visible);
      if (key === seen || controller.signal.aborted) return;
      seen = key;
      bar.replaceChildren(...visible.map(request => {
        const banner = document.createElement("div");
        banner.className = "handoff-banner";
        drawBuildMessage(banner, request, request.ready, () => {
          const projectId = encodeURIComponent(request.projectId);
          const project = sharedCatalog ? "/p/" + projectId + "/authoring" : "/?project=" + projectId;
          location.assign(project + "#build-request=" + encodeURIComponent(request.id));
        });
        return banner;
      }));
    } catch { /* Keep the last confirmed notices during a temporary outage. */ }
    finally { reading = false; }
  }

  const timer = setInterval(refresh, 5_000);
  document.addEventListener("visibilitychange", refresh);
  addEventListener("pageshow", refresh);
  addEventListener("pagehide", event => {
    controller?.abort();
    seen = undefined;
    bar.replaceChildren();
    if (!event.persisted) clearInterval(timer);
  });
  void refresh();
}
