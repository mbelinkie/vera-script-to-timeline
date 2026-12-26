// Finds the script preview's pictures and sounds on this host (#1921). Clips and photos come from the preview media
// service (docs/script-preview-media.md), narration from the preview narration route. The player asks; nothing here plays.

const ROUTE = "/authoring/script-preview-media";
const ASK_AGAIN_MS = 1500;
/** The service keeps a file open for ten minutes. */
const RENEW_MS = 9 * 60_000;
const OPEN_FILES = 40;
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
    file = { payloadId: picture.payloadId, basis, renewAt: Date.now() + RENEW_MS, answer };
    files.set(picture.payloadId, file);
    // A failed file is forgotten, so the player's next try asks again.
    answer.catch(() => { if (files.get(file.payloadId) === file) files.delete(file.payloadId); });
    const oldest = files.values().next().value;
    if (files.size > OPEN_FILES) drop(oldest);
    return file;
  }
  /** Asks again until `enough(answer)`, or until the copy is finished. */
  async function wait(file, enough, signal) {
    let answer = await file.answer;
    while (!enough(answer) && answer.status === "preparing") {
      await new Promise(done => { setTimeout(done, ASK_AGAIN_MS); });
      if (signal.aborted || closing.signal.aborted) throw stopped();
      answer = await command({ action: "describe", handle: answer.handle }, signal);
      file.answer = Promise.resolve(answer);
    }
    if (signal.aborted) throw stopped();
    return answer;
  }

  return {
    async picture({ picture, signal }) {
      if (!picture.payloadId) return null;
      const url = answer => picture.kind === "clip" ? answer.videoUrl : answer.photoUrl;
      // Until its small copy is ready, a picture is shown from the original.
      const answer = await wait(open(picture), url, signal);
      return url(answer) ? { url: url(answer), ...(picture.kind === "clip" && Number.isFinite(answer.startSeconds) ? { startSeconds: answer.startSeconds } : {}) } : null;
    },
    async sound({ sound, picture, signal }) {
      if (sound.kind === "narration") return { url: `/authoring/projects/${projectId}/preview-narration/${sound.voice}/${sound.audioId}` };
      if (!picture?.payloadId) return null;
      const answer = await wait(open(picture), item => item.audioUrl, signal);
      if (answer.audioUrl) return { url: CLIP_SOUND + picture.payloadId, startSeconds: answer.startSeconds ?? 0 };
      if (answer.status === "ready") noSound.add(picture.id);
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
        try { await wait(open(picture), () => turn !== warming, closing.signal); } catch { /* Its card says so when it is reached. */ }
      }
    },
    close() {
      warming += 1;
      for (const file of [...files.values()]) drop(file);
      closing.abort();
    },
  };
}
