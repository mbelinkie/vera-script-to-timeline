// Pure page-space camera editing. The viewport owns conversion from screen coordinates.
const PAGE_WIDTH = 1280;
const PAGE_HEIGHT = 2880;
const MIN_WIDTH = 160;
const height = (width) => width * 9 / 16;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function finitePoint(point) {
  return point && Number.isFinite(point.x) && Number.isFinite(point.y);
}

const MAX_WIDTH = 2560;
// A frame may reach past the page (white there), but this much always stays on it.
const KEEP = 40;

function validCrop(crop, { pageWidth, pageHeight, maxCameraWidth }) {
  return finitePoint(crop) && Number.isFinite(crop.width) &&
    crop.width >= MIN_WIDTH && crop.width <= maxCameraWidth &&
    crop.x < pageWidth && crop.x + crop.width > 0 &&
    crop.y < pageHeight && crop.y + height(crop.width) > 0;
}

// The narrowest this resize may go: the page must not leave the frame.
const narrowest = (crop, ...widths) => Math.min(crop.width, Math.max(MIN_WIDTH, ...widths));

function resize(crop, role, dx, { pageWidth, pageHeight, maxCameraWidth }) {
  if (dx === 0) return null;
  const east = role.endsWith("e");
  const south = role.startsWith("s");
  const right = crop.x + crop.width, bottom = crop.y + height(crop.width);
  const width = clamp(crop.width + (east ? dx : -dx),
    narrowest(crop, east ? KEEP - crop.x : right - pageWidth + KEEP,
      (south ? KEEP - crop.y : bottom - pageHeight + KEEP) * 16 / 9), maxCameraWidth);
  if (width === crop.width) return null;
  return { x: east ? crop.x : right - width, y: south ? crop.y : bottom - height(width), width };
}

function resizeCentered(crop, role, dx, { pageWidth, pageHeight, maxCameraWidth }) {
  if (dx === 0) return null;
  const cx = crop.x + crop.width / 2;
  const cy = crop.y + height(crop.width) / 2;
  const width = clamp(crop.width + 2 * (role.endsWith("e") ? dx : -dx),
    narrowest(crop, 2 * (KEEP - cx), 2 * (cx - pageWidth + KEEP),
      2 * (KEEP - cy) * 16 / 9, 2 * (cy - pageHeight + KEEP) * 16 / 9), maxCameraWidth);
  return width === crop.width ? null : { x: cx - width / 2, y: cy - height(width) / 2, width };
}

/** Always recompute from the original crop, not the prior drag proposal. */
export function cropProposal(crop, role, start, point, options = {}) {
  const empty = { crop: null, guideX: null, guideY: null };
  const pageWidth = options.pageWidth ?? PAGE_WIDTH, pageHeight = options.pageHeight ?? PAGE_HEIGHT;
  const maxCameraWidth = options.maxCameraWidth ?? MAX_WIDTH;
  const page = { pageWidth, pageHeight, maxCameraWidth };
  if (!Number.isFinite(pageWidth) || !Number.isFinite(pageHeight) || pageWidth <= 0 || pageHeight <= 0 ||
    !Number.isFinite(maxCameraWidth) || maxCameraWidth < MIN_WIDTH || !validCrop(crop, page) || !finitePoint(start) || !finitePoint(point)) return empty;
  const dx = point.x - start.x;
  if (role === "body") {
    const dy = point.y - start.y, tall = height(crop.width);
    let x = clamp(crop.x + dx, Math.min(crop.x, KEEP - crop.width), Math.max(crop.x, pageWidth - KEEP));
    let y = clamp(crop.y + dy, Math.min(crop.y, KEEP - tall), Math.max(crop.y, pageHeight - KEEP));
    let guideX = null, guideY = null;
    // Each direction catches on its own; the distance is in CSS pixels, never capture pixels.
    if (!options.metaKey && Number.isFinite(options.scale) && options.scale > 0 && (dx !== 0 || dy !== 0)) {
      const near = 9 / options.scale;
      if (Math.abs(crop.x + dx + crop.width / 2 - pageWidth / 2) <= near) {
        guideX = pageWidth / 2;
        x = guideX - crop.width / 2;
      }
      if (Number.isFinite(options.videoCenterY) && Math.abs(crop.y + dy + tall / 2 - options.videoCenterY) <= near) {
        guideY = options.videoCenterY;
        y = guideY - tall / 2;
      }
    }
    return { crop: x === crop.x && y === crop.y ? null : { x, y, width: crop.width }, guideX, guideY };
  }
  if (role === "nw" || role === "ne" || role === "sw" || role === "se") {
    return { ...empty, crop: options.altKey ? resizeCentered(crop, role, dx, page) : resize(crop, role, dx, page) };
  }
  return empty;
}

export function proposedCrop(crop, role, start, point, options) {
  return cropProposal(crop, role, start, point, options).crop;
}
