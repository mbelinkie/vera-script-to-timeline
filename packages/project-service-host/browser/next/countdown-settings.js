import { keepFocus } from "./settings-dom.js";
import { conflictAttribution, readConflictAttribution, settingsReadbackPath } from "./setting-controller.js";
// Project-scoped countdown intake and per-key revision CAS. Never use a
// client folder path as a host locator; the server owns the immutable asset.
const uuid = v => typeof v === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(v);
const digest = v => typeof v === "string" && /^sha256:[a-f0-9]{64}$/u.test(v);
const revision = v => Number.isSafeInteger(v) && v >= 0;
const positive = v => Number.isSafeInteger(v) && v > 0;
// Countdown art usually fades in from blank, so the automatic thumbnail is the middle frame.
const shownFrame = (v) => v.thumbnailFrame ?? Math.ceil(v.frameCount / 2);
const fields = ["assetId", "contentHash", "folderName", "projectRelativeLocator", "frameCount", "width", "height", "thumbnailFrame"];
const same = (a, b) => a === null || b === null ? a === b : fields.every(key => a?.[key] === b?.[key]);
const valid = v => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).every(k => fields.includes(k)) &&
  uuid(v.assetId) && digest(v.contentHash) && typeof v.folderName === "string" && !!v.folderName &&
  v.projectRelativeLocator === "countdowns/" + v.assetId &&
  [v.frameCount, v.width, v.height].every(positive) &&
  (!Object.hasOwn(v, "thumbnailFrame") || (positive(v.thumbnailFrame) && v.thumbnailFrame <= v.frameCount));
const rates = { "23.976": 24000 / 1001, "25": 25, "29.97": 30000 / 1001, "30": 30 };
const resolutions = { "1920x1080": [1920, 1080], "3840x2160": [3840, 2160] };
const reasons = {
  no_pngs: "The folder contains no PNG files. Export the numbered PNG frames, then choose the folder again.",
  numbering_gap: "The frame numbering has a gap or is missing. Export every numbered frame, then choose the folder again.",
  mixed_sizes: "The frames aren’t all the same size. Export every frame at one size.",
  no_transparency: "The frames have no transparency, so the countdown would cover the whole picture. Export the PNGs with an alpha channel.",
  two_sequences: "The folder holds more than one sequence. Put one sequence in its own folder and choose that.",
  different_shape: "The frames are a different shape from this project. Scaling would move the countdown out of place. Export at 1920 × 1080 or 3840 × 2160.",
  too_large: "The frames add up to more than 1 GB, which is the limit for a project’s countdown. Export a shorter countdown or smaller files, then choose the folder again.",
  invalid_png: "A PNG frame is malformed, empty, or unreadable.",
};
const chunkBytes = 256 * 1024;
// Same limit as countdown-store.ts, which enforces it. Checking here refuses
// an oversized folder before any of it is copied.
export const MAX_COUNTDOWN_CLIP_BYTES = 1_000_000_000;
class Refusal extends Error {
  constructor(code, message) { super(message || reasons[code]); this.code = code; }
}
function selection(files, maxClipBytes) {
  const all = Array.from(files);
  const folder = all[0]?.webkitRelativePath?.split("/")[0];
  if (!folder) throw new Refusal("no_pngs");
  const frames = all.filter(f => /\.png$/iu.test(f.name));
  if (frames.some(f => f.webkitRelativePath !== folder + "/" + f.name)) {
    throw new Refusal("two_sequences", "Choose a folder containing one sequence of PNGs directly, not nested PNG folders.");
  }
  if (!frames.length) throw new Refusal("no_pngs");
  if (frames.some(f => !positive(f.size))) throw new Refusal("invalid_png");
  if (frames.reduce((total, f) => total + f.size, 0) > maxClipBytes) throw new Refusal("too_large");
  return { folder, frames };
}

export function countdownFacts(value, format) {
  const [width, height] = resolutions[format.resolution];
  const size = width + " × " + height;
  return {
    facts: `${value.frameCount} frames · ${(value.frameCount / rates[format.frameRate]).toFixed(1)} s at ${format.frameRate} fps · ${value.width} × ${value.height}`,
    warning: value.width === width && value.height === height ? "" :
      `${value.folderName} is ${value.width} × ${value.height} and this project is ${size}. ` +
      (value.width > width ? "Builds scale it down to fit. It keeps its place in the frame." :
        `Builds scale it up to fit, so it will look softer than the rest of the picture. For a sharp countdown, replace it with a ${size} version.`),
  };
}
export function createCountdownSettings(access) {
  const { projectId, request = fetch, mutationId = () => crypto.randomUUID(), maxClipBytes = MAX_COUNTDOWN_CLIP_BYTES } = access;
  if (!uuid(projectId)) throw new TypeError("Invalid project.");
  const canWrite = () => access.role === "producer";
  const root = "/authoring/projects/" + projectId;
  const lifetime = new AbortController();
  const listeners = new Set();
  let data = { phase: "idle", current: null, message: "", refusal: null };
  let pending = null;
  const state = () => structuredClone({ ...data, writable: canWrite() });
  const emit = patch => {
    if (lifetime.signal.aborted) return;
    data = { ...data, ...patch };
    for (const listener of listeners) listener(state());
  };
  const alive = () => lifetime.signal.throwIfAborted();
  const send = (path, method, body, extra = {}, signal = lifetime.signal) => {
    alive();
    return request(root + path, { method, body, credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { ...access.headers, ...extra }, signal: AbortSignal.any([lifetime.signal, signal, AbortSignal.timeout(120_000)]) });
  };
  const json = (path, method, value) => send(path, method, JSON.stringify(value), { "Content-Type": "application/json" });
  async function read(patch) {
    const response = await send(settingsReadbackPath("/settings", patch), "GET");
    if (!response.ok) throw new Error("Read failed");
    const v = await response.json();
    const stored = v?.settings && Object.hasOwn(v.settings, "wallOfTextCountdown") ? v.settings.wallOfTextCountdown : null;
    const format = v?.effective?.videoFormat;
    if (v?.projectId !== projectId || !revision(v.settingsRevision) ||
        (v.settingsRevision === 0 ? v.digest !== null || v.settings !== null : !digest(v.digest) ||
          !v.settings || typeof v.settings !== "object" || Array.isArray(v.settings)) ||
        (stored !== null && (!valid(stored) || !valid(v.effective?.wallOfTextCountdown))) || !same(stored, v.effective?.wallOfTextCountdown) ||
        !format || !Object.hasOwn(rates, format.frameRate) || !Object.hasOwn(resolutions, format.resolution)) throw new Error("Invalid settings receipt");
    const current = { revision: v.settingsRevision, digest: v.digest, value: stored, format };
    const attribution = patch && conflictAttribution(v.settingChange, { ...current, stored }, patch.setting, same);
    return attribution ? { ...current, attribution } : current;
  }
  const busy = () => ["loading", "checking", "saving"].includes(data.phase);
  const editable = () => !lifetime.signal.aborted && canWrite() && ["ready", "refused"].includes(data.phase) && !!data.current;
  async function reload() {
    if (lifetime.signal.aborted || busy()) return;
    pending = null;
    emit({ phase: "loading", message: "Loading settings…", refusal: null });
    try { emit({ phase: "ready", current: await read(), message: "" }); }
    catch { emit({ phase: "unavailable", message: "Could not read project settings. Read current settings before editing." }); }
  }
  async function deliver(patch) {
    const showConflict = (current, attribution = current.attribution) =>
      emit({ phase: "conflict", current, message: (attribution ? `The current countdown was ${attribution.saved}.` :
        "Settings changed elsewhere.") + " Review the current countdown before making another change." });
    emit({ phase: "saving", message: "Saving…", refusal: null });
    let response;
    try { response = await json("/settings", "PATCH", patch); }
    catch (error) {
      if (lifetime.signal.aborted) return;
      if (error instanceof TypeError) {
        const current = await read(patch).catch(() => null);
        if (lifetime.signal.aborted) return;
        if (current?.attribution && !same(current.value, patch.value)) {
          pending = null;
          showConflict(current);
          return;
        }
      }
      pending = patch;
      emit({ phase: "uncertain", message: "Connection lost. Retry the same save or read current settings." });
      return;
    }
    if (lifetime.signal.aborted) return;
    pending = null;
    try {
      if (response.status === 409) {
        const current = await read(patch);
        showConflict(current, current.attribution ??
          await readConflictAttribution(response, { ...current, stored: current.value }, patch.setting, same));
        return;
      }
      if (!response.ok) throw new Error("Save rejected");
      const r = await response.json();
      if (r?.projectId !== projectId || r.clientMutationId !== patch.clientMutationId || r.setting !== patch.setting ||
          !same(r.value, patch.value) || (r.value !== null && !valid(r.value)) ||
          !revision(r.settingsRevision) || r.settingsRevision <= patch.baseSettingsRevision || !digest(r.digest)) throw new Error("Invalid mutation receipt");
      const current = await read();
      if (current.revision < r.settingsRevision || (current.revision === r.settingsRevision && current.digest !== r.digest)) throw new Error("Unverified readback");
      if (!same(current.value, patch.value)) {
        emit({ phase: "conflict", current, message: "Settings changed after saving. Review the current countdown." });
        return;
      }
      emit({ phase: "ready", current, message: "Saved." });
    } catch {
      emit({ phase: "unavailable", message: "Save could not be confirmed. Read current settings before trying again." });
    }
  }
  const save = value => deliver({ baseSettingsRevision: data.current.revision, setting: "wallOfTextCountdown", value, clientMutationId: mutationId() });
  async function checked(response) {
    if (response.ok) return response.json();
    if (response.status === 422) {
      const detail = await response.json();
      if (Object.hasOwn(reasons, detail?.error)) throw new Refusal(detail.error,
        detail.error === "invalid_png" && typeof detail.message === "string" && detail.message !== detail.error ? detail.message : reasons[detail.error]);
    }
    throw new Error("Upload rejected");
  }
  async function choose(files) {
    if (!editable()) return;
    let folder = Array.from(files)[0]?.webkitRelativePath?.split("/")[0] || "Selected folder";
    emit({ phase: "checking", refusal: null, message: "Checking " + folder + "…" });
    try {
      const selected = selection(files, maxClipBytes);
      folder = selected.folder;
      const { frames } = selected;
      const { assetId } = await checked(await json("/countdown/uploads", "POST", { folderName: folder, frameCount: frames.length }));
      if (!uuid(assetId)) throw new Error("Invalid upload receipt");
      const path = "/countdown/uploads/" + assetId;
      for (const [index, file] of frames.entries()) {
        for (let offset = 0; offset < file.size;) {
          alive();
          const end = Math.min(file.size, offset + chunkBytes);
          const result = await checked(await send(path + "/frames/" + (index + 1), "PUT", file.slice(offset, end), {
            "Content-Type": "application/octet-stream", "x-vera-frame-name": encodeURIComponent(file.name),
            "x-vera-frame-length": String(file.size), "x-vera-frame-offset": String(offset),
          }));
          if (result.nextOffset !== end) throw new Error("Invalid chunk receipt");
          offset = end;
        }
        emit({ message: `Checking ${folder}… ${index + 1} of ${frames.length} frames` });
      }
      const value = await checked(await send(path + "/finish", "POST"));
      alive();
      if (!valid(value) || value.assetId !== assetId || value.folderName !== folder || value.frameCount !== frames.length ||
          Object.hasOwn(value, "thumbnailFrame")) throw new Error("Invalid publication receipt");
      await save(value);
    } catch (error) {
      if (error instanceof Refusal) emit({ phase: "refused", message: "", refusal: { folder, reason: error.message } });
      else emit({ phase: "unavailable", message: "Could not check or copy the folder. Read current settings before choosing again." });
    }
  }
  return {
    state, reload, choose,
    onDispose(listener) { lifetime.signal.addEventListener("abort", listener, { once: true }); return () => lifetime.signal.removeEventListener("abort", listener); },
    subscribe(listener) {
      if (lifetime.signal.aborted) return () => {};
      listeners.add(listener); listener(state()); return () => listeners.delete(listener);
    },
    async thumbnail(ordinal) {
      const value = data.current?.value;
      if (!editable() || !value) return;
      if (ordinal !== null && (!positive(ordinal) || ordinal > value.frameCount)) {
        emit({ message: `Enter a frame from 1 to ${value.frameCount}. The thumbnail stays at frame ${shownFrame(value)}.` });
        return;
      }
      if (ordinal === null ? value.thumbnailFrame === undefined : ordinal === shownFrame(value)) return;
      const next = { ...value };
      if (ordinal === null) delete next.thumbnailFrame; else next.thumbnailFrame = ordinal;
      await save(next);
    },
    async remove() { if (editable() && data.current.value) await save(null); },
    async retry() { if (!lifetime.signal.aborted && canWrite() && data.phase === "uncertain" && pending) await deliver(pending); },
    async preview(value, signal) {
      if (!valid(value)) throw new Error("Invalid thumbnail");
      const response = await send("/countdown/assets/" + value.assetId + "/frames/" + shownFrame(value), "GET", undefined, {}, signal);
      if (!response.ok || response.headers.get("content-type") !== "image/png") throw new Error("Preview unavailable");
      return response.blob();
    },
    dispose() { lifetime.abort(); listeners.clear(); pending = null; },
  };
}

// The row lives in the existing settings dialog. Keep the real thumbnail and
// controls mounted while checking/saving; only a verified read changes them.
export function mountCountdownRow(parent, controller) {
  const doc = parent.ownerDocument;
  const make = (tag, text, attr) => {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (attr) node.setAttribute(attr, "1");
    return node;
  };
  const row = make("div");
  row.className = "ps-card countdown-settings"; row.tabIndex = -1;
  row.dataset.sub = "wot";
  const title = make("h4", "Wall of Text countdown");
  const description = make("p", "Plays full-frame over the end of the clip before each Wall of Text and ends on the cut. If that clip is shorter than the countdown, the start of the countdown is cut. Use a folder of numbered PNG frames with transparency.");
  const none = make("p", "Countdown not set. Builds currently leave the countdown out.", "data-wot-none");
  const configured = make("div", undefined, "data-wot-set");
  const folder = make("strong", undefined, "data-wot-folder");
  const facts = make("div", undefined, "data-wot-facts");
  const copied = make("p", "Copied into the project, so builds don’t depend on the folder.");
  const previewGrid = make("div"); previewGrid.className = "countdown-preview-grid";
  const still = make("div", undefined, "data-wot-still");
  const image = make("img"); image.alt = ""; image.hidden = true;
  still.append(image);
  const previewStatus = make("span"); previewStatus.setAttribute("role", "status");
  const stepper = make("div", undefined, "data-wot-thumb");
  const stepActions = make("div"); stepActions.className = "countdown-actions";
  const frame = make("input", undefined, "data-wot-frame");
  frame.type = "number"; frame.min = "1"; frame.step = "1";
  frame.setAttribute("aria-label", "Thumbnail frame number");
  const btn = (text, attr, action) => {
    const b = make("button", text, attr); b.type = "button"; b.addEventListener("click", action); return b;
  };
  const ordinal = () => { const value = controller.state().current?.value; return value ? shownFrame(value) : 1; };
  const prev = btn("‹", "data-wot-prev", () => void controller.thumbnail(ordinal() - 1));
  prev.setAttribute("aria-label", "Previous frame");
  const next = btn("›", "data-wot-next", () => void controller.thumbnail(ordinal() + 1));
  next.setAttribute("aria-label", "Next frame");
  const max = make("span");
  const reset = btn("Reset to automatic", "data-wot-auto", () => void controller.thumbnail(null));
  const commit = () => {
    if (!active) return;
    const value = frame.valueAsNumber;
    frame.value = String(ordinal());
    void controller.thumbnail(value);
  };
  frame.addEventListener("change", commit);
  frame.addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); commit(); }
  });
  stepActions.append(prev, frame, next, max, reset);
  stepper.append(make("strong", "Thumbnail frame"), stepActions,
    make("p", "Only the still changes. The countdown’s last frame still lands on the cut."));
  const cap = make("div", undefined, "data-wot-cap");
  previewGrid.append(still, stepper, cap, previewStatus);
  const warning = make("div", undefined, "data-wot-warn"); warning.setAttribute("role", "status");
  configured.append(folder, facts, copied, previewGrid, warning);
  const picker = make("input");
  picker.type = "file"; picker.multiple = true; picker.setAttribute("webkitdirectory", ""); picker.hidden = true;
  const status = make("div"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
  const refusal = make("div", undefined, "data-wot-ref"); refusal.setAttribute("role", "alert");
  const refusalTitle = make("strong"), refusalText = make("div"), keep = make("div", undefined, "data-wot-keep");
  let active = true;
  const pick = () => {
    if (!active) return;
    if (!("webkitdirectory" in picker)) { status.textContent = "This browser cannot choose a folder. Use a browser with directory selection."; return; }
    picker.value = ""; picker.click();
  };
  picker.addEventListener("change", () => { if (active && picker.files?.length) void controller.choose(picker.files); });
  const again = btn("Choose another folder…", "data-wot-again", pick);
  refusal.append(refusalTitle, refusalText, keep, again);
  const actions = make("div", undefined, "data-wot-acts"); actions.className = "countdown-actions";
  const choose = btn("Choose folder…", "data-wot-choose", pick);
  const replace = btn("Replace…", "data-wot-replace", pick);
  let confirming = false;
  const remove = btn("Remove", "data-wot-remove", () => { confirming = true; draw(controller.state()); confirm.focus(); });
  actions.append(choose, replace, remove);
  const confirmation = make("div", undefined, "data-wot-confirm");
  confirmation.setAttribute("role", "group"); confirmation.setAttribute("aria-label", "Confirm removing the countdown");
  const confirm = btn("Remove", "data-wot-ok", () => { confirming = false; void controller.remove(); });
  const cancel = btn("Cancel", "data-wot-cancel", () => { confirming = false; draw(controller.state()); remove.focus(); });
  confirmation.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); cancel.click(); }
  });
  const confirmActions = make("div"); confirmActions.className = "countdown-actions"; confirmActions.append(confirm, cancel);
  confirmation.append(make("p", "Remove the countdown? Builds from now on leave it out. Videos already built keep theirs."), confirmActions);
  const recovery = make("div"); recovery.className = "countdown-actions";
  const read = btn("Read current settings", undefined, () => void controller.reload());
  const retry = btn("Retry same save", undefined, () => void controller.retry());
  recovery.append(read, retry);
  row.append(title, description, none, configured, picker, status, refusal, actions, confirmation, recovery);
  parent.append(row);
  let previewKey, previewAbort, url;
  function clearPreview() {
    previewAbort?.abort(); previewAbort = undefined;
    if (url) URL.revokeObjectURL(url);
    url = undefined; image.removeAttribute("src"); image.hidden = true; previewStatus.textContent = "";
  }
  function showPreview(value) {
    const key = value ? value.assetId + ":" + shownFrame(value) : null;
    if (key === previewKey) return;
    previewKey = key; clearPreview();
    if (!value) return;
    const abort = new AbortController(); previewAbort = abort;
    previewStatus.textContent = "Loading thumbnail…";
    void controller.preview(value, abort.signal).then(blob => {
      if (abort.signal.aborted) return;
      url = URL.createObjectURL(blob); image.src = url; image.hidden = false; previewStatus.textContent = "";
    }).catch(() => { if (!abort.signal.aborted) previewStatus.textContent = "Thumbnail unavailable."; });
  }
  image.addEventListener("error", () => { image.hidden = true; previewStatus.textContent = "Thumbnail unavailable."; });
  const focus = keepFocus(row);
  function draw(s) {
    focus.before();
    const value = s.current?.value, ready = ["ready", "refused"].includes(s.phase);
    const enabled = s.writable && ready && !!s.current;
    none.hidden = !s.current || !!value;
    configured.hidden = !value;
    if (value) {
      folder.textContent = value.folderName;
      const info = countdownFacts(value, s.current.format);
      facts.textContent = info.facts; warning.textContent = info.warning; warning.hidden = !info.warning;
      const n = shownFrame(value);
      frame.max = String(value.frameCount);
      if (doc.activeElement !== frame || !enabled) frame.value = String(n);
      max.textContent = "of " + value.frameCount;
      cap.textContent = `Frame ${n} of ${value.frameCount}` + (value.thumbnailFrame === undefined ? " · automatic" : "");
      still.setAttribute("role", "img");
      still.setAttribute("aria-label", `Thumbnail: frame ${n} of ${value.folderName} on a checkerboard that shows where it’s transparent`);
      prev.disabled = !enabled || n <= 1; next.disabled = !enabled || n >= value.frameCount;
      frame.disabled = !enabled; reset.hidden = value.thumbnailFrame === undefined; reset.disabled = !enabled;
    }
    showPreview(value);
    stepper.hidden = !s.writable;
    if (!enabled || !value) confirming = false;
    actions.hidden = !s.writable || !s.current || confirming || !!s.refusal;
    choose.hidden = !!value; replace.hidden = remove.hidden = !value;
    choose.disabled = replace.disabled = remove.disabled = !enabled;
    confirmation.hidden = !confirming;
    refusal.hidden = !s.refusal;
    if (s.refusal) {
      refusalTitle.textContent = "Can’t use “" + s.refusal.folder + "”";
      refusalText.textContent = s.refusal.reason;
      keep.textContent = value ? "Still using " + value.folderName + "." : "Builds still leave the countdown out.";
    }
    again.hidden = !s.writable; again.disabled = !enabled;
    status.textContent = s.message;
    if (s.phase === "checking") status.setAttribute("data-wot-chk", "1"); else status.removeAttribute("data-wot-chk");
    if (s.message === "Saved.") status.setAttribute("data-ps-saved", "wot"); else status.removeAttribute("data-ps-saved");
    read.hidden = !["unavailable", "uncertain", "conflict"].includes(s.phase);
    retry.hidden = s.phase !== "uncertain" || !s.writable;
    recovery.hidden = read.hidden && retry.hidden;
    focus.after(["loading", "checking", "saving"].includes(s.phase));
  }
  const unsubscribe = controller.subscribe(draw);
  if (["idle", "ready", "refused"].includes(controller.state().phase)) void controller.reload();
  const cleanup = () => {
    active = false; unsubscribe(); clearPreview(); row.remove(); removeDispose();
  };
  const removeDispose = controller.onDispose(cleanup);
  return cleanup;
}
