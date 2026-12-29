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
  // An upload belongs to the project even after its settings panel closes.
  const upload = (file, revision) => request("/presenter-image", lifetime.signal, {
    method: "POST", body: file, headers: {
      "Content-Type": file.type || "application/octet-stream",
      "X-VERA-Image-Name": encodeURIComponent(file.name),
      "X-VERA-Settings-Revision": String(revision),
    },
  });
  let started = false, revision = -1, key, loading, url, picture = null;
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
    started = true;
    const response = await request("/settings", signal);
    if (!response.ok) throw new Error("Settings unavailable");
    const view = await response.json();
    if (lifetime.signal.aborted || signal.aborted || view.settingsRevision < revision) return view;
    revision = view.settingsRevision;
    const still = view.settings?.presenterStill;
    const nextKey = still && still.artifactId + ":" + still.contentHash;
    if (key !== nextKey) {
      key = nextKey;
      publish(null);
      if (url) URL.revokeObjectURL(url);
      url = loading = undefined;
    }
    if (still) {
      loading ??= load(still).catch(() => null);
      const blob = await loading;
      // An older read can finish decoding after a new upload has been confirmed.
      if (!lifetime.signal.aborted && view.settingsRevision === revision && key === nextKey) {
        if (blob) {
          url ??= URL.createObjectURL(blob);
          publish({ url, framing: view.effective.framingProfile });
        } else {
          loading = undefined;
        }
      }
    }
    return view;
  }
  return {
    upload, read,
    current: () => picture,
    start() { if (!started) void read().catch(() => {}); },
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
  presenter.start();
  return presenter.subscribe(picture => { for (const show of render) show(picture); });
}
