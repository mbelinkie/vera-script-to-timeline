// r36 buildItem: zero through 2%, side-by-side through 42% when the
// available lane (after cutaway indentation) is at least 288px.
export function thumbnailGeometry(thumbs) {
  return {
    layout: thumbs <= 2 ? "zero" : thumbs <= 42 ? "adaptive" : "stacked",
    sideWidth: Math.round(72 + thumbs * 1.7) + "px",
    stackedWidth: Math.max(12, thumbs) + "%",
  };
}

export function applyThumbnailGeometry(root, thumbs) {
  const { layout, sideWidth, stackedWidth } = thumbnailGeometry(thumbs);
  root.setAttribute("data-view-thumbnails", layout);
  root.style.setProperty("--view-thumbnail-side-width", sideWidth);
  root.style.setProperty("--view-thumbnail-stacked-width", stackedWidth);
}

// r36 measureLane reads the first right cell's physical border-box width,
// including its lane padding. Use that same measurement rather than the card
// body width (which excludes padding and shrinks again for a cutaway).
export function thumbnailLaneLayout(width, compact) {
  const lane = Math.round(width);
  return { side: lane >= 288, cutawaySide: lane - (compact ? 22 : 30) >= 288 };
}

export function applyThumbnailLaneLayout(root, compact) {
  const lane = root.querySelector("[data-rowid]");
  if (!lane) return;
  const { side, cutawaySide } = thumbnailLaneLayout(lane.getBoundingClientRect().width, compact);
  for (const [key, enabled] of [["data-view-thumbnail-side", side], ["data-view-thumbnail-side-cutaway", cutawaySide]]) {
    if (enabled) root.setAttribute(key, "");
    else root.removeAttribute(key);
  }
}

// Renderers explicitly identify their own captured media slot. The preview
// may reuse only an existing design tile or a frame painted by the authorized
// picture resolver, never a URL taken from the saved document.
export function markThumbnail(card, body, media, art = "unavailable") {
  card.setAttribute("data-view-thumbnail-card", "");
  if (body) body.setAttribute("data-view-thumbnail-body", "");
  media.setAttribute("data-view-thumbnail", art);
}

const cardSelector = "[data-view-thumbnail-card]";
const artSelector = "[data-view-thumbnail]";
export const thumbnailArtAvailable = art => art === "design" || art === "frame";

export function previewPosition(rect, width, height, compact) {
  const w = Math.max(0, Math.min(compact ? 208 : 244, width - 16, (height - 20) * 16 / 9));
  return {
    width: w,
    left: Math.max(8, Math.min(rect.left - w - 10, width - w - 8)),
    top: Math.max(8, Math.min(rect.top, height - w * 9 / 16 - 12)),
  };
}

// The script region owns one fixed, noninteractive preview. It never reparents
// cards, fetches media or invokes edit handlers. Disposing the region revokes
// the preview even when an old frame request finishes after a script redraw.
export function mountThumbnailPreview(root, preferences, compact) {
  const doc = root.ownerDocument, view = doc.defaultView;
  let hover = null, focus = null, owner = null, preview = null, disposed = false;
  const zero = () => thumbnailGeometry(preferences.get().thumbs).layout === "zero";
  const cardOf = target => {
    const card = target?.closest?.(cardSelector);
    return card && root.contains(card) ? card : null;
  };
  function clear() {
    preview?.remove();
    preview = null;
    owner = null;
  }
  function reset() {
    hover = focus = null;
    clear();
  }
  function show(card) {
    clear();
    if (disposed || !zero() || !card || !root.contains(card)) return;
    const media = card.querySelector(artSelector);
    if (!media || !thumbnailArtAvailable(media.getAttribute("data-view-thumbnail"))) return;
    const image = media.querySelector("[data-presenter-image]");
    const art = view.getComputedStyle(media);
    if (!image && (!art.backgroundImage || art.backgroundImage === "none")) return;
    const rect = card.getBoundingClientRect();
    const scroller = root.closest("[data-scroller]");
    const bounds = scroller?.getBoundingClientRect();
    if (bounds && (rect.bottom <= bounds.top || rect.top >= bounds.bottom ||
        rect.right <= bounds.left || rect.left >= bounds.right)) return;
    const pos = previewPosition(rect, view.innerWidth, view.innerHeight, compact());
    if (!pos.width) return;
    preview = doc.createElement("div");
    preview.setAttribute("data-view-thumbnail-preview", "");
    preview.setAttribute("aria-hidden", "true");
    Object.assign(preview.style, {
      left: pos.left + "px", top: pos.top + "px", width: pos.width + "px",
      backgroundImage: art.backgroundImage, backgroundSize: art.backgroundSize,
      backgroundPosition: art.backgroundPosition, backgroundColor: art.backgroundColor,
    });
    if (image) preview.append(image.cloneNode());
    else if (media.getAttribute("data-view-thumbnail") === "design" && media.textContent.trim()) {
      const label = doc.createElement("span");
      label.textContent = media.textContent;
      preview.append(label);
    }
    doc.body.append(preview);
    owner = card;
  }
  const refresh = () => { const card = hover ?? focus; if (card !== owner || !preview) show(card); };
  const over = event => {
    const card = cardOf(event.target);
    if (card !== hover) { hover = card; refresh(); }
  };
  const out = event => {
    if (cardOf(event.target) === hover && cardOf(event.relatedTarget) !== hover) {
      hover = cardOf(event.relatedTarget); refresh();
    }
  };
  // Card focus is a preview trigger; a nested menu, framing or hold control
  // keeps its own keyboard behavior instead of reopening a dismissed preview.
  const focusedCard = target => cardOf(target) === target ? target : null;
  const focusIn = event => { focus = focusedCard(event.target); refresh(); };
  const focusOut = event => { focus = focusedCard(event.relatedTarget); refresh(); };
  const key = event => { if (event.key === "Escape") reset(); };
  const painted = event => {
    const card = cardOf(event.target);
    if (card && card === (hover ?? focus)) show(card);
  };
  const listeners = [
    [root, "pointerover", over], [root, "pointerout", out],
    [root, "focusin", focusIn], [root, "focusout", focusOut],
    [root, "vera-thumbnail-painted", painted],
    [doc, "keydown", key, true], [doc, "pointerdown", reset, true],
    [doc, "scroll", reset, true], [view, "resize", reset], [view, "blur", reset],
  ];
  for (const [target, type, fn, capture] of listeners) target.addEventListener(type, fn, capture);
  const unsubscribe = preferences.subscribe(reset);
  return () => {
    disposed = true;
    reset();
    unsubscribe();
    for (const [target, type, fn, capture] of listeners) target.removeEventListener(type, fn, capture);
  };
}
