import { conflictAttribution, readerView, readConflictAttribution, settingsReadbackPath } from "./setting-controller.js";
import { builder, button as makeButton, card, cardTitle, keepFocus, note, show } from "./settings-dom.js";
// The browser runs unbundled JS. Keep these input constraints in sync with
// @vera/contracts/highlight-appearance (covered by the controller tests).
export const appearanceLimits = Object.freeze({ dimPercent: 100, featherPageUnits: 40 });
const keys = Object.keys(appearanceLimits);
const validField = (key, value) => Number.isInteger(value) && value >= 0 && value <= appearanceLimits[key];
const validPair = value => value && typeof value === "object" && Object.keys(value).length === 2 &&
  keys.every(key => Object.hasOwn(value, key) && validField(key, value[key]));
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
export function createAppearanceSettings(access) {
  const { projectId, request = fetch, mutationId = () => crypto.randomUUID() } = access;
  if (!uuid(projectId)) throw new TypeError("Invalid project.");
  const path = "/authoring/projects/" + projectId + "/settings";
  const canWrite = () => access.role === "producer";
  let data = { phase: "idle", current: null, draft: null, open: false, message: "" };
  const listeners = new Set();
  let disposed = false;
  let pendingPatch = null;
  const state = () => structuredClone({ ...(canWrite() ? data : readerView(data)), writable: canWrite() });
  const emit = patch => {
    if (disposed) return;
    data = { ...data, ...patch };
    for (const listener of listeners) listener(state());
  };
  const send = (method, body, target = path) => request(target, {
    method, credentials: "same-origin", cache: "no-store", redirect: "error",
    signal: AbortSignal.timeout(12_000),
    headers: { ...access.headers, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  async function read(patch) {
    const response = await send("GET", undefined, settingsReadbackPath(path, patch));
    if (!response.ok) throw new Error("Settings unavailable");
    const view = await response.json();
    const value = view?.effective?.highlightAppearance;
    const hasStored = view?.settings != null && Object.hasOwn(view.settings, "highlightAppearance");
    const stored = hasStored ? view.settings.highlightAppearance : null;
    if (view?.projectId !== projectId || !revision(view.settingsRevision) || !validPair(value) ||
        (view.settingsRevision === 0 ? view.digest !== null || view.settings !== null : !digest(view.digest)) ||
        (hasStored && (!validPair(stored) || !same(stored, value))) ||
        (view.settingsRevision > 0 && (!view.settings || typeof view.settings !== "object" || Array.isArray(view.settings)))) throw new Error("Invalid settings receipt");
    const current = { revision: view.settingsRevision, digest: view.digest, value: { ...value }, stored };
    const attribution = patch && conflictAttribution(view.settingChange, current, patch.setting, same);
    return attribution ? { ...current, attribution } : current;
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
    if (disposed || !canWrite() || data.phase !== "ready" || !data.current ||
        (!reset && !validPair(data.draft))) return;
    const value = reset ? null : { ...data.draft };
    if (reset ? data.current.stored === null : same(value, data.current.value)) return;
    await deliver(appearancePatch(data.current.revision, value, mutationId()));
  }
  async function deliver(patch) {
    const value = patch.value;
    const showConflict = (current, attribution = current.attribution) =>
      emit({ phase: "conflict", current, message: (attribution ? `The current values were ${attribution.saved}.` :
        "Settings changed elsewhere.") + " Review the current values before saving again." });
    emit({ phase: "saving", message: "Saving…" });
    let response;
    try {
      response = await send("PATCH", patch);
    } catch (error) {
      if (disposed) return;
      if (error instanceof TypeError) {
        const current = await read(patch).catch(() => null);
        if (disposed) return;
        if (current?.attribution && !same(current.stored, value)) {
          pendingPatch = null;
          showConflict(current);
          return;
        }
      }
      pendingPatch = patch;
      emit({ phase: "uncertain", message: "Connection lost. Retry the same save, or read current settings." });
      return;
    }
    if (disposed) return;
    pendingPatch = null;
    try {
      if (response.status === 409) {
        const current = await read(patch);
        showConflict(current, current.attribution ?? await readConflictAttribution(response, current, patch.setting, same));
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
      if (!disposed && canWrite() && data.phase === "ready" && keys.includes(key)) {
        emit({ draft: { ...data.draft, [key]: value }, message: "" });
      }
    },
    save, reload,
    async retry() {
      if (!disposed && canWrite() && data.phase === "uncertain" && pendingPatch) await deliver(pendingPatch);
    },
    resolveConflict(keepDraft) {
      if (!disposed && data.phase === "conflict") emit({ phase: "ready",
        draft: keepDraft ? data.draft : { ...data.current.value }, message: "" });
    },
    dispose() { disposed = true; listeners.clear(); },
  };
}

const fields = { dimPercent: ["Dim", "Dim (%)"], featherPageUnits: ["Feather", "Feather (page units)"] };

/** Dim and Feather, shared by YouTube highlights and article Spotlight (#1520). */
export function mountAppearanceCard(parent, controller) {
  const h = builder(parent.ownerDocument);
  const inputs = {}, problems = {};
  const button = (text, action, look = "") => {
    const node = makeButton(h, text, look); node.addEventListener("click", action); return node;
  };
  const rows = keys.map(key => {
    const [name, label] = fields[key];
    const input = inputs[key] = h("input", "ps-number", { type: "number", min: "0", max: String(appearanceLimits[key]), step: "1" });
    input.addEventListener("input", () => controller.edit(key, input.valueAsNumber));
    input.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); void controller.save(); }
    });
    // Always present, so a screen reader announces the words when they appear.
    const problem = h("span", "ps-problem", { id: "highlight-" + key + "-problem", role: "alert" });
    problems[key] = { node: problem, text: name + " must be a whole number from 0 to " + appearanceLimits[key] + "." };
    return h("div", "ps-appearance-field", null, h("label", "ps-choice", null, h("span", "ps-appearance-label", null, label), input), problem);
  });
  const save = button("Save", () => void controller.save(), " ps-btn-gold");
  const reset = button("Reset to defaults", () => void controller.save(true));
  const retry = button("Read current settings", () => void controller.reload());
  const retrySave = button("Retry same save", () => void controller.retry());
  const keep = button("Keep my draft", () => controller.resolveConflict(true));
  const useCurrent = button("Use current values", () => controller.resolveConflict(false));
  const currentText = note(h, ""), status = h("span", "ps-note", { role: "status", "aria-live": "polite" });
  const actions = h("div", "ps-actions ps-wrap", null, save, reset, retry, retrySave, keep, useCurrent);
  const row = card(h, "highlight", cardTitle(h, "Highlight appearance"),
    note(h, "Shared by YouTube highlights and article Spotlight."), rows, currentText, status, actions);
  parent.append(row);
  const focus = keepFocus(row);
  const unsubscribe = controller.subscribe(s => {
    focus.before();
    const ready = s.phase === "ready", enabled = ready && s.writable;
    for (const key of keys) {
      const input = inputs[key], value = s.draft?.[key];
      // Rewrite the field only when its number differs, so typed text such as "5." is left alone.
      if (value === undefined || value === null) input.value = "";
      else if (!Object.is(input.valueAsNumber, value) && Number.isFinite(value)) input.value = String(value);
      input.disabled = !enabled;
      const { node, text } = problems[key];
      const wrong = enabled && value !== undefined && !validField(key, value);
      const message = wrong ? text : "";
      if (node.textContent !== message) node.textContent = message;
      if (wrong) { input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", node.id); }
      else { input.removeAttribute("aria-invalid"); input.removeAttribute("aria-describedby"); }
    }
    save.disabled = !enabled || !validPair(s.draft) || same(s.draft, s.current?.value);
    reset.disabled = !enabled || s.current?.stored === null;
    show(save, s.writable, actions); show(reset, s.writable, actions);
    show(retry, ["unavailable", "uncertain"].includes(s.phase), actions);
    show(retrySave, s.writable && s.phase === "uncertain", actions);
    show(keep, s.phase === "conflict", actions); show(useCurrent, s.phase === "conflict", actions);
    currentText.textContent = s.phase === "conflict" && s.current ?
      `Current: Dim ${s.current.value.dimPercent}%, Feather ${s.current.value.featherPageUnits} page units.` : "";
    show(currentText, !!currentText.textContent, row);
    status.textContent = s.message;
    focus.after(["loading", "saving"].includes(s.phase));
  });
  void controller.open();
  return () => { unsubscribe(); controller.close(); row.remove(); };
}
