// Finds the script preview's pictures and sounds on this host (#1921). Clips and photos come from the preview media
// service (#1919), as do music and other sounds across rows; narration from the preview narration route. The player asks; nothing here plays.
import { isRowAudio } from "./script-preview-player.js";

const ROUTE = "/authoring/script-preview-media";
const ASK_AGAIN_MS = 1500;
/** The service keeps a file open for ten minutes. */
const RENEW_MS = 9 * 60_000;
/** Well under the service's own limit. A file the player holds is never closed to make room. */
const OPEN_FILES = 60, WARM_FILES = 30;
/** Stands for a clip's sound whichever file it is in, so a save or a renewal never interrupts the player. */
const CLIP_SOUND = "preview-clip-sound:";
const stopped = () => new DOMException("Stopped", "AbortError");

/**
 * `head()` is the saved script the plan was made from: `{ revision, digest, rowEditRevision }`. `distance(picture)` is how
 * many frames ahead of the playhead a picture is. `onProblem(code)` hears why the service refused.
 */
export function createPreviewMedia({ projectId, headers, head, distance = () => 0, onProblem = () => {}, request = (url, init) => fetch(url, init) }) {
  const files = new Map(), noSound = new Set(), closing = new AbortController();
  let first = null, warming = 0;

  const send = (body, signal) => request(ROUTE, { method: "POST", headers: { ...headers(), "Content-Type": "application/json" }, body: JSON.stringify(body),
    credentials: "same-origin", cache: "no-store", redirect: "error", signal });
  async function command(body, signal) {
    const response = await send(body, signal), answer = await response.json().catch(() => null);
    if (response.ok && answer) return answer;
    if (body.action === "prepare") onProblem(answer?.error ?? "preview_unavailable");
    throw Object.assign(new Error("Preview media unavailable"), { code: answer?.error });
  }
  function drop(file) {
    if (files.get(file.payloadId) === file) files.delete(file.payloadId);
    void file.answer.then(({ handle }) => command({ action: "cancel", handle }, AbortSignal.timeout(5000))).catch(() => {});
  }
  /** One open file for each picture, for the script as last saved. */
  function open(picture) {
    const { revision, digest, rowEditRevision } = head(), basis = JSON.stringify([revision, digest]);
    let file = files.get(picture.payloadId);
    if (file && (file.basis !== basis || Date.now() > file.renewAt)) { drop(file); file = undefined; }
    if (file) { files.delete(file.payloadId); files.set(file.payloadId, file); return file; }
    const prepare = () => command({ action: "prepare", timelineProjectId: projectId, expectedRevision: revision, expectedDigest: digest,
      expectedRowEditRevision: rowEditRevision, payloadId: picture.payloadId, distanceFrames: Math.max(0, Math.round(distance(picture))) }, closing.signal);
    // The first answer sets the cookie the others need.
    const answer = first ? first.then(prepare) : prepare();
    first ??= answer.catch(() => { first = null; });
    file = { payloadId: picture.payloadId, basis, renewAt: Date.now() + RENEW_MS, users: 0, answer };
    files.set(picture.payloadId, file);
    // A failed file is forgotten, so the player's next try asks again.
    answer.catch(() => { if (files.get(file.payloadId) === file) files.delete(file.payloadId); });
    if (files.size > OPEN_FILES) { const spare = [...files.values()].find(item => item !== file && !item.users); if (spare) drop(spare); }
    return file;
  }
  /** Asks again until `enough(answer)`, or until the copy is finished. */
  async function wait(file, enough, signal) {
    let answer = await file.answer;
    while (!enough(answer) && answer.status === "preparing") {
      await new Promise(done => { setTimeout(done, ASK_AGAIN_MS); });
      if (signal.aborted || closing.signal.aborted) throw stopped();
      try { answer = await command({ action: "describe", handle: answer.handle }, signal); }
      catch (error) { if (!signal.aborted) drop(file); throw error; }
      file.answer = Promise.resolve(answer);
    }
    if (signal.aborted) throw stopped();
    return answer;
  }

  /** After a failed try: a finished copy's address no longer works, so open it again. */
  async function reopen(picture) {
    const file = open(picture), answer = await file.answer;
    if (answer.status !== "preparing") drop(file);
  }
  const hold = file => {
    file.users += 1;
    let held = true;
    return () => { if (held) { held = false; file.users -= 1; } };
  };

  async function articleRaster(picture, signal) {
    const { revision, digest } = head(), source = picture.source;
    const local = source?.kind === "capture_revision" ? source.identity : null;
    const research = source?.kind === "research_page_revision" ? source : null;
    const raster = local ?? research;
    if (!raster) return null;
    const pin = { captureId: source.captureId, captureVersion: local ? source.revisionId : source.revisionHash, rasterDigest: raster.rasterDigest };
    const response = await request(`/authoring/projects/${projectId}/document/page-authoring/article-raster`, {
      method: "POST", headers: { ...headers(), "Content-Type": "application/json" },
      body: JSON.stringify({ occurrenceId: picture.payloadId, expectedRevision: revision, expectedDigest: digest }),
      credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, closing.signal]),
    });
    if (!response.ok) return null;
    const answer = await response.json();
    if (signal.aborted || closing.signal.aborted || head().revision !== revision || head().digest !== digest) throw stopped();
    if (answer.pin?.captureId !== pin.captureId || answer.pin.captureVersion !== pin.captureVersion ||
        answer.pin.rasterDigest !== pin.rasterDigest || answer.width !== raster.width || answer.height !== raster.height ||
        answer.mimeType !== "image/png" || typeof answer.base64 !== "string" || !answer.base64) return null;
    const bytes = Uint8Array.from(atob(answer.base64), c => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: answer.mimeType }));
    return { url, release: () => URL.revokeObjectURL(url) };
  }

  return {
    async picture({ picture, attempt = 0, signal }) {
      if (!picture.payloadId) return null;
      if (picture.article || picture.articleNotice) return articleRaster(picture, signal);
      const url = answer => picture.kind === "clip" ? answer.videoUrl : answer.photoUrl;
      if (attempt) await reopen(picture);
      const file = open(picture);
      // Until its small copy is ready, a picture is shown from the original, unless this browser could not show that.
      const answer = await wait(file, item => !attempt && url(item), signal);
      return url(answer) ? { url: url(answer), release: hold(file), ...(picture.kind === "clip" && Number.isFinite(answer.startSeconds) ? { startSeconds: answer.startSeconds } : {}) } : null;
    },
    async sound({ sound, picture, attempt = 0, signal }) {
      if (sound.kind === "narration") return { url: `/authoring/projects/${projectId}/preview-narration/${sound.voice}/${sound.audioId}` };
      // Music and other sound across rows is its own file, named by its cue.
      const owner = isRowAudio(sound) ? { payloadId: sound.id, startFrame: sound.startFrame } : picture;
      if (!owner?.payloadId) return null;
      if (attempt) await reopen(owner);
      const file = open(owner), answer = await wait(file, item => item.audioUrl, signal);
      if (answer.audioUrl) return { url: CLIP_SOUND + owner.payloadId,
        ...(Number.isFinite(answer.startSeconds) ? { startSeconds: answer.startSeconds } : {}), release: hold(file),
        ...(answer.sourceFrameRate && { sourceFrameRate: answer.sourceFrameRate }) };
      if (picture && answer.status === "ready") noSound.add(picture.id);
      return null;
    },
    /** For the player's `fetchSound`. */
    async fetchSound(url, init) {
      const ask = address => request(address, { ...init, headers: { ...headers(), ...init.headers }, credentials: "same-origin", redirect: "error" });
      if (!url.startsWith(CLIP_SOUND)) return ask(url);
      const picture = { payloadId: url.slice(CLIP_SOUND.length) };
      for (let retried = false; ; retried = true) {
        const file = open(picture), { audioUrl } = await wait(file, item => item.audioUrl, init.signal);
        const response = await ask(audioUrl);
        if (retried || ![404, 409, 410].includes(response.status)) return response;
        drop(file);
      }
    },
    /** Whether a clip turned out to have no sound of its own, which is nothing to warn about. */
    silent: pictureId => noSound.has(pictureId),
    /** Make the small copies ahead of time, one after another, until told to stop by another call. */
    async warm(pictures) {
      const turn = ++warming;
      for (const picture of pictures) {
        if (turn !== warming || closing.signal.aborted) return;
        try {
          const file = open(picture);
          await wait(file, () => turn !== warming, closing.signal);
          // The nearest stay open and ready; a later one only had to be made.
          if (files.size > WARM_FILES && !file.users && files.get(file.payloadId) === file) drop(file);
        } catch { /* Its card says so when it is reached. */ }
      }
    },
    close() {
      warming += 1;
      for (const file of [...files.values()]) drop(file);
      closing.abort();
    },
  };
}
