// A segment is an independently verified MP4. Keep at most the current video
// and one future blob; never let an old request or media event publish a frame.
export function nextLibrarySegment(start, end, rate) {
  if (![start, end, rate?.numerator, rate?.denominator].every(Number.isSafeInteger) ||
      start < 0 || end <= start || rate.numerator <= 0 || rate.denominator <= 0) {
    throw new Error("Invalid Library playback bounds.");
  }
  const denominator = BigInt(rate.denominator);
  const maximum = (3n * BigInt(rate.numerator) + denominator - 1n) / denominator;
  const remaining = BigInt(end - start);
  return { start, end: start + Number(maximum < remaining ? maximum : remaining) };
}

export function mountLibraryPlayback(mount, read, onFrame, onStatus, onPlaying, onFailure) {
  const doc = mount.ownerDocument;
  let current;
  const live = op => current === op && !op.controller.signal.aborted;
  function release(op) {
    const video = op.video;
    op.video = null;
    if (video) {
      if (op.callback !== undefined) video.cancelVideoFrameCallback?.(op.callback);
      video.pause();
      video.removeAttribute("src");
      video.load();
    }
    op.callback = undefined;
    if (op.url) URL.revokeObjectURL(op.url);
    op.url = null;
  }
  function clear() {
    const old = current;
    current = null;
    if (old) {
      old.controller.abort();
      old.next = null;
      release(old);
    }
    mount.replaceChildren();
    onPlaying(false);
  }
  function fail(op) {
    if (!live(op)) return;
    clear();
    onFrame(null);
    onFailure();
  }
  function startVideo(op) {
    const video = op.video;
    if (!live(op) || !op.wanted || !video || video.ended) return;
    const attempt = {};
    op.playAttempt = attempt;
    void video.play().catch(() => {
      if (!live(op) || op.video !== video || !op.wanted || op.playAttempt !== attempt) return;
      op.wanted = false;
      onPlaying(false);
      onStatus("Press Play again to start playback.");
    });
  }
  function requestNext(op, start) {
    if (!live(op) || op.next || start >= op.end) return;
    const bounds = nextLibrarySegment(start, op.end, op.rate);
    const next = { bounds, blob: null };
    op.next = next;
    void (async () => {
      try {
        const blob = await read("segment", bounds, op.controller.signal);
        if (!live(op) || op.next !== next) return;
        next.blob = blob;
        advance(op);
      } catch { fail(op); }
    })();
  }
  function advance(op) {
    if (!live(op) || !op.wanted || (op.video && !op.video.ended)) return;
    if (!op.next?.blob) {
      onStatus("Preparing playback…");
      return;
    }
    const { bounds, blob } = op.next;
    op.next = null;
    release(op);
    onFrame(null);
    const element = doc.createElement("video");
    op.video = element;
    op.url = URL.createObjectURL(blob);
    element.playsInline = true;
    element.setAttribute("aria-label", "Logged cut video");
    const owns = () => live(op) && op.video === element;
    element.addEventListener("error", () => { if (owns()) fail(op); });
    element.addEventListener("ended", () => {
      if (!owns()) return;
      if (bounds.end === op.end) {
        op.finished = true;
        op.wanted = false;
        onPlaying(false);
        onStatus("Playback finished.");
      } else {
        requestNext(op, bounds.end);
        advance(op);
      }
    });
    element.addEventListener("play", () => {
      if (!owns()) return;
      if (!op.wanted) { element.pause(); return; }
      onStatus("");
    });
    element.addEventListener("playing", () => {
      if (owns() && op.wanted) requestNext(op, bounds.end);
    });
    element.addEventListener("pause", () => {
      if (!owns() || element.ended || !element.paused || !op.wanted) return;
      op.wanted = false;
      onPlaying(false);
      onStatus("Paused.");
    });
    element.addEventListener("seeking", () => { if (owns()) onFrame(null); });
    const presented = (_now, { mediaTime }) => {
      if (!owns()) return;
      const frame = bounds.start + Math.round(mediaTime * op.rate.numerator / op.rate.denominator);
      if (frame >= bounds.start && frame < bounds.end && !element.seeking) onFrame(frame);
      op.callback = element.requestVideoFrameCallback(presented);
    };
    element.src = op.url;
    mount.replaceChildren(element);
    if (element.requestVideoFrameCallback) op.callback = element.requestVideoFrameCallback(presented);
    startVideo(op);
  }
  async function load(action, bounds, rate, frame) {
    clear();
    onFrame(null);
    const op = { controller: new AbortController(), wanted: action !== "frame",
      end: bounds.end, rate: { ...rate }, finished: false };
    current = op;
    if (action !== "frame") {
      onPlaying(true);
      onStatus("Preparing playback…");
      requestNext(op, bounds.start);
      return;
    }
    onStatus("Loading frame…");
    try {
      const blob = await read("frame", { frame }, op.controller.signal);
      if (!live(op)) return;
      op.url = URL.createObjectURL(blob);
      const picture = doc.createElement("img");
      picture.alt = `Source frame ${frame}`;
      picture.src = op.url;
      await picture.decode();
      if (!live(op)) return;
      mount.replaceChildren(picture);
      onFrame(frame);
      onStatus("");
    } catch { fail(op); }
  }
  function toggle() {
    const op = current;
    if (!op || op.finished) return false;
    // Frame-only operations are not playback, even while their image loads.
    if (!op.video && !op.next) return false;
    op.wanted = !op.wanted;
    onPlaying(op.wanted);
    if (!op.wanted) {
      op.playAttempt = null;
      op.video?.pause();
      onStatus("Paused.");
    } else if (op.video && !op.video.ended) startVideo(op);
    else advance(op);
    return true;
  }
  return { clear, load, toggle };
}
