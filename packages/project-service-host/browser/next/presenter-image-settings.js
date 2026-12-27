import { button, keepFocus } from "./settings-dom.js";
import { presenterFrame } from "./presenter-image.js";

const maxImageBytes = 8 * 1024 * 1024;
const refusals = {
  400: "The image couldn’t be saved. Choose the image again.",
  403: "Only a Producer can change the presenter image.",
  413: "Choose an image no larger than 8 MB.",
  415: "Choose a valid PNG or JPEG image.",
  422: "Choose a valid PNG or JPEG image within the 16 megapixel decode limit.",
};

export function mountPresenterImage({ h, row, settings, readOnly, crops, emptyNote }) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const presenter = settings.presenterImage;
  const focus = keepFocus(row);
  const upload = readOnly ? null : button(h, "Upload image…", " ps-btn-gold ps-start", { disabled: true });
  const picker = readOnly ? null : h("input", "", { type: "file", accept: "image/png,image/jpeg", hidden: true, "aria-label": "Presenter image file" });
  const status = h("span", "ps-saved", { role: "status", hidden: true });
  const errorText = h("span");
  const error = h("div", "ps-failed", { role: "alert", hidden: true }, errorText);
  row.append(...(upload ? [upload, picker] : []), status, error);
  const frames = Array.from(crops.querySelectorAll(".ps-silhouette"), (frame, index) =>
    index === 0 ? presenterFrame(frame, "wide", "Wide presenter preview")
      : presenterFrame(frame, "tight", "Tight presenter preview"));
  const unsubscribe = presenter.subscribe(picture => {
    for (const show of frames) show(picture);
  });
  let revision, savedId;

  function report(message) {
    errorText.textContent = message;
    error.hidden = !message;
  }
  function showStatus(message) {
    status.textContent = message;
    status.hidden = !message;
  }
  async function read() {
    const view = await presenter.read(signal);
    if (signal.aborted) return;
    revision = view.settingsRevision;
    const still = view.settings?.presenterStill;
    savedId = still?.artifactId;
    if (upload) {
      upload.textContent = still ? "Replace image…" : "Upload image…";
      upload.classList.toggle("ps-btn-gold", !still);
    }
    emptyNote.hidden = !!still;
    crops.style.visibility = !still || presenter.current() ? "" : "hidden";
    emptyNote.style.visibility = "";
    if (still && !presenter.current()) report("The saved presenter image couldn’t be shown.");
    return still;
  }

  async function choose(file) {
    if (upload.disabled || !settings.writable) return;
    if (file.size > maxImageBytes) {
      showStatus("");
      report(refusals[413]);
      return;
    }
    focus.before();
    upload.disabled = true;
    report("");
    showStatus("Uploading…");
    const previousId = savedId;
    try {
      const response = await presenter.request("/presenter-image", signal, { method: "POST", body: file, headers: {
        "Content-Type": file.type || "application/octet-stream",
        "X-VERA-Image-Name": encodeURIComponent(file.name),
        "X-VERA-Settings-Revision": String(revision),
      } }).catch(() => null);
      if (signal.aborted) return;
      if (!response || response.status >= 500) {
        const saved = await read();
        if (signal.aborted) return;
        if (saved && saved.artifactId !== previousId && saved.provenance.originalFilename === file.name) {
          const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
          const hex = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
          if (signal.aborted) return;
          if (saved.contentHash === "sha256:" + hex) {
            showStatus("Saved.");
            return;
          }
        }
        report("The upload couldn’t be confirmed. Choose the image again to retry.");
        return;
      }
      const conflict = response.status === 409 && (await response.json()).error === "setting_conflict";
      if (response.ok || conflict) {
        await read();
        if (signal.aborted) return;
        if (response.ok) showStatus("Saved.");
        else report("The presenter image changed while you had settings open. Choose your image again to replace it.");
      } else {
        report(refusals[response.status] ?? "The presenter image couldn’t be saved. Choose the image again.");
      }
    } catch {
      if (!signal.aborted) report("VERA couldn’t confirm the upload. Reopen Project settings to check which image was saved.");
    } finally {
      if (!signal.aborted) {
        if (status.textContent !== "Saved.") showStatus("");
        upload.disabled = !settings.writable;
        focus.after(false);
      }
    }
  }

  upload?.addEventListener("click", () => picker.click());
  picker?.addEventListener("change", () => {
    const file = picker.files?.[0];
    picker.value = "";
    if (file) void choose(file);
  });
  void read().then(() => {
    if (!signal.aborted && upload) upload.disabled = !settings.writable;
  }).catch(() => {
    if (!signal.aborted) report("The presenter image setting couldn’t be read. Reopen Project settings to try again.");
  });
  return () => { lifetime.abort(); unsubscribe(); };
}
