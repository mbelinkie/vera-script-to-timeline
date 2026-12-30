// One project setting, saved on its own: read, save, verified readback, exact retry and
// conflict. A setting's kind says how to read, label and compare its value.
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const revision = value => Number.isSafeInteger(value) && value >= 0;
const digest = value => typeof value === "string" && value.length === 71 && /^sha256:[0-9a-f]{64}$/u.test(value);
export const uuid = value => typeof value === "string" && value.length === 36 && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(value);
export const savedTime = date => new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit", hourCycle: "h12" }).format(date);

/** Use attribution only when it belongs to the value and revision the browser read back. */
export async function readConflictAttribution(response, current, setting, same) {
  const refusal = await response.json().catch(() => null);
  return conflictAttribution(refusal, current, setting, same);
}

export function conflictAttribution(change, current, setting, same) {
  if (!record(change)) return null;
  const version = setting === undefined ? change.currentProjectVersion : change.currentSettingsRevision;
  if (version !== current.revision || change.setting !== setting ||
      !Object.hasOwn(change, "currentValue") || !same(change.currentValue, current.stored)) return null;
  const changedAt = typeof change.currentChangedAt === "string" ? Date.parse(change.currentChangedAt) : NaN;
  if (!Number.isFinite(changedAt)) return null;
  const name = typeof change.currentChangedBy === "string" ? change.currentChangedBy.trim() : "";
  const time = savedTime(new Date(changedAt));
  return { name, saved: `saved${name ? " by " + name : ""} at ${time}` };
}

export function settingsReadbackPath(path, patch) {
  if (patch?.setting === undefined) return path;
  return path + "?" + new URLSearchParams({ setting: patch.setting, baseSettingsRevision: String(patch.baseSettingsRevision) });
}

/** Someone who can no longer save sees what is in effect. Their unsaved change waits in case they can again. */
export const readerView = data => data.current && ["ready", "failed", "conflict"].includes(data.phase)
  ? { ...data, phase: "ready", draft: data.current.value, message: "", ...("intended" in data ? { intended: null } : {}) } : data;

/** JSON equality that ignores key order. */
export function sameJson(a, b) {
  if (!record(a) || !record(b)) return Object.is(a, b);
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameJson(a[key], b[key]));
}

/**
 * A key of the project settings document.
 * effective: the server also returns this key with its default filled in, and must agree with ours.
 */
export function settingKind({ key, defaultValue, valid, label, same = sameJson, effective = false, note = "", readFailure }) {
  const nullable = (a, b) => a === null || b === null ? a === b : same(a, b);
  return {
    defaultValue, valid, label, note, readFailure, same: nullable,
    path: projectId => "/authoring/projects/" + projectId + "/settings",
    read(view, projectId) {
      if (!uuid(projectId) || !record(view) || view.projectId !== projectId || !revision(view.settingsRevision) ||
          (view.settingsRevision === 0 ? view.digest !== null || view.settings !== null :
            !digest(view.digest) || !record(view.settings))) throw new Error("Invalid settings receipt");
      const has = view.settings !== null && Object.hasOwn(view.settings, key);
      const stored = has ? view.settings[key] : null;
      const value = effective ? view.effective?.[key] : stored ?? defaultValue;
      if (!valid(value) || (has && !valid(stored)) || !same(value, stored ?? defaultValue)) throw new Error("Invalid setting receipt");
      return structuredClone({ revision: view.settingsRevision, digest: view.digest, value, stored });
    },
    patch(baseSettingsRevision, value, clientMutationId) {
      if (!revision(baseSettingsRevision) || !uuid(clientMutationId) || (value !== null && !valid(value))) {
        throw new TypeError("Invalid setting mutation.");
      }
      return structuredClone({ baseSettingsRevision, setting: key, value, clientMutationId });
    },
    valueOf: patch => patch.value,
    accept(receipt, projectId, patch) {
      if (!record(receipt) || receipt.projectId !== projectId || receipt.clientMutationId !== patch.clientMutationId ||
          receipt.setting !== key || !nullable(receipt.value, patch.value) ||
          !revision(receipt.settingsRevision) || receipt.settingsRevision <= patch.baseSettingsRevision ||
          !digest(receipt.digest) || typeof receipt.duplicateDelivery !== "boolean") throw new Error("Invalid mutation receipt");
      return { revision: receipt.settingsRevision, digest: receipt.digest };
    },
  };
}

/**
 * One verified project/session lifetime; independent of the document writer and DOM remounts.
 * request: how this one setting is sent, when Authoring's own address is not where it is saved.
 * access.role and access.headers are read at each use, so a live role change needs no new controller.
 */
export function createSettingController(kind, access, { request = access.request ?? fetch } = {}) {
  const { projectId, mutationId = () => crypto.randomUUID(), now = () => new Date() } = access;
  if (!uuid(projectId)) throw new TypeError("Invalid project.");
  const path = kind.path(projectId);
  const canWrite = () => access.role === "producer";
  const lifetime = new AbortController();
  const listeners = new Set();
  let data = { phase: "idle", current: null, draft: null, intended: null, open: false, message: "" };
  let pendingPatch = null;
  const disposed = () => lifetime.signal.aborted;
  const state = () => structuredClone({ ...(canWrite() ? data : readerView(data)), writable: canWrite() });
  const emit = patch => {
    if (disposed()) return;
    data = { ...data, ...patch };
    for (const listener of listeners) listener(state());
  };
  const send = (method, body, target = path) => request(target, {
    method, credentials: "same-origin", cache: "no-store", redirect: "error",
    signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)]),
    headers: { ...access.headers, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  async function read(patch) {
    const response = await send("GET", undefined, settingsReadbackPath(path, patch));
    if (!response.ok) throw new Error("Settings unavailable");
    const view = await response.json();
    const current = kind.read(view, projectId);
    // A previously verified head must never move backwards or change digest in place.
    if (data.current && (current.revision < data.current.revision ||
        (current.revision === data.current.revision && current.digest !== data.current.digest))) {
      throw new Error("Stale settings receipt");
    }
    const attribution = patch?.setting === undefined ? null : conflictAttribution(view.settingChange, current, patch.setting, kind.same);
    return attribution ? { ...current, attribution } : current;
  }
  const editable = () => ["ready", "failed", "conflict"].includes(data.phase);
  const confirm = current => emit({ phase: "ready", current, intended: null, draft: structuredClone(current.value),
    message: "Saved " + savedTime(now()) + kind.note });
  // The write got no usable answer. Only a verified readback may say whether it took effect.
  async function settle(patch) {
    const before = data.current;
    let current;
    try { current = await read(patch); } catch { return false; }
    if (disposed()) return true;
    if (current.revision > before.revision && kind.same(current.stored, kind.valueOf(patch))) confirm(current);
    else if (!kind.same(current.stored, before.stored)) {
      emit({ phase: "conflict", current, conflictName: current.attribution?.name,
        message: conflictMessage(kind, current.value, kind.valueOf(patch), current.attribution) });
    } else {
      pendingPatch = patch; // The same envelope is safe to resend even if the first one lands late.
      emit({ phase: "failed", current,
        message: "Didn’t save. VERA couldn’t reach the server. Still in effect: " + kind.label(current.value) + "." });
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
      emit({ phase: "ready", current, draft: structuredClone(current.value), message: "" });
    } catch {
      emit({ phase: "unavailable", message: kind.readFailure ?? "Could not read project settings. Retry before saving." });
    }
  }
  async function deliver(patch) {
    if (disposed() || !canWrite() || busy()) return;
    const value = kind.valueOf(patch);
    emit({ phase: "saving", intended: value, draft: structuredClone(value ?? kind.defaultValue),
      conflictName: undefined, message: "Saving…" });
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
        const refusal = kind.conflictRefusal?.(await response.clone().json().catch(() => null));
        const current = await read(patch);
        if (refusal) {
          // A semantic refusal is not an optimistic revision conflict. Never
          // offer to replay the same impossible settings transaction.
          emit({ phase: "unavailable", current, intended: null, draft: structuredClone(current.value), message: refusal });
          return;
        }
        const attribution = current.attribution ?? await readConflictAttribution(response, current, patch.setting, kind.same);
        emit({ phase: "conflict", current, conflictName: attribution?.name,
          message: conflictMessage(kind, current.value, value, attribution) });
        return;
      }
      if (response.status >= 500 && await settle(patch)) return;
      if (!response.ok) throw new Error("Write rejected");
      const receipt = await response.json();
      if (disposed()) return;
      const accepted = kind.accept(receipt, projectId, patch);
      const current = await read();
      if (current.revision < accepted.revision ||
          (current.revision === accepted.revision && current.digest !== accepted.digest)) throw new Error("Unverified readback");
      if (!kind.same(current.stored, value)) {
        emit({ phase: "conflict", current, message: "Now in effect: " + kind.label(current.value) +
          ". Your change, " + kind.label(value) + ", was saved and then replaced. It’s kept here so you can apply it again." });
        return;
      }
      confirm(current);
    } catch {
      emit({ phase: "unavailable", message: "Save could not be confirmed. Read current settings before trying again." });
    }
  }
  async function save(reset = false) {
    if (disposed() || !canWrite() || !editable() || !data.current ||
        (!reset && !kind.valid(data.draft))) return;
    const value = reset ? null : data.draft;
    if (reset ? data.current.stored === null : kind.same(value, data.current.value)) {
      // Choosing the value already in effect drops a failed or conflicting change.
      if (data.phase !== "ready") { pendingPatch = null; emit({ phase: "ready", intended: null, draft: structuredClone(data.current.value), message: "" }); }
      return;
    }
    await deliver(kind.patch(data.current.revision, value, mutationId()));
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
      if (data.phase === "idle" || (data.phase === "ready" && kind.same(data.draft, data.current?.value))) return reload();
    },
    close() { emit({ open: false }); },
    edit(value) {
      if (!disposed() && canWrite() && editable() && kind.valid(value)) {
        emit({ draft: structuredClone(value) });
      }
    },
    save, reload,
    async retry() {
      if (!disposed() && canWrite() && ["uncertain", "failed"].includes(data.phase) && pendingPatch) await deliver(pendingPatch);
    },
    async resolveConflict(applyAgain) {
      if (disposed() || !canWrite() || data.phase !== "conflict" || !data.current) return;
      if (applyAgain && !kind.same(data.intended, data.current.stored)) {
        await deliver(kind.patch(data.current.revision, data.intended, mutationId()));
      } else {
        emit({ phase: "ready", intended: null, draft: structuredClone(data.current.value), message: "" });
      }
    },
    dispose() {
      lifetime.abort();
      pendingPatch = null;
      listeners.clear();
    },
  };
}

const conflictMessage = (kind, current, mine, attribution) => "Now in effect: " + kind.label(current) +
  (attribution ? ", " + attribution.saved : "") + ". Your change, " +
  kind.label(mine) + ", wasn’t saved. It’s kept here so you can apply it again.";

/** A failed save keeps the attempted value on show; an unknown read is never presented as the default. */
export function displayedValue(state) {
  return ["unavailable", "uncertain", "loading", "conflict"].includes(state.phase) ? state.current?.value ?? null : state.draft;
}
