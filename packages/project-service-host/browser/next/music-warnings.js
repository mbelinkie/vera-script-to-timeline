import { parseMusicWarnings, describeMusicWarnings } from "./music-warnings-model.js";

const unavailable = () => ({
  status: "Latest build warnings could not be loaded.", warnings: [],
});

// Page-owned and optional. A stale read must not restore a report after a newer
// request or a project teardown, even when a request ignores its abort signal.
export function createMusicWarnings({ projectId, headers, access, saved, draw, clear, loading = () => {}, request = fetch }) {
  let generation = 0, pending, stopped = false, report, receipt;
  function invalidate() {
    generation++;
    pending?.abort();
    pending = undefined;
    report = undefined;
    receipt = undefined;
    clear();
  }
  function syncSaved() {
    if (stopped || report === undefined) return;
    if (receipt !== access()) { invalidate(); return; }
    draw(describeMusicWarnings(report, saved()));
  }
  async function refresh() {
    if (stopped) return;
    const identity = access();
    if (identity == null) { invalidate(); return; }
    if (receipt !== undefined && receipt !== identity) invalidate();
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    const attempt = ++generation;
    // Keep the last confirmed report in place while refreshing the same
    // access identity. Initial and invalidated reads remain hidden.
    if (report === undefined) loading();
    const timeout = AbortSignal.timeout(12_000);
    const signal = AbortSignal.any([controller.signal, timeout]);
    const current = () => !stopped && attempt === generation &&
      !controller.signal.aborted && identity === access();
    try {
      const response = await request("/authoring/projects/" + projectId + "/music-warnings", {
        method: "GET", credentials: "same-origin", cache: "no-store",
        redirect: "error", headers: { ...headers() }, signal,
      });
      if (!current()) return;
      if (!response.ok) throw Error("Build warnings unavailable");
      const value = parseMusicWarnings(await response.json());
      if (!current()) return;
      if (timeout.aborted) throw Error("Build warnings timed out");
      report = value;
      receipt = identity;
      pending = undefined;
      syncSaved();
    } catch {
      if (!current()) return;
      report = undefined;
      receipt = undefined;
      draw(unavailable(), true);
    } finally {
      if (pending === controller) pending = undefined;
    }
  }
  return { refresh, syncSaved, suspend: invalidate,
    stop() { stopped = true; invalidate(); } };
}

export function mountMusicWarnings(document, options) {
  const panel = document.getElementById("music-warning-panel");
  const status = document.getElementById("music-warning-status");
  const list = document.getElementById("music-warning-list");
  let lastList;
  function draw(model, failed = false) {
    if (status.textContent !== model.status) status.textContent = model.status;
    const key = JSON.stringify(model.warnings);
    if (lastList !== key) {
      lastList = key;
      list.replaceChildren(...model.warnings.map(warning => {
        const item = document.createElement("li");
        const label = document.createElement("strong");
        label.textContent = warning.label + ": ";
        item.append(label, document.createTextNode(warning.message));
        return item;
      }));
      list.hidden = model.warnings.length === 0;
    }
    panel.hidden = !failed && model.warnings.length === 0;
  }
  function clear() {
    panel.hidden = true;
    status.textContent = "";
    list.replaceChildren();
    list.hidden = true;
    lastList = undefined;
  }
  return createMusicWarnings({ ...options, draw, clear, loading: clear });
}
