import { mountImageBackgroundCard } from "./image-background-settings.js";
import { mountCountdownRow } from "./countdown-settings.js";
// The browser runs unbundled JS. Keep these input constraints in sync with
// @vera/contracts/highlight-appearance (covered by the controller tests).
export const appearanceLimits = Object.freeze({ dimPercent: 100, featherPageUnits: 40 });
const keys = Object.keys(appearanceLimits);
const validPair = value => value && typeof value === "object" && Object.keys(value).length === 2 &&
  keys.every(key => Object.hasOwn(value, key) && Number.isInteger(value[key]) &&
    value[key] >= 0 && value[key] <= appearanceLimits[key]);
const same = (a, b) => a === null || b === null ? a === b : keys.every(key => a?.[key] === b?.[key]);
const digest = value => typeof value === "string" && /^sha256:[0-9a-f]{64}$/u.test(value);
const revision = value => Number.isSafeInteger(value) && value >= 0;
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(value);

export function appearancePatch(baseSettingsRevision, value, clientMutationId) {
  if (!revision(baseSettingsRevision) || !uuid(clientMutationId) || (value !== null && !validPair(value))) {
    throw new TypeError("Invalid highlight appearance mutation.");
  }
  return { baseSettingsRevision, setting: "highlightAppearance", value: value === null ? null : { ...value }, clientMutationId };
}

/** One project/session-scoped controller, independent of the script writer and DOM remounts. */
export function createAppearanceSettings({ projectId, headers, role, request = fetch, mutationId = () => crypto.randomUUID() }) {
  if (!uuid(projectId)) throw new TypeError("Invalid project.");
  const path = "/authoring/projects/" + projectId + "/settings";
  const writable = role === "producer";
  let data = { phase: "idle", current: null, draft: null, open: false, message: "" };
  const listeners = new Set();
  let disposed = false;
  let pendingPatch = null;
  const state = () => structuredClone({ ...data, writable });
  const emit = patch => {
    if (disposed) return;
    data = { ...data, ...patch };
    for (const listener of listeners) listener(state());
  };
  const send = (method, body) => request(path, {
    method, credentials: "same-origin", cache: "no-store", redirect: "error",
    signal: AbortSignal.timeout(12_000),
    headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  async function read() {
    const response = await send("GET");
    if (!response.ok) throw new Error("Settings unavailable");
    const view = await response.json();
    const value = view?.effective?.highlightAppearance;
    const hasStored = view?.settings != null && Object.hasOwn(view.settings, "highlightAppearance");
    const stored = hasStored ? view.settings.highlightAppearance : null;
    if (view?.projectId !== projectId || !revision(view.settingsRevision) || !validPair(value) ||
        (view.settingsRevision === 0 ? view.digest !== null || view.settings !== null : !digest(view.digest)) ||
        (hasStored && (!validPair(stored) || !same(stored, value))) ||
        (view.settingsRevision > 0 && (!view.settings || typeof view.settings !== "object" || Array.isArray(view.settings)))) throw new Error("Invalid settings receipt");
    return { revision: view.settingsRevision, digest: view.digest, value: { ...value }, stored };
  }
  const busy = () => ["loading", "saving"].includes(data.phase);
  async function reload({ preserveDraft = false } = {}) {
    if (disposed || busy()) return;
    pendingPatch = null;
    const draft = preserveDraft ? data.draft : null;
    emit({ phase: "loading", message: "" });
    try {
      const current = await read();
      emit({ phase: "ready", current, draft: draft ?? { ...current.value }, message: "" });
    } catch {
      emit({ phase: "unavailable", message: "Could not read project settings. Retry before saving." });
    }
  }
  async function save(reset = false) {
    if (disposed || !writable || data.phase !== "ready" || !data.current ||
        (!reset && !validPair(data.draft))) return;
    const value = reset ? null : { ...data.draft };
    if (reset ? data.current.stored === null : same(value, data.current.value)) return;
    await deliver(appearancePatch(data.current.revision, value, mutationId()));
  }
  async function deliver(patch) {
    const value = patch.value;
    emit({ phase: "saving", message: "Saving…" });
    let response;
    try {
      response = await send("PATCH", patch);
    } catch {
      if (disposed) return;
      pendingPatch = patch;
      emit({ phase: "uncertain", message: "Connection lost. Retry the same save, or read current settings." });
      return;
    }
    if (disposed) return;
    pendingPatch = null;
    try {
      if (response.status === 409) {
        const current = await read();
        emit({ phase: "conflict", current, message: "Settings changed elsewhere. Review the current values before saving again." });
        return;
      }
      if (!response.ok) throw new Error("Write rejected");
      const receipt = await response.json();
      if (receipt?.projectId !== projectId || receipt.clientMutationId !== patch.clientMutationId ||
          receipt.setting !== patch.setting || !same(receipt.value, value) ||
          (receipt.value !== null && !validPair(receipt.value)) ||
          !revision(receipt.settingsRevision) || receipt.settingsRevision <= patch.baseSettingsRevision ||
          !digest(receipt.digest)) throw new Error("Invalid mutation receipt");
      const current = await read();
      if (current.revision < receipt.settingsRevision ||
          (current.revision === receipt.settingsRevision && current.digest !== receipt.digest)) throw new Error("Unverified readback");
      if (!same(current.stored, value)) {
        emit({ phase: "conflict", current, message: "Settings changed after saving. Review the current values." });
        return;
      }
      emit({ phase: "ready", current, draft: { ...current.value }, message: value === null ? "Defaults restored." : "Saved." });
    } catch {
      emit({ phase: "unavailable", message: "Save could not be confirmed. Read current settings before trying again." });
    }
  }
  return {
    state,
    subscribe(listener) { if (disposed) return () => {}; listeners.add(listener); listener(state()); return () => listeners.delete(listener); },
    open() {
      if (disposed) return;
      emit({ open: true });
      // Preserve drafts and conflict decisions across close/remount; refresh clean reads.
      if (data.phase === "idle" || (data.phase === "ready" && same(data.draft, data.current?.value))) return reload();
    },
    close() { emit({ open: false }); },
    edit(key, value) {
      if (!disposed && writable && data.phase === "ready" && keys.includes(key)) {
        emit({ draft: { ...data.draft, [key]: value }, message: "" });
      }
    },
    save, reload,
    async retry() {
      if (!disposed && writable && data.phase === "uncertain" && pendingPatch) await deliver(pendingPatch);
    },
    resolveConflict(keepDraft) {
      if (!disposed && data.phase === "conflict") emit({ phase: "ready",
        draft: keepDraft ? data.draft : { ...data.current.value }, message: "" });
    },
    dispose() { disposed = true; listeners.clear(); },
  };
}

// Keep the actual panel and its focus with the project-scoped controller, not
// the ephemeral row. The WeakMap releases the view when the controller dies.
const appearanceViews = new WeakMap();

/** Only mounted on a verified live receipt; measurement fixtures stay inert. */
export function attachAppearanceGear(wrap, controller, countdown, background) {
  let view = appearanceViews.get(controller);
  if (!view) {
    view = createAppearanceView(wrap.ownerDocument, controller, countdown, background);
    appearanceViews.set(controller, view);
  }
  return view.attach(wrap);
}

function createAppearanceView(document, controller, countdown, background) {
  let wrap, gear, unsubscribe, heldFocus;
  const create = (tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  let releaseCountdown, releaseBackground;
  let panel, inputs, save, reset, retry, retrySave, keep, useCurrent, currentText, status;
  const button = (text, action) => {
    const node = create("button", text); node.type = "button";
    node.addEventListener("click", action); return node;
  };
  function build() {
    panel = create("section");
    panel.id = "highlight-appearance-dialog";
    panel.className = "highlight-appearance-dialog";
    panel.setAttribute("role", "dialog");
    panel.tabIndex = -1;
    panel.setAttribute("aria-labelledby", "highlight-appearance-title");
    // The frame keeps its background and corners; everything in it scrolls together.
    const body = create("div"); body.className = "highlight-appearance-body";
    panel.append(body);
    const title = create("h2", countdown || background ? "Project settings" : "Highlight appearance"); title.id = "highlight-appearance-title";
    body.append(title);
    if (countdown || background) body.append(create("h3", "Highlight appearance"));
    body.append(create("p", "Shared by YouTube highlights and article Spotlight."));
    inputs = {};
    for (const [key, labelText] of [["dimPercent", "Dim (%)"], ["featherPageUnits", "Feather (page units)"]]) {
      const label = create("label", labelText);
      const input = create("input"); input.type = "number"; input.min = "0"; input.max = String(appearanceLimits[key]); input.step = "1";
      input.addEventListener("input", () => controller.edit(key, input.valueAsNumber));
      label.append(input); body.append(label); inputs[key] = input;
    }
    currentText = create("p");
    status = create("p"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
    const actions = create("div"); actions.className = "highlight-appearance-actions";
    save = button("Save", () => void controller.save());
    reset = button("Reset to defaults", () => void controller.save(true));
    retry = button("Read current settings", () => void controller.reload());
    retrySave = button("Retry same save", () => void controller.retry());
    keep = button("Keep my draft", () => controller.resolveConflict(true));
    useCurrent = button("Use current values", () => controller.resolveConflict(false));
    actions.append(save, reset, retry, retrySave, keep, useCurrent, button("Close", close));
    body.append(currentText, status, actions);
    if (countdown) releaseCountdown = mountCountdownRow(body, countdown);
    if (background) releaseBackground = mountImageBackgroundCard(body, background);
  }
  function draw(s) {
    gear.setAttribute("aria-expanded", String(s.open));
    if (!s.open) { releaseCountdown?.(); releaseCountdown = undefined; releaseBackground?.(); releaseBackground = undefined; panel?.remove(); panel = null; heldFocus = undefined; return; }
    if (!panel) build();
    if (panel.parentNode !== wrap) wrap.append(panel);
    const ready = s.phase === "ready";
    for (const key of keys) {
      const input = inputs[key];
      const value = Number.isFinite(s.draft?.[key]) ? String(s.draft[key]) : "";
      if (input.value !== value) input.value = value;
      input.disabled = !ready || !s.writable;
    }
    save.disabled = !ready || !s.writable || !validPair(s.draft) || same(s.draft, s.current?.value);
    reset.disabled = !ready || !s.writable || s.current?.stored === null;
    retry.hidden = !["unavailable", "uncertain"].includes(s.phase);
    retrySave.hidden = s.phase !== "uncertain";
    keep.hidden = useCurrent.hidden = s.phase !== "conflict";
    currentText.textContent = s.phase === "conflict" && s.current ?
      `Current: Dim ${s.current.value.dimPercent}%, Feather ${s.current.value.featherPageUnits} page units.` :
      s.writable ? "" : "Read only — only a Producer can change project settings.";
    status.textContent = s.phase === "loading" ? "Loading settings…" : s.message;
  }
  function close() { controller.close(); gear.focus(); }
  function toggle() {
    if (controller.state().open) close();
    else { void controller.open(); panel?.focus(); }
  }
  function keydown(event) {
    if (event.key === "Escape" && controller.state().open) { event.preventDefault(); close(); }
    if (event.key === "Enter" && panel && Object.values(inputs).includes(event.target)) {
      event.preventDefault(); void controller.save();
    }
  }
  function detach() {
    if (!wrap) return;
    // A detached node loses browser focus. Remember the exact control so the
    // next live row can restore it, without stealing focus from another dialog.
    heldFocus = panel?.contains(document.activeElement) ? document.activeElement : undefined;
    unsubscribe?.();
    gear.removeEventListener("click", toggle);
    wrap.removeEventListener("keydown", keydown);
    panel?.remove();
    wrap = gear = unsubscribe = undefined;
  }
  return {
    attach(nextWrap) {
      detach();
      const focus = heldFocus;
      heldFocus = undefined;
      wrap = nextWrap;
      gear = wrap.querySelector("[data-gear]");
      gear.removeAttribute("aria-disabled");
      gear.setAttribute("aria-controls", "highlight-appearance-dialog");
      gear.addEventListener("click", toggle);
      wrap.addEventListener("keydown", keydown);
      unsubscribe = controller.subscribe(draw);
      if (focus && panel?.contains(focus) &&
          (!document.activeElement || document.activeElement === document.body ||
           document.activeElement === document.documentElement)) focus.focus();
      return () => { if (wrap === nextWrap) detach(); };
    },
  };
}
