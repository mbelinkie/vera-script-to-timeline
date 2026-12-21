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
export function createImageBackgroundSettings({ projectId, headers, role, request = fetch, mutationId = () => crypto.randomUUID(), now = () => new Date() }) {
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
  const editable = () => ["ready", "failed", "conflict"].includes(data.phase);
  const confirm = current => emit({ phase: "ready", current, intended: null, draft: { ...current.value },
    message: "Saved " + savedTime(now()) + " · applies from the next build" });
  // The write got no usable answer. Only a verified readback may say whether it took effect.
  async function settle(patch) {
    const before = data.current;
    let current;
    try { current = await read(); } catch { return false; }
    if (disposed()) return true;
    if (current.revision > before.revision && sameBackground(current.stored, patch.value)) confirm(current);
    else if (!sameBackground(current.stored, before.stored)) {
      emit({ phase: "conflict", current, message: conflictMessage(current.value, patch.value) });
    } else {
      pendingPatch = patch; // The same envelope is safe to resend even if the first one lands late.
      emit({ phase: "failed", current,
        message: "Didn’t save. VERA couldn’t reach the server. Still in effect: " + backgroundLabel(current.value) + "." });
    }
    return true;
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
    } catch (error) {
      // A timed-out write may still be running, so its outcome stays unknown.
      if (disposed() || (error?.name !== "TimeoutError" && await settle(patch))) return;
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
        emit({ phase: "conflict", current, message: conflictMessage(current.value, value) });
        return;
      }
      if (response.status >= 500 && await settle(patch)) return;
      if (!response.ok) throw new Error("Write rejected");
      const receipt = await response.json();
      if (disposed()) return;
      verifyBackgroundMutation(receipt, projectId, patch);
      const current = await read();
      if (current.revision < receipt.settingsRevision ||
          (current.revision === receipt.settingsRevision && current.digest !== receipt.digest)) throw new Error("Unverified readback");
      if (!sameBackground(current.stored, value)) {
        emit({ phase: "conflict", current, message: "Now in effect: " + backgroundLabel(current.value) +
          ". Your change, " + backgroundLabel(value) + ", was saved and then replaced. It’s kept here so you can apply it again." });
        return;
      }
      confirm(current);
    } catch {
      emit({ phase: "unavailable", message: "Save could not be confirmed. Read current settings before trying again." });
    }
  }
  async function save(reset = false) {
    if (disposed() || !writable || !editable() || !data.current ||
        (!reset && !validBackground(data.draft))) return;
    const value = reset ? null : data.draft;
    if (reset ? data.current.stored === null : sameBackground(value, data.current.value)) {
      // Choosing the value already in effect drops a failed or conflicting change.
      if (data.phase !== "ready") { pendingPatch = null; emit({ phase: "ready", intended: null, message: "" }); }
      return;
    }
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
      if (!disposed() && writable && editable() && validBackground(value)) {
        emit({ draft: { ...value } });
      }
    },
    save, reload,
    async retry() {
      if (!disposed() && writable && ["uncertain", "failed"].includes(data.phase) && pendingPatch) await deliver(pendingPatch);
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
const optionLabels = { black: "Black (default)", blurred_copy: "Blurred copy of the image", solid: "Solid color" };
const inactiveColor = "#2f353e";
export function backgroundLabel(value) {
  if (value?.mode === "solid") return "Solid color " + value.color;
  return value?.mode === "blurred_copy" ? "Blurred copy" : "Black";
}
const savedTime = date => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" }).format(date);
// The server does not say who saved the newer value or when, so neither does this.
const conflictMessage = (current, mine) => "Now in effect: " + backgroundLabel(current) + ". Your change, " +
  backgroundLabel(mine) + ", wasn’t saved. It’s kept here so you can apply it again.";

/** A failed save keeps the attempted value on show; an unknown read is never presented as the default. */
export function displayedBackground(state) {
  return ["unavailable", "uncertain", "loading", "conflict"].includes(state.phase) ? state.current?.value ?? null : state.draft;
}

export function mountImageBackgroundCard(parent, controller) {
  const doc = parent.ownerDocument;
  const make = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const section = make("section", "image-background-settings");
  const row = make("div");
  row.dataset.sub = "bg"; row.tabIndex = -1;
  const btn = (label, action, attr) => {
    const node = make("button", "", label); node.type = "button";
    node.setAttribute(attr, "bg"); node.addEventListener("click", action);
    return node;
  };
  const title = make("div", "image-background-title");
  const reset = btn("Reset to default", () => void controller.save(true), "data-ps-reset");
  reset.setAttribute("aria-label", "Reset Background behind images to default");
  title.append(make("span", "", "Background behind images"));
  const group = make("div"); group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", "Background behind images");
  const radios = {};
  const color = make("input"); color.type = "color"; color.dataset.psBgcolor = "1"; color.dataset.psEdit = "1";
  color.setAttribute("aria-label", "Solid background color");
  const hex = make("span"), hexBox = make("span", "image-background-hex"); hexBox.append(hex);
  for (const [mode, label] of Object.entries(optionLabels)) {
    const input = make("input"); input.type = "radio"; input.name = "ps-bg"; input.value = mode; input.dataset.psEdit = "1";
    radios[mode] = input;
    const item = make("label"); item.append(input, doc.createTextNode(label));
    input.addEventListener("change", () => {
      if (!input.checked) return;
      controller.edit(mode === "solid" ? { mode, color: color.value } : { mode });
      void controller.save();
    });
    if (mode === "solid") {
      const solid = make("span", "image-background-solid");
      solid.append(item, color, hexBox); group.append(solid);
    } else group.append(item);
  }
  color.addEventListener("change", () => {
    controller.edit({ mode: "solid", color: color.value });
    void controller.save();
  });
  const status = make("span", "image-background-status"); status.setAttribute("role", "status");
  const check = make("span", "image-background-check", "✓"); check.setAttribute("aria-hidden", "true");
  const statusText = make("span"); status.append(statusText);
  const failure = make("div"); failure.dataset.psFailed = "bg"; failure.setAttribute("role", "alert");
  const failureText = make("span"), failureLine = make("span"); failureLine.append(failureText);
  const recover = make("div", "image-background-actions");
  const retry = btn("Try again", () => void controller.retry(), "data-ps-retry");
  const reread = btn("Read current settings", () => void controller.reload(), "data-bg-read");
  failure.append(failureLine, recover);
  const conflict = make("div"); conflict.dataset.psConflict = "bg"; conflict.setAttribute("role", "alert");
  const conflictText = make("span"), conflictLine = make("span"); conflictLine.append(conflictText);
  const conflictTitle = make("span", "image-background-conflict-title");
  conflictTitle.append(make("span", "", "This changed while you had settings open"));
  const actions = make("div", "image-background-actions");
  const reapply = btn("", () => void controller.resolveConflict(true), "data-ps-reapply");
  const keep = btn("", () => void controller.resolveConflict(false), "data-ps-keep");
  const reapplyText = make("span"), keepText = make("span");
  reapply.append(reapplyText); keep.append(keepText);
  actions.append(reapply, keep);
  conflict.append(conflictTitle, conflictLine, actions);
  row.append(title, make("span", "image-background-about", "What fills the empty space when an image is shown whole."), group);
  section.append(make("h3", "", "Images"), row); parent.append(section);
  const show = (node, on, into) => { if (!on) node.remove(); else if (node.parentNode !== into) into.append(node); };
  let focused = null;
  const unsubscribe = controller.subscribe(s => {
    // Saving disables or removes the control in use; keep keyboard focus in the card.
    if (row.contains(doc.activeElement)) focused = doc.activeElement;
    row.dataset.phase = s.phase;
    const enabled = s.writable && ["ready", "failed", "conflict"].includes(s.phase);
    const value = displayedBackground(s);
    for (const [mode, input] of Object.entries(radios)) {
      input.checked = value?.mode === mode;
      input.disabled = !enabled;
    }
    color.disabled = !enabled || value?.mode !== "solid";
    const nextColor = value?.mode === "solid" ? value.color : inactiveColor;
    if (color.value !== nextColor) color.value = nextColor;
    hex.textContent = nextColor;
    show(reset, s.writable && !!s.current && s.current.value.mode !== "black", title);
    reset.disabled = !enabled;
    const saved = s.phase === "ready" && !!s.message;
    if (saved) { status.prepend(check); status.dataset.psSaved = "bg"; } else { check.remove(); delete status.dataset.psSaved; }
    statusText.textContent = saved || s.phase === "saving" ? s.message : s.phase === "loading" ? "Loading settings…" : "";
    show(status, !!statusText.textContent, row);
    show(retry, s.writable && ["uncertain", "failed"].includes(s.phase), recover);
    show(reread, s.phase !== "failed", recover);
    failureText.textContent = s.message;
    show(failure, ["unavailable", "uncertain", "failed"].includes(s.phase), row);
    if (s.phase === "conflict") {
      conflictText.textContent = s.message;
      reapplyText.textContent = "Apply " + backgroundLabel(s.intended) + " again";
      keepText.textContent = "Keep " + backgroundLabel(s.current.value);
    }
    show(conflict, s.phase === "conflict", row);
    if (focused && !["loading", "saving"].includes(s.phase)) {
      if ([null, doc.body].includes(doc.activeElement) || doc.activeElement.disabled) {
        (row.contains(focused) && !focused.disabled ? focused : row).focus({ preventScroll: true });
      }
      focused = null;
    }
  });
  void controller.open();
  return () => { unsubscribe(); controller.close(); section.remove(); };
}
