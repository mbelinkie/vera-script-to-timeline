// Each segment is an independently verified fragmented MP4. They are appended to
// one media timeline, so playback crosses their boundaries without a new element.
const SEGMENT_SECONDS = 3n;
// Released media is bounded: stop reading once this much waits to be played,
// and drop what has already been played.
const AHEAD_SECONDS = 6;
const BEHIND_SECONDS = 6;
// Browsers round timestamps to microseconds. Far below a frame, this keeps the
// first and last frames while still trimming encoder priming and padding.
const EDGE_SECONDS = 1e-4;
export const LIBRARY_SEGMENT_TYPE = 'video/mp4; codecs="avc1.640033,mp4a.40.2"';

export function nextLibrarySegment(start, end, rate) {
  if (![start, end, rate?.numerator, rate?.denominator].every(Number.isSafeInteger) ||
      start < 0 || end <= start || rate.numerator <= 0 || rate.denominator <= 0) {
    throw new Error("Invalid Library playback bounds.");
  }
  const denominator = BigInt(rate.denominator);
  const maximum = (SEGMENT_SECONDS * BigInt(rate.numerator) + denominator - 1n) / denominator;
  const remaining = BigInt(end - start);
  return { start, end: start + Number(maximum < remaining ? maximum : remaining) };
}

export function mountLibraryPlayback(mount, read, onFrame, onStatus, onPlaying, onFailure, Source = globalThis.MediaSource) {
  const doc = mount.ownerDocument;
  let current;
  const live = op => current === op && !op.controller.signal.aborted;
  const seconds = (op, frame) => (frame - op.start) * op.rate.denominator / op.rate.numerator;
  function clear() {
    const op = current;
    current = null;
    if (op) {
      op.controller.abort();
      if (op.video) {
        if (op.callback !== undefined) op.video.cancelVideoFrameCallback?.(op.callback);
        op.video.pause();
        op.video.removeAttribute("src");
        op.video.load();
      }
      if (op.url) URL.revokeObjectURL(op.url);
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
    const attempt = {};
    op.playAttempt = attempt;
    void op.video.play().catch(() => {
      if (!live(op) || !op.wanted || op.playAttempt !== attempt) return;
      op.wanted = false;
      onPlaying(false);
      onStatus("Press Play again to start playback.");
    });
  }
  // A torn-down source never reports completion, so the abort must also settle this.
  const settled = (op, target, event) => new Promise((resolve, reject) => {
    const { signal } = op.controller;
    signal.throwIfAborted();
    target.addEventListener(event, resolve, { once: true, signal });
    target.addEventListener("error", () => reject(new Error("The browser refused verified media.")), { once: true, signal });
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  async function append(op, bounds, bytes) {
    const { buffer } = op;
    const from = seconds(op, bounds.start), to = seconds(op, bounds.end);
    buffer.timestampOffset = from;
    // The window end must always exceed its start while both move forward.
    buffer.appendWindowEnd = to + EDGE_SECONDS;
    buffer.appendWindowStart = Math.max(0, from - EDGE_SECONDS);
    let done = settled(op, buffer, "updateend");
    buffer.appendBuffer(bytes);
    await done;
    const played = op.video.currentTime - BEHIND_SECONDS;
    if (played <= 0) return;
    done = settled(op, buffer, "updateend");
    buffer.remove(0, played);
    await done;
  }
  // One read at a time. A paused or slow player keeps at most the bounded
  // lookahead, so a revoked or changed cut releases nothing further.
  async function fill(op) {
    if (!live(op) || op.filling) return;
    op.filling = true;
    try {
      while (op.cursor < op.end && seconds(op, op.cursor) - op.video.currentTime < AHEAD_SECONDS) {
        const bounds = nextLibrarySegment(op.cursor, op.end, op.rate);
        const blob = await read("segment", bounds, op.controller.signal);
        const bytes = await blob.arrayBuffer();
        await op.opened;
        if (!live(op)) return;
        if (!op.buffer) {
          op.source.duration = seconds(op, op.end);
          op.buffer = op.source.addSourceBuffer(LIBRARY_SEGMENT_TYPE);
        }
        await append(op, bounds, bytes);
        if (!live(op)) return;
        op.cursor = bounds.end;
        if (op.cursor === op.end) op.source.endOfStream();
        if (bounds.start === op.start) mount.replaceChildren(op.video);
      }
    } catch { fail(op); }
    finally { op.filling = false; }
  }
  // Without MediaSource there is no shared timeline to append to, so wait for
  // one response that holds the whole range.
  async function playWhole(op) {
    try {
      const blob = await read("preview", { start: op.start, end: op.end }, op.controller.signal);
      if (!live(op)) return;
      op.url = URL.createObjectURL(blob);
      op.video.src = op.url;
      mount.replaceChildren(op.video);
      if (op.wanted) startVideo(op);
    } catch { fail(op); }
  }
  function playRange(op) {
    const segmented = Source?.isTypeSupported?.(LIBRARY_SEGMENT_TYPE);
    const video = doc.createElement("video");
    op.video = video;
    video.playsInline = true;
    video.setAttribute("aria-label", "Logged cut video");
    const on = (event, act) => video.addEventListener(event, () => { if (live(op)) act(); });
    on("error", () => fail(op));
    on("timeupdate", () => { if (segmented) void fill(op); });
    on("waiting", () => { if (op.wanted) onStatus("Preparing playback…"); });
    on("playing", () => { if (op.wanted) onStatus(""); });
    on("play", () => {
      // The browser's own media keys may resume; a stale event is still paused.
      if (op.wanted || video.paused) return;
      op.wanted = true;
      onPlaying(true);
    });
    on("pause", () => {
      if (video.ended || !video.paused || !op.wanted) return;
      op.wanted = false;
      onPlaying(false);
      onStatus("Paused.");
    });
    on("ended", () => {
      op.finished = true;
      op.wanted = false;
      onPlaying(false);
      onStatus("Playback finished.");
    });
    const presented = (_now, { mediaTime }) => {
      if (!live(op)) return;
      const frame = op.start + Math.round(mediaTime * op.rate.numerator / op.rate.denominator);
      if (frame >= op.start && frame < op.end) onFrame(frame);
      op.callback = video.requestVideoFrameCallback(presented);
    };
    if (video.requestVideoFrameCallback) op.callback = video.requestVideoFrameCallback(presented);
    onPlaying(true);
    onStatus("Preparing playback…");
    if (!segmented) { void playWhole(op); return; }
    op.source = new Source();
    op.opened = settled(op, op.source, "sourceopen");
    op.opened.catch(() => {});
    op.url = URL.createObjectURL(op.source);
    video.src = op.url;
    startVideo(op);
    void fill(op);
  }
  async function load(action, bounds, rate, frame) {
    clear();
    onFrame(null);
    const op = { controller: new AbortController(), wanted: true, finished: false, filling: false,
      start: bounds.start, cursor: bounds.start, end: bounds.end, rate: { ...rate } };
    current = op;
    if (action !== "frame") { playRange(op); return; }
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
    // A single frame is not playback, even while its image loads.
    if (!op?.video || op.finished) return false;
    op.wanted = !op.wanted;
    onPlaying(op.wanted);
    if (op.wanted) startVideo(op);
    else {
      op.playAttempt = null;
      op.video.pause();
      onStatus("Paused.");
    }
    return true;
  }
  return { clear, load, toggle };
}
