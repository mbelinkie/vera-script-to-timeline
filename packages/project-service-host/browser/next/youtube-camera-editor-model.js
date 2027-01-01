// Candidate frames only. The saved projection and its full source basis remain
// immutable; the host independently verifies every submitted anchor and crop.
import { layout, snap } from "./youtube-camera-holds.js";
import { cropProposal } from "./youtube-camera-crop.js";
import { wordAction } from "./youtube-timeline-model.js";

const sameRef = (a, b) => a?.tokenId === b?.tokenId &&
  a?.transcriptVersionId === b?.transcriptVersionId &&
  a?.trackId === b?.trackId && a?.trackVersion === b?.trackVersion;
function anchorAt(base, i) {
  const w = base.holds[i];
  return w ? { ref: { ...w.ref }, text: w.text, ordinal: i } : null;
}
function indexOfAnchor(base, anchor, counts) {
  const i = anchor.ordinal, w = base.holds[i];
  if (!Number.isSafeInteger(i) || !w || !sameRef(w.ref, anchor.ref) || w.text !== anchor.text ||
      counts.get(anchor.ref.tokenId) !== 1)
    throw new RangeError("Unresolved camera anchor");
  return i;
}
export function cameraLayout(saved, base) {
  const counts = new Map();
  for (const h of base.holds) counts.set(h.ref.tokenId, (counts.get(h.ref.tokenId) ?? 0) + 1);
  const holds = saved.frames.filter(f => !saved.narrationReviewIds?.includes(f.id)).map(f => ({
    id: f.id, start: indexOfAnchor(base, f.first, counts), end: indexOfAnchor(base, f.last, counts), outgoing: f.outgoing,
  }));
  return { holds, ...layout(holds) };
}
export function addCameraFrame(projection, wordId, id, preset) {
  if (!projection.saved?.enabled || projection.resolution?.status !== "ready" ||
      projection.timing.status !== "word" ||
      !wordAction(projection.timeline, wordId, "camera", true)) return null;
  const base = projection.timing.sourceBasis;
  const i = base.holds.findIndex(w => w.ref.tokenId === wordId);
  const first = anchorAt(base, i);
  const crop = preset?.crop ?? (Object.hasOwn(projection.cameraSamples, wordId) ? projection.cameraSamples[wordId] : null);
  if (!first || !crop || base.holds.filter(w => w.ref.tokenId === wordId).length !== 1 ||
      first.text !== projection.timeline.words.find(w => w.id === wordId)?.text) return null;
  const saved = projection.saved;
  const sameId = candidate => candidate.toLowerCase() === id.toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id) ||
      saved.frames.length >= 500 || saved.frames.some(f => sameId(f.id)) ||
      saved.groups.some(g => sameId(g.id) || g.boxes.some(b => sameId(b.id)))) return null;
  return [...structuredClone(saved.frames), { id, first, last: structuredClone(first),
    crop: { ...crop }, outgoing: "ease",
    ...(preset?.crop ? { preset: preset.key } : {}) }];
}
export function changeCameraEdge(saved, base, id, edge, position) {
  const { holds } = cameraLayout(saved, base);
  const ordered = [...holds].sort((a,b) => a.start-b.start);
  if ((edge === "start" && id === ordered[0]?.id) ||
      (edge === "end" && id === ordered.at(-1)?.id)) return null;
  const proposed = snap(holds, id, edge, position, base.holds.length, { extendLastStart: true });
  if (!proposed) return null;
  const first = anchorAt(base, proposed.start), last = anchorAt(base, proposed.end);
  return structuredClone(saved.frames).map(f => f.id === id ? { ...f, first, last } : f);
}
export function cameraCropProposal(saved, id, sample) {
  const frame = saved.frames.find(f => f.id === id);
  if (!frame || sample.hit?.kind !== "frame" || sample.hit.id !== id) return { frames: null, guideX: null, guideY: null };
  const { crop, ...guides } = cropProposal(frame.crop, sample.hit.role, sample.start, sample.point, sample);
  return { frames: crop ? structuredClone(saved.frames).map(f => f.id === id ? { ...f, crop } : f) : null, ...guides };
}
export function changeCameraCrop(saved, id, sample) {
  return cameraCropProposal(saved, id, sample).frames;
}
export function changeCameraTransition(saved, base, from, to, outgoing) {
  const pair = cameraLayout(saved, base).pairs.find(p => p.from === from && p.to === to);
  const earlier = saved.frames.find(f => f.id === from);
  if (!pair || !earlier || !["ease", "linear", "cut"].includes(outgoing) ||
      !pair.canMove || earlier.outgoing === outgoing) return null;
  return structuredClone(saved.frames).map(f => f.id === from ? { ...f, outgoing } : f);
}
export function deleteCameraFrame(saved, id) {
  return saved.frames.some(f => f.id === id) ? structuredClone(saved.frames.filter(f => f.id !== id)) : null;
}
