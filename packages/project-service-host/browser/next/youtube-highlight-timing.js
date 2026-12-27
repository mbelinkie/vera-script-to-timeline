// Transient source-word positions, not token text or playback time. The caller
// owns stable anchor binding and commits; null means no effective edit.
export const DEFAULT_FADE_SECONDS = 0.3;

const position = value => Number.isSafeInteger(value) && value >= 0;
const validAnchors = group => position(group.start) &&
  (group.end === null || (position(group.end) && group.end > group.start));
const validTrack = (group, count) => validAnchors(group) &&
  Number.isSafeInteger(count) && count > 0 && group.start < count &&
  (group.end === null || group.end < count);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function proposeStart(group, count, target) {
  if (!validTrack(group, count) || !Number.isSafeInteger(target)) return null;
  const start = clamp(target, 0, (group.end ?? count) - 1);
  return start === group.start ? null : { ...group, start };
}

export function proposeEnd(group, count, target) {
  if (!validTrack(group, count)) return null;
  // Selecting the last word starts a real fade; passing it removes the end.
  if (target === "beyond") return group.end === null ? null : { ...group, end: null };
  if (!Number.isSafeInteger(target) || group.start >= count - 1) return null;
  const end = clamp(target, group.start + 1, count - 1);
  return end === group.end ? null : { ...group, end };
}

export function fadeSeconds(group, field) {
  return group[field] ?? DEFAULT_FADE_SECONDS;
}

export function step(group, field, direction) {
  if (!validAnchors(group) || (field !== "fadeIn" && field !== "fadeOut") ||
    (direction !== -1 && direction !== 1) || (field === "fadeOut" && group.end === null)) return null;
  const old = fadeSeconds(group, field);
  if (!Number.isFinite(old) || old < 0.1 || old > 2) return null;
  // Use integer tenths for each proposal, never accumulate binary fractions.
  const value = clamp(Math.round(old * 10) + direction, 1, 20) / 10;
  return old === value ? null : { ...group, [field]: value };
}
