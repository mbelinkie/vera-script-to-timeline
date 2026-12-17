// Unbundled browser JS: mirror SettingsImageBackgroundV2, not the design's "blur" token.
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const revision = value => Number.isSafeInteger(value) && value >= 0;
const digest = value => typeof value === "string" && value.length === 71 && /^sha256:[0-9a-f]{64}$/u.test(value);
const uuid = value => typeof value === "string" && value.length === 36 && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(value);
export const defaultImageBackground = Object.freeze({ mode: "black" });

export function validBackground(value) {
  if (!record(value) || !Object.hasOwn(value, "mode")) return false;
  if (value.mode === "black" || value.mode === "blurred_copy") return Object.keys(value).length === 1;
  return value.mode === "solid" && Object.keys(value).length === 2 && Object.hasOwn(value, "color") &&
    typeof value.color === "string" && value.color.length === 7 && /^#[0-9a-f]{6}$/u.test(value.color);
}

export function sameBackground(a, b) {
  if (a === null || b === null) return a === b;
  return validBackground(a) && validBackground(b) && a.mode === b.mode &&
    (a.mode !== "solid" || a.color === b.color);
}

export function backgroundPatch(baseSettingsRevision, value, clientMutationId) {
  if (!revision(baseSettingsRevision) || !uuid(clientMutationId) || (value !== null && !validBackground(value))) {
    throw new TypeError("Invalid image background mutation.");
  }
  return { baseSettingsRevision, setting: "imageBackground", value: value === null ? null : { ...value }, clientMutationId };
}

export function readBackgroundView(view, projectId) {
  if (!uuid(projectId) || !record(view) || view.projectId !== projectId || !revision(view.settingsRevision) ||
      (view.settingsRevision === 0 ? view.digest !== null || view.settings !== null :
        !digest(view.digest) || !record(view.settings))) throw new Error("Invalid settings receipt");
  const value = view.effective?.imageBackground;
  const hasStored = view.settings !== null && Object.hasOwn(view.settings, "imageBackground");
  const stored = hasStored ? view.settings.imageBackground : null;
  if (!validBackground(value) || (hasStored && !validBackground(stored)) ||
      !sameBackground(value, stored ?? defaultImageBackground)) throw new Error("Invalid image background receipt");
  return { revision: view.settingsRevision, digest: view.digest, value: { ...value }, stored: stored === null ? null : { ...stored } };
}

function verifyBackgroundMutation(receipt, projectId, patch) {
  if (!record(receipt) || receipt.projectId !== projectId || receipt.clientMutationId !== patch.clientMutationId ||
      receipt.setting !== patch.setting || !sameBackground(receipt.value, patch.value) ||
      !revision(receipt.settingsRevision) || receipt.settingsRevision <= patch.baseSettingsRevision ||
      !digest(receipt.digest) || typeof receipt.duplicateDelivery !== "boolean") throw new Error("Invalid mutation receipt");
}

/** One verified project/session lifetime; independent of the document writer and DOM remounts. */
export function createImageBackgroundSettings({ projectId, headers, role, request = fetch, mutationId = () => crypto.randomUUID() }) {
  if (!uuid(projectId)) throw new TypeError("Invalid project.");
  const path = "/authoring/projects/" + projectId + "/settings";
  const writable = role === "producer";
  const lifetime = new AbortController();
  const listeners = new Set();
  let data = { phase: "idle", current: null, draft: null, intended: null, open: false, message: "" };
  let pendingPatch = null;
  const disposed = () => lifetime.signal.aborted;
  const state = () => structuredClone({ ...data, writable });
  const emit = patch => {
    if (disposed()) return;
    data = { ...data, ...patch };
    for (const listener of listeners) listener(state());
  };
  const send = (method, body) => request(path, {
    method, credentials: "same-origin", cache: "no-store", redirect: "error",
    signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)]),
    headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  async function read() {
    const response = await send("GET");
    if (!response.ok) throw new Error("Settings unavailable");
    const current = readBackgroundView(await response.json(), projectId);
    // A previously verified head must never move backwards or change digest in place.
    if (data.current && (current.revision < data.current.revision ||
        (current.revision === data.current.revision && current.digest !== data.current.digest))) {
      throw new Error("Stale settings receipt");
    }
    return current;
  }
  const busy = () => data.phase === "loading" || data.phase === "saving";
  async function reload() {
    if (disposed() || busy()) return;
    pendingPatch = null;
    emit({ phase: "loading", intended: null, message: "" });
    if (disposed()) return;
    try {
      const current = await read();
      emit({ phase: "ready", current, draft: { ...current.value }, message: "" });
    } catch {
      emit({ phase: "unavailable", message: "Could not read project settings. Retry before saving." });
    }
  }
  async function deliver(patch) {
    if (disposed() || !writable || busy()) return;
    const value = patch.value;
    emit({ phase: "saving", intended: value, draft: { ...(value ?? defaultImageBackground) }, message: "Saving…" });
    if (disposed()) return;
    let response;
    try {
      response = await send("PATCH", patch);
    } catch {
      if (disposed()) return;
      pendingPatch = patch;
      emit({ phase: "uncertain", message: "Connection lost. Retry the same save, or read current settings." });
      return;
    }
    if (disposed()) return;
    pendingPatch = null;
    try {
      if (response.status === 409) {
        const current = await read();
        emit({ phase: "conflict", current, message: "Settings changed elsewhere. Review the current value before saving again." });
        return;
      }
      if (!response.ok) throw new Error("Write rejected");
      const receipt = await response.json();
      if (disposed()) return;
      verifyBackgroundMutation(receipt, projectId, patch);
      const current = await read();
      if (current.revision < receipt.settingsRevision ||
          (current.revision === receipt.settingsRevision && current.digest !== receipt.digest)) throw new Error("Unverified readback");
      if (!sameBackground(current.stored, value)) {
        emit({ phase: "conflict", current, message: "Settings changed after saving. Review the current value." });
        return;
      }
      emit({ phase: "ready", current, intended: null, draft: { ...current.value }, message: value === null ? "Defaults restored." : "Saved." });
    } catch {
      emit({ phase: "unavailable", message: "Save could not be confirmed. Read current settings before trying again." });
    }
  }
  async function save(reset = false) {
    if (disposed() || !writable || data.phase !== "ready" || !data.current ||
        (!reset && !validBackground(data.draft))) return;
    const value = reset ? null : data.draft;
    if (reset ? data.current.stored === null : sameBackground(value, data.current.value)) return;
    await deliver(backgroundPatch(data.current.revision, value, mutationId()));
  }
  return {
    state,
    subscribe(listener) {
      if (disposed()) return () => {};
      listeners.add(listener);
      listener(state());
      return () => listeners.delete(listener);
    },
    open() {
      if (disposed()) return;
      emit({ open: true });
      // A clean reopen refreshes; a pending draft/conflict/uncertain save survives remount.
      if (data.phase === "idle" || (data.phase === "ready" && sameBackground(data.draft, data.current?.value))) return reload();
    },
    close() { emit({ open: false }); },
    edit(value) {
      if (!disposed() && writable && data.phase === "ready" && validBackground(value)) {
        emit({ draft: { ...value }, message: "" });
      }
    },
    save, reload,
    async retry() {
      if (!disposed() && writable && data.phase === "uncertain" && pendingPatch) await deliver(pendingPatch);
    },
    async resolveConflict(applyAgain) {
      if (disposed() || !writable || data.phase !== "conflict" || !data.current) return;
      if (applyAgain && !sameBackground(data.intended, data.current.stored)) {
        await deliver(backgroundPatch(data.current.revision, data.intended, mutationId()));
      } else {
        emit({ phase: "ready", intended: null, draft: { ...data.current.value }, message: "" });
      }
    },
    dispose() {
      lifetime.abort();
      pendingPatch = null;
      listeners.clear();
    },
  };
}

// The card owns its controls; the project controller survives panel close and header remount.
const backgroundLabels = { black: "Black (default)", blurred_copy: "Blurred copy of the image", solid: "Solid color" };
const inactiveColor = "#2f353e";
export function backgroundLabel(value) {
  if (value === null) return "Black (default)";
  return value.mode === "solid" ? "Solid color " + value.color : backgroundLabels[value.mode];
}

/** Display verified previous value after a failed write; never present an unknown read as default. */
export function displayedBackground(state) {
  return ["unavailable", "uncertain", "loading", "conflict"].includes(state.phase) ? state.current?.value ?? null : state.draft;
}

export function mountImageBackgroundCard(parent, controller) {
  const doc = parent.ownerDocument;
  const make = (tag, text) => {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const section = make("section");
  section.className = "image-background-settings";
  const heading = make("h3", "Images");
  const row = make("div");
  row.dataset.sub = "bg"; row.tabIndex = -1;
  const title = make("div"); title.className = "image-background-title";
  const btn = (label, action, attr) => {
    const node = make("button", label); node.type = "button";
    node.setAttribute(attr, "bg"); node.addEventListener("click", action);
    return node;
  };
  const reset = btn("Reset to default", () => void controller.save(true), "data-ps-reset");
  reset.setAttribute("aria-label", "Reset Background behind images to default");
  title.append(make("strong", "Background behind images"), reset);
  const description = make("p", "What fills the empty space when an image is shown whole.");
  const group = make("div"); group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", "Background behind images");
  const radios = {};
  const color = make("input"); color.type = "color"; color.dataset.psBgcolor = "1"; color.dataset.psEdit = "1";
  color.setAttribute("aria-label", "Solid background color");
  const hex = make("span"); hex.className = "image-background-hex";
  for (const [mode, label] of Object.entries(backgroundLabels)) {
    const input = make("input"); input.type = "radio"; input.name = "ps-bg"; input.value = mode; input.dataset.psEdit = "1";
    radios[mode] = input;
    const item = make("label"); item.append(input, doc.createTextNode(label));
    input.addEventListener("change", () => {
      if (!input.checked) return;
      controller.edit(mode === "solid" ? { mode, color: color.value } : { mode });
      void controller.save();
    });
    if (mode === "solid") {
      const solid = make("span"); solid.className = "image-background-solid";
      solid.append(item, color, hex); group.append(solid);
    } else group.append(item);
  }
  color.addEventListener("change", () => {
    controller.edit({ mode: "solid", color: color.value });
    void controller.save();
  });
  const status = make("div"); status.className = "image-background-status";
  status.setAttribute("role", "status");
  const check = make("span", "✓"); check.className = "image-background-check"; check.setAttribute("aria-hidden", "true");
  const statusText = make("span"); status.append(check, statusText);
  const failure = make("div"); failure.dataset.psFailed = "bg"; failure.setAttribute("role", "alert");
  const failureText = make("span");
  const recover = make("div"); recover.className = "image-background-actions";
  const retry = btn("Try again", () => void controller.retry(), "data-ps-retry");
  const read = btn("Read current settings", () => void controller.reload(), "data-bg-read");
  recover.append(retry, read); failure.append(failureText, recover);
  const conflict = make("div"); conflict.dataset.psConflict = "bg"; conflict.setAttribute("role", "alert");
  const conflictText = make("span");
  const actions = make("div"); actions.className = "image-background-actions";
  actions.append(btn("Apply again", () => void controller.resolveConflict(true), "data-ps-reapply"),
    btn("Keep", () => void controller.resolveConflict(false), "data-ps-keep"));
  conflict.append(make("strong", "Settings changed elsewhere"), conflictText, actions);
  row.append(title, description, group, status, failure, conflict);
  section.append(heading, row); parent.append(section);
  const unsubscribe = controller.subscribe(s => {
    row.dataset.phase = s.phase;
    const enabled = s.writable && s.phase === "ready";
    const value = displayedBackground(s);
    for (const [mode, input] of Object.entries(radios)) {
      input.checked = value?.mode === mode;
      input.disabled = !enabled;
    }
    color.disabled = !enabled || value?.mode !== "solid";
    const nextColor = value?.mode === "solid" ? value.color : inactiveColor;
    if (color.value !== nextColor) color.value = nextColor;
    hex.textContent = nextColor;
    reset.hidden = !s.writable || !s.current || s.current.stored === null;
    reset.disabled = !enabled;
    const saved = s.phase === "ready" && !!s.message;
    check.hidden = !saved;
    if (saved) status.dataset.psSaved = "bg"; else delete status.dataset.psSaved;
    statusText.textContent = saved || s.phase === "saving" ? s.message : s.phase === "loading" ? "Loading settings…" : "";
    status.hidden = !statusText.textContent;
    failure.hidden = !["unavailable", "uncertain"].includes(s.phase);
    failureText.textContent = s.message;
    retry.hidden = s.phase !== "uncertain" || !s.writable;
    conflict.hidden = s.phase !== "conflict";
    conflictText.textContent = s.current && s.phase === "conflict" ?
      "You chose " + backgroundLabel(s.intended) + ". Current: " + backgroundLabel(s.current.value) + "." : "";
  });
  void controller.open();
  return () => { unsubscribe(); controller.close(); section.remove(); };
}
