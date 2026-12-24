// Pure page-space camera editing. The viewport owns conversion from screen coordinates.
const PAGE_WIDTH = 1280;
const PAGE_HEIGHT = 2880;
const MIN_WIDTH = 160;
const height = (width) => width * 9 / 16;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function finitePoint(point) {
  return point && Number.isFinite(point.x) && Number.isFinite(point.y);
}

function validCrop(crop) {
  return finitePoint(crop) && Number.isFinite(crop.width) &&
    crop.width >= MIN_WIDTH && crop.width <= PAGE_WIDTH &&
    crop.x >= 0 && crop.y >= 0 &&
    crop.x + crop.width <= PAGE_WIDTH && crop.y + height(crop.width) <= PAGE_HEIGHT;
}

function resize(crop, role, dx) {
  if (dx === 0) return null;
  const east = role.endsWith("e");
  const south = role.startsWith("s");
  const ax = east ? crop.x : crop.x + crop.width;
  const ay = south ? crop.y : crop.y + height(crop.width);
  const limit = Math.min(PAGE_WIDTH, east ? PAGE_WIDTH - ax : ax,
    (south ? PAGE_HEIGHT - ay : ay) * 16 / 9);
  // The original crop is valid, so its width fits even if calculating the limit
  // introduces a tiny floating-point discrepancy at an edge.
  const width = clamp(crop.width + (east ? dx : -dx), MIN_WIDTH, Math.max(crop.width, limit));
  if (width === crop.width) return null;
  return {
    x: east ? ax : Math.max(0, ax - width),
    y: south ? ay : Math.max(0, ay - height(width)),
    width,
  };
}

function resizeCentered(crop, role, dx) {
  if (dx === 0) return null;
  const cx = crop.x + crop.width / 2;
  const cy = crop.y + height(crop.width) / 2;
  const limit = Math.min(2 * cx, 2 * (PAGE_WIDTH - cx),
    2 * cy * 16 / 9, 2 * (PAGE_HEIGHT - cy) * 16 / 9);
  const width = clamp(crop.width + 2 * (role.endsWith("e") ? dx : -dx),
    MIN_WIDTH, Math.max(crop.width, limit));
  if (width === crop.width) return null;
  return { x: clamp(cx - width / 2, 0, PAGE_WIDTH - width),
    y: clamp(cy - height(width) / 2, 0, PAGE_HEIGHT - height(width)), width };
}

/** Always recompute from the original crop, not the prior drag proposal. */
export function cropProposal(crop, role, start, point, options = {}) {
  const empty = { crop: null, guideX: null };
  if (!validCrop(crop) || !finitePoint(start) || !finitePoint(point)) return empty;
  const dx = point.x - start.x;
  if (role === "body") {
    const dy = point.y - start.y;
    let x = dx === 0 ? crop.x : clamp(crop.x + dx, 0, PAGE_WIDTH - crop.width);
    const y = dy === 0 ? crop.y : clamp(crop.y + dy, 0, PAGE_HEIGHT - height(crop.width));
    let guideX = null;
    // The existing projection has no verified player rectangle. Only catch
    // horizontally; the threshold is in CSS pixels, never capture pixels.
    if (!options.metaKey && Number.isFinite(options.scale) && options.scale > 0 &&
        (dx !== 0 || dy !== 0) &&
        Math.abs(crop.x + dx + crop.width / 2 - PAGE_WIDTH / 2) <= 9 / options.scale) {
      guideX = PAGE_WIDTH / 2;
      x = guideX - crop.width / 2;
    }
    return { crop: x === crop.x && y === crop.y ? null : { x, y, width: crop.width }, guideX };
  }
  if (role === "nw" || role === "ne" || role === "sw" || role === "se") {
    return { ...empty, crop: options.altKey ? resizeCentered(crop, role, dx) : resize(crop, role, dx) };
  }
  return empty;
}

export function proposedCrop(crop, role, start, point, options) {
  return cropProposal(crop, role, start, point, options).crop;
}
