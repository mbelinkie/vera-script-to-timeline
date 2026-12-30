// Geometry only: all coordinates are logical page units except the draw threshold.
const PAGE_WIDTH = 1280;
const PAGE_HEIGHT = 2880;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function finitePoint(point) {
  return point != null && Number.isFinite(point.x) && Number.isFinite(point.y);
}

function pageSize(drag) {
  return { width: drag.pageWidth ?? PAGE_WIDTH, height: drag.pageHeight ?? PAGE_HEIGHT };
}

function validBox(box, page) {
  return Number.isFinite(page.width) && Number.isFinite(page.height) &&
    page.width > 0 && page.height > 0 && finitePoint(box) && Number.isFinite(box.width) && Number.isFinite(box.height) &&
    box.x >= 0 && box.y >= 0 && box.width > 0 && box.height > 0 &&
    box.x + box.width <= page.width && box.y + box.height <= page.height;
}

function activeDrag({ phase, start, point }) {
  return (phase === "start" || phase === "move" || phase === "end") &&
    finitePoint(start) && finitePoint(point);
}

function delta(drag) {
  if (!activeDrag(drag) || !validBox(drag.box, pageSize(drag))) return null;
  const x = drag.point.x - drag.start.x;
  const y = drag.point.y - drag.start.y;
  return Number.isFinite(x) && Number.isFinite(y) && (x !== 0 || y !== 0) ? { x, y } : null;
}

function changed(box, proposal, page) {
  return validBox(proposal, page) &&
    (box.x !== proposal.x || box.y !== proposal.y ||
      box.width !== proposal.width || box.height !== proposal.height) ? proposal : null;
}

/** Normalize a draw and intersect it with the page. Do not apply the resize minimum. */
export function drawBox(drag) {
  if (!activeDrag(drag) || !finitePoint(drag.startScreen) || !finitePoint(drag.screenPoint)) return null;
  const { start, point, startScreen, screenPoint } = drag;
  const page = pageSize(drag);
  const dx = Math.abs(screenPoint.x - startScreen.x);
  const dy = Math.abs(screenPoint.y - startScreen.y);
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx <= 6 || dy <= 6) return null;
  const x = Math.max(0, Math.min(start.x, point.x));
  const y = Math.max(0, Math.min(start.y, point.y));
  const width = Math.min(page.width, Math.max(start.x, point.x)) - x;
  const height = Math.min(page.height, Math.max(start.y, point.y)) - y;
  const proposal = { x, y, width, height };
  return validBox(proposal, page) ? proposal : null;
}

/** Translate from the gesture's original box, never from a previous preview. */
export function moveBox(drag) {
  const d = delta(drag);
  if (!d) return null;
  const { box } = drag;
  const page = pageSize(drag);
  return changed(box, {
    x: clamp(box.x + d.x, 0, page.width - box.width),
    y: clamp(box.y + d.y, 0, page.height - box.height),
    width: box.width,
    height: box.height,
  }, page);
}

/** Keep the opposite corner fixed; crossing it clamps at the minimum, not a flip. */
export function resizeBox(drag) {
  const d = delta(drag);
  const { box, scale, corner } = drag;
  const page = pageSize(drag);
  if (!d || !Number.isFinite(scale) || scale <= 0 ||
    !["nw", "ne", "sw", "se"].includes(corner)) return null;
  const west = corner === "nw" || corner === "sw";
  const north = corner === "nw" || corner === "ne";
  const anchorX = west ? box.x + box.width : box.x;
  const anchorY = north ? box.y + box.height : box.y;
  const maxWidth = west ? anchorX : page.width - anchorX;
  const maxHeight = north ? anchorY : page.height - anchorY;
  const minimum = Math.max(4, 8 / scale);
  // Subtracting a fractional anchor can round an exact fit below the minimum.
  // Apply the minimum last and let validBox check the resulting page edges.
  const width = Math.max(minimum, Math.min(maxWidth, box.width + (west ? -d.x : d.x)));
  const height = Math.max(minimum, Math.min(maxHeight, box.height + (north ? -d.y : d.y)));
  return changed(box, {
    x: west && width !== box.width ? anchorX - width : box.x,
    y: north && height !== box.height ? anchorY - height : box.y,
    width,
    height,
  }, page);
}
