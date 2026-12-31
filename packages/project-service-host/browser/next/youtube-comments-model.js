// Research #981's account wire contract; no comment data belongs in the document.
export const HOUR = 3_600_000;
export const FIRST_CLAIM_AFTER = 10_000;
export const CLAIM_EVERY = 300_000;
const videoIdPattern = /^[A-Za-z0-9_-]{11}$/u;
const uuidPattern = /^(?:[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/iu;
export const validReservationId = value => typeof value === "string" && uuidPattern.test(value);
const str = (value, max, min = 0) => typeof value === "string" && value.length >= min && value.length <= max;
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
function safeAvatar(value) {
  if (value === undefined) return true;
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch { return false; }
}
const face = value => record(value) && str(value.author, 1000) && safeAvatar(value.avatar);
function timestamp(value) {
  if (typeof value !== "string") return false;
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.exec(value);
  if (!parts || !Number.isFinite(Date.parse(value))) return false;
  const [, year, month, day] = parts;
  const y = Number(year), m = Number(month), d = Number(day);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  return m >= 1 && m <= 12 && d >= 1 && d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}
export function validCard(value) {
  return record(value) && validReservationId(value.reservationId) &&
    typeof value.videoId === "string" && videoIdPattern.test(value.videoId) && str(value.title, 1000, 1) &&
    face(value.comment) && str(value.comment.id, 256, 1) && str(value.comment.text, 20000) &&
    timestamp(value.comment.publishedAt) && Number.isSafeInteger(value.more) && value.more >= 0 &&
    Array.isArray(value.faces) && value.faces.length <= 3 && value.faces.every(face) &&
    typeof value.showGuidance === "boolean";
}
export function commentIsFresh(card, now) {
  const age = now - Date.parse(card?.comment?.publishedAt);
  return age >= 0 && age < HOUR;
}
export function canShowComment({ now, lastKey, composing, playing, windowOpen, visible }) {
  return visible && !composing && !playing && !windowOpen && now - lastKey >= 30_000;
}
export function moreCommentsLabel(count) {
  return count > 99 ? "99+ more" : count > 0 ? "+" + count + " more" : "";
}
export function watchHref(videoId) {
  if (typeof videoId !== "string" || !videoIdPattern.test(videoId)) throw new Error("Invalid video");
  return "https://www.youtube.com/watch?v=" + videoId;
}
export function preference(value) {
  if (!record(value) || typeof value.enabled !== "boolean") throw new Error("Invalid preference");
  return value.enabled;
}
// Both the initial optional profile and every due request require this same receipt.
export function matchedYouTubeCommentsSession(session, actorId) {
  return typeof actorId === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(actorId) &&
    session?.authenticated === true && session.registered === true && session.youtubeComments === true &&
    session.user?.id === actorId && typeof session.csrfToken === "string" && !!session.csrfToken.trim();
}
