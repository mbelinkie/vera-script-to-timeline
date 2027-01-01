import { sameJson } from "./setting-controller.js";

const refreshMs = 5_000;

// The settings previews and script cards share one authorized image per project page.
export function createPresenterImage(access) {
  const lifetime = new AbortController();
  const listeners = new Set();
  const path = "/authoring/projects/" + access.projectId;
  const request = (suffix, signal, init = {}) => (access.request ?? fetch)(path + suffix, {
    credentials: "same-origin", cache: "no-store", redirect: "error",
    signal: AbortSignal.any([lifetime.signal, signal, AbortSignal.timeout(12_000)]), ...init,
    headers: { ...access.headers, ...init.headers },
  });
  const post = (file, revision) => request("/presenter-image", lifetime.signal, {
    method: "POST", body: file, headers: {
      "Content-Type": file.type || "application/octet-stream",
      "X-VERA-Image-Name": encodeURIComponent(file.name),
      "X-VERA-Settings-Revision": String(revision),
    },
  });
  let started = false, latest, key, loading, url, picture = null, pendingUpload;
  function publish(next) {
    if (picture === next) return;
    picture = next;
    for (const listener of listeners) listener(picture);
  }
  async function load(still) {
    const response = await request("/presenter-image/" + encodeURIComponent(still.artifactId), lifetime.signal);
    if (!response.ok) throw new Error("Image unavailable");
    const blob = await response.blob();
    // Verify the raster before swapping out the design's silhouette.
    const bitmap = await createImageBitmap(blob);
    bitmap.close();
    return blob;
  }
  async function read(signal = lifetime.signal) {
    const response = await request("/settings", signal);
    if (!response.ok) throw Object.assign(new Error("Settings unavailable"), { status: response.status });
    const view = await response.json();
    if (lifetime.signal.aborted || signal.aborted) return view;
    if (latest && view.settingsRevision < latest.settingsRevision) return latest;
    latest = view;
    const still = view.settings?.presenterStill;
    const nextKey = still && still.artifactId + ":" + still.contentHash;
    if (key !== nextKey) {
      key = nextKey;
      publish(null);
      if (url) URL.revokeObjectURL(url);
      url = loading = undefined;
    }
    if (still) {
      const decode = loading ??= load(still).catch(() => null);
      const blob = await decode;
      // An older read can finish decoding after a new upload has been confirmed.
      if (!lifetime.signal.aborted && view.settingsRevision === latest.settingsRevision && loading === decode) {
        if (blob) {
          url ??= URL.createObjectURL(blob);
          const framing = view.effective.framingProfile;
          if (picture?.url !== url || !sameJson(picture.framing, framing)) publish({ url, framing });
        } else {
          loading = undefined;
        }
      }
    }
    return latest;
  }
  async function confirmUpload(file, revision, previousId) {
    const response = await post(file, revision).catch(() => null);
    const uncertain = !response || response.status >= 500;
    const conflict = response?.status === 409 && (await response.json()).error === "setting_conflict";
    if (!uncertain && !response.ok && !conflict) return { refusal: response.status };
    // A successful POST can outlive its panel, and its first readback can fail.
    const view = response?.ok ? await read().catch(() => {
      lifetime.signal.throwIfAborted();
      return read();
    }) : await read();
    if (!uncertain) return { view, saved: response.ok, conflict };

    const still = view.settings?.presenterStill;
    if (!still || still.artifactId === previousId || still.provenance.originalFilename !== file.name) return { view };
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
    const hex = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
    return { view, saved: still.contentHash === "sha256:" + hex };
  }

  return {
    read,
    // The active panel and any replacement panel observe the same write and readback.
    upload(file, revision, previousId) {
      pendingUpload ??= confirmUpload(file, revision, previousId).finally(() => { pendingUpload = undefined; });
      return pendingUpload;
    },
    get pendingUpload() { return pendingUpload; },
    current: () => picture,
    start(document) {
      if (started) return;
      started = true;
      let refreshing, refused;
      function refresh() {
        const headers = access.headers;
        if (refreshing || pendingUpload || (refused && headers === refused)) return;
        refreshing = read().catch(error => {
          if (error.status === 401 || error.status === 403) refused = headers;
        }).finally(() => { refreshing = undefined; });
      }
      // Use the current project-session headers on each visible-page refresh.
      const visible = () => { if (!document.hidden && listeners.size) refresh(); };
      const timer = setInterval(visible, refreshMs);
      document.addEventListener("visibilitychange", visible, { signal: lifetime.signal });
      lifetime.signal.addEventListener("abort", () => clearInterval(timer), { once: true });
      refresh();
    },
    subscribe(listener) { listeners.add(listener); listener(picture); return () => listeners.delete(listener); },
    dispose() {
      lifetime.abort();
      listeners.clear();
      if (url) URL.revokeObjectURL(url);
    },
  };
}

// Match the r7 framing: keep the requested centre where possible without
// exposing the edges of the zoomed frame.
function position(center, zoom) {
  return zoom <= 1 ? 50 : Math.max(0, Math.min(100, (center - 0.5 / zoom) / (1 - 1 / zoom) * 100));
}

export function presenterFrame(frame, framing, alt) {
  const fallback = frame.style.backgroundImage;
  const image = frame.ownerDocument.createElement("img");
  image.alt = alt;
  image.setAttribute("data-presenter-image", "");
  // Absolute positioning keeps the picture within the template's existing box.
  Object.assign(image.style, { position: "absolute", height: "auto", maxWidth: "none" });
  const role = frame.getAttribute("role"), label = frame.getAttribute("aria-label");
  const { position: originalPosition, overflow } = frame.style;
  return picture => {
    if (!picture) {
      if (!image.parentNode) return;
      image.remove();
      frame.style.backgroundImage = fallback;
      frame.style.position = originalPosition;
      frame.style.overflow = overflow;
      if (role !== null) frame.setAttribute("role", role);
      if (label !== null) frame.setAttribute("aria-label", label);
      return;
    }
    const crop = picture.framing[framing];
    const zoom = crop.zoomPercent / 100;
    const x = position(crop.centerX, zoom), y = position(crop.centerY, zoom);
    image.src = picture.url;
    Object.assign(image.style, { width: crop.zoomPercent + "%", left: x + "%", top: y + "%",
      transform: "translate(" + -x + "%, " + -y + "%)" });
    if (image.parentNode) return;
    frame.removeAttribute("role");
    frame.removeAttribute("aria-label");
    Object.assign(frame.style, { backgroundImage: "none", position: "relative", overflow: "clip" });
    frame.append(image);
  };
}

export function showPresenterOnCards(presenter, frames) {
  if (!presenter || !frames.length) return () => {};
  const render = frames.map(({ frame, framing }) => {
    const show = presenterFrame(frame, framing, (framing === "tight" ? "Tight" : "Wide") + " presenter reference");
    return picture => {
      show(picture);
      const view = frame.ownerDocument.defaultView;
      if (view?.CustomEvent) frame.dispatchEvent(new view.CustomEvent("vera-thumbnail-painted", { bubbles: true }));
    };
  });
  presenter.start(frames[0].frame.ownerDocument);
  return presenter.subscribe(picture => { for (const show of render) show(picture); });
}
