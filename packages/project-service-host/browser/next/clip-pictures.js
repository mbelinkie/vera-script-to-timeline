// The real picture of a Research clip or kept still. Null keeps the design's own
// text tile. Clips: the first frame of the verified cut, or else the public
// YouTube thumbnail (a hand-marked clip has no cut the host can read a frame from).
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const version = value => Number.isSafeInteger(value) && value >= 1;
const research = (timelineId, researchProjectId, id) => [timelineId, researchProjectId, id].every(value => uuid.test(value ?? ""))
  ? "/authoring/research/" + timelineId.toLowerCase() + "/projects/" + researchProjectId.toLowerCase() : null;

export const youtubeThumbnailUrl = id => typeof id === "string" && /^[A-Za-z0-9_-]{11}$/u.test(id)
  ? "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg" : null;

export const isYouTubeThumbnail = url => typeof url === "string" &&
  /^https:\/\/i\.ytimg\.com\/vi\/[A-Za-z0-9_-]{11}\/mqdefault\.jpg$/u.test(url);

/** Only the picture reader's own answers may be painted. */
export const isPaintablePicture = url => typeof url === "string" &&
  (/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/u.test(url) || isYouTubeThumbnail(url));

export function stillPicturePath(timelineId, pin) {
  const base = research(timelineId, pin?.researchProjectId, pin?.itemId);
  return base && version(pin.itemVersion)
    ? base + "/stills/" + pin.itemId.toLowerCase() + "/thumbnail?version=" + pin.itemVersion : null;
}

export async function researchClipPicture(pictures, timelineId,
  { researchProjectId, clipId, clipVersion, youtubeVideoId, plain = false }, retry = false) {
  const base = !plain && research(timelineId, researchProjectId, clipId);
  const frame = base && version(clipVersion)
    ? await pictures?.loadClipPicture?.(base + "/clips/" + clipId.toLowerCase() + "/picture?version=" + clipVersion, retry) : null;
  return frame ?? await pictures?.loadThumbnail?.(youtubeVideoId) ?? null;
}
