import { button, keepFocus } from "./settings-dom.js";

export function createPresenterImageAccess(access) {
  const path = "/authoring/projects/" + access.projectId;
  return (suffix, signal, init = {}) => (access.request ?? fetch)(path + suffix, {
    credentials: "same-origin", cache: "no-store", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]), ...init,
    headers: { ...access.headers, ...init.headers },
  });
}

const maxImageBytes = 8 * 1024 * 1024;
const refusals = {
  400: "The image couldn’t be saved. Choose the image again.",
  403: "Only a Producer can change the presenter image.",
  413: "Choose an image no larger than 8 MB.",
  415: "Choose a valid PNG or JPEG image.",
  422: "Choose a valid PNG or JPEG image within the 16 megapixel decode limit.",
};

// Match the r7 framing: keep the requested centre where possible without
// exposing the edges of the zoomed frame.
function position(center, zoom) {
  return zoom <= 1 ? 50 : Math.max(0, Math.min(100, (center - 0.5 / zoom) / (1 - 1 / zoom) * 100));
}

export function mountPresenterImage({ h, row, settings, readOnly, crops, emptyNote }) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const request = (suffix, init) => settings.presenterImage(suffix, signal, init);
  const focus = keepFocus(row);
  const upload = readOnly ? null : button(h, "Upload image…", " ps-btn-gold ps-start", { disabled: true });
  const picker = readOnly ? null : h("input", "", { type: "file", accept: "image/png,image/jpeg", hidden: true, "aria-label": "Presenter image file" });
  const status = h("span", "ps-saved", { role: "status", hidden: true });
  const errorText = h("span");
  const error = h("div", "ps-failed", { role: "alert", hidden: true }, errorText);
  row.append(...(upload ? [upload, picker] : []), status, error);
  const frames = Array.from(crops.querySelectorAll(".ps-silhouette"), frame =>
    ({ frame, label: frame.getAttribute("aria-label"), silhouette: frame.style.backgroundImage }));
  let revision, savedId, previewUrl, previewKey;

  function report(message) {
    errorText.textContent = message;
    error.hidden = !message;
  }
  function showStatus(message) {
    status.textContent = message;
    status.hidden = !message;
  }
  function clearPreview() {
    for (const { frame, label, silhouette } of frames) {
      frame.replaceChildren();
      frame.style.backgroundImage = silhouette;
      frame.setAttribute("role", "img");
      frame.setAttribute("aria-label", label);
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = undefined;
    previewKey = undefined;
  }
  async function read() {
    const response = await request("/settings");
    if (!response.ok) throw new Error("Settings unavailable");
    const view = await response.json();
    if (signal.aborted) return;
    revision = view.settingsRevision;
    const still = view.settings?.presenterStill;
    savedId = still?.artifactId;
    if (upload) {
      upload.textContent = still ? "Replace image…" : "Upload image…";
      upload.classList.toggle("ps-btn-gold", !still);
    }
    emptyNote.hidden = !!still;
    if (!still) {
      clearPreview();
      crops.style.visibility = emptyNote.style.visibility = "";
      return;
    }
    const imageKey = still.artifactId + ":" + still.contentHash;
    try {
      if (previewKey !== imageKey) {
        clearPreview();
        crops.style.visibility = "hidden";
        const image = await request("/presenter-image/" + encodeURIComponent(still.artifactId));
        if (!image.ok) throw new Error("Image unavailable");
        const blob = await image.blob();
        if (signal.aborted) return;
        previewUrl = URL.createObjectURL(blob);
        previewKey = imageKey;
      }
      for (const [index, key] of ["wide", "tight"].entries()) {
        const name = index === 0 ? "Wide" : "Tight";
        const crop = view.effective.framingProfile[key];
        const zoom = crop.zoomPercent / 100;
        const { frame } = frames[index];
        const img = frame.firstElementChild ??
          h("img", "ps-presenter-preview", { alt: name + " presenter preview", src: previewUrl });
        // Match r7's scaled background positioning using the full image with its natural aspect ratio.
        const x = position(crop.centerX, zoom);
        const y = position(crop.centerY, zoom);
        img.style.width = crop.zoomPercent + "%";
        img.style.left = x + "%";
        img.style.top = y + "%";
        img.style.transform = "translate(" + -x + "%, " + -y + "%)";
        if (!img.parentElement) {
          frame.removeAttribute("role");
          frame.removeAttribute("aria-label");
          frame.style.backgroundImage = "none";
          frame.append(img);
        }
      }
      crops.style.visibility = "";
    } catch {
      if (!signal.aborted) report("The saved presenter image couldn’t be shown.");
    }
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
      const response = await request("/presenter-image", { method: "POST", body: file, headers: {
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
  return () => { lifetime.abort(); clearPreview(); };
}
