import { paintArticleFrame } from "./article-presentation-player.js";
import { graphicBackgroundAt } from "../../../contracts/browser/graphic-background-effect.js";
// Plays a script preview plan (`preview-plan/v2`). Web Audio is the only clock: every picture follows the sound that is
// being heard. No interface lives here; the panel calls play, pause and seek and is told what happened.
// See script-preview-player.d.ts for the contract.

/** Seconds of picture and sound prepared ahead of the playhead. */
const AHEAD = 5;
const VIDEO_ELEMENTS = 4;
const IMAGE_ELEMENTS = 4;
/** A parked clip is set playing this long before its cut, behind the current picture. */
const PREROLL = 0.5;
/** How long Play waits for its picture and sound before it starts without them. */
const START_WAIT_MS = 1200;
/** Full clip sound must have decoded samples before the first clock advance. */
const CLIP_START_WAIT_MS = 120_000;
const AUDIO_START_WAIT_MS = 1000;
/** A late picture leaves the previous one up this long before its card appears. */
const LATE_MS = 200;
const STALLED_MS = 1000;
/** Beyond this the clip is moved, because a gentle rate change would take too long. */
const LOST_SECONDS = 0.5;
const RETRY_MS = 2000;
const RETRIES = 3;
/** Sound files with byte ranges are read in pieces of this many seconds, so a long file costs no more than a short one. */
const PIECE_SECONDS = 4;
const WAV_HEAD_BYTES = 65536;
const SAMPLE_RATE = 48000;
const IDLE_SUSPEND_MS = 10000;
/** `currentTime` moves in steps and lags the sound thread. A sound asked for sooner than this could start late and stay late. */
const SOUND_LEAD = 0.03;
const EPSILON = 1e-6;

const fps = plan => plan.frameRate.numerator / plan.frameRate.denominator;
/** The project frame a moment falls in, as `state()` reports it. */
const frameAt = (seconds, plan) => Math.floor(seconds * fps(plan) + 1e-4);
const playable = item => item.status === "available" || item.status === "unchecked";
const stopped = () => new DOMException("Stopped", "AbortError");

/**
 * A still's slow zoom at a project frame, or null. As in Resolve's Dynamic Zoom, the middle point and the reciprocal of
 * the size move evenly from the picture's first frame to its last. The build accepts no other easing.
 */
export function pictureZoomAt(picture, frame) {
  if (!picture?.zoom) return null;
  const { start, end } = picture.zoom, last = picture.endFrame - picture.startFrame - 1;
  const along = last > 0 ? Math.min(1, Math.max(0, (frame - picture.startFrame) / last)) : 0;
  const between = (from, to) => from + (to - from) * along;
  return { focusX: between(start.focusX, end.focusX), focusY: between(start.focusY, end.focusY), scale: 1 / between(1 / start.scale, 1 / end.scale) };
}

/** Paint the same article frame as the editor, on the programme's frame clock. */
export function paintPreviewArticleAt(ctx, image, picture, frame) {
  const article = picture?.article;
  if (!ctx || !article || !Number.isSafeInteger(frame) || frame < article.recordRange.startFrame || frame >= article.recordRange.endFrame ||
      image.naturalWidth !== article.raster.width || image.naturalHeight !== article.raster.height) return false;
  const seconds = (frame - article.recordRange.startFrame) * article.frameRate.denominator / article.frameRate.numerator;
  try {
    paintArticleFrame(ctx, image, article.input, seconds, ctx.canvas.width, ctx.canvas.height);
    return true;
  } catch { return false; }
}

/** The plan's shots as pictures to put on screen, in seconds. Shots that carry straight on become one. */
export function previewSegments(plan) {
  const rate = fps(plan), pictures = new Map(plan.pictures.map(picture => [picture.id, picture]));
  const segments = [];
  for (const shot of plan.shots) {
    const picture = shot.pictureId === null ? null : pictures.get(shot.pictureId) ?? null;
    const start = shot.startFrame / rate, end = shot.endFrame / rate;
    const out = picture?.runsOutAtFrame === undefined ? end : Math.max(start, Math.min(end, picture.runsOutAtFrame / rate));
    const previous = segments.at(-1);
    if (shot.continuesPrevious && previous && previous.kind !== "card" && previous.end === start && out > start) previous.end = out;
    else if (out > start) segments.push({ start, end: out, picture, ...look(picture, shot, rate) });
    if (out < end) segments.push({ start: out, end, picture, kind: "card", text: `Clip ends here: ${picture.name}`, key: `end:${picture.id}` });
  }
  return segments;
}

function look(picture, shot, rate) {
  if (!picture) return { kind: "card", text: "No picture chosen yet", key: "none" };
  if (picture.kind === "on_camera") return { kind: "on_camera", text: picture.name, key: `on_camera:${picture.onCamera?.framing}` };
  if (!playable(picture) || picture.kind === "wall_of_text") {
    const text = picture.card ?? picture.name;
    return { kind: "card", text, key: `card:${text}` };
  }
  const offset = shot.pictureOffsetFrames / rate;
  return { kind: picture.kind === "clip" ? "video" : "image", text: picture.name, offset,
    key: JSON.stringify([picture.kind, picture.source, picture.mediaReferenceId, picture.framingPolicy ?? null, picture.article || picture.articleNotice ? picture.payloadId : null]), inPoint: clipInPoint(picture, rate) };
}

/** Seconds into the source where the picture begins. With the clip's own rate unknown, its frames are read at the project rate. */
function clipInPoint(picture, rate) {
  if (!picture?.clip) return 0;
  const own = picture.clip.frameRate;
  return picture.clip.sourceInFrame / (own ? own.numerator / own.denominator : rate);
}

/** Cap sound at the selected source end, while retaining the plan's picture and row boundaries. */
export function previewSoundEnd(sound, picture, rate, sourceRate = picture?.clip?.frameRate) {
  const clip = picture?.clip;
  const sourceEnd = clip && sourceRate && clip.sourceOutFrame !== null ?
    sound.startFrame / rate + (clip.sourceOutFrame - clip.sourceInFrame) * sourceRate.denominator / sourceRate.numerator : Infinity;
  return Math.min(Math.min(sound.endFrame, picture?.runsOutAtFrame ?? Infinity) / rate, sourceEnd);
}

/** A loaded clip's verified source clock supersedes the plan's estimate from rounded logged milliseconds. */
function useVerifiedSoundClock(item, file, rate) {
  if (item.sound.kind !== "clip" || !file?.sourceFrameRate) return;
  const sourceRate = file.sourceFrameRate;
  if (![sourceRate.numerator, sourceRate.denominator].every(value => Number.isSafeInteger(value) && value > 0))
    throw new Error("Invalid verified clip sound clock");
  item.end = previewSoundEnd(item.sound, item.picture, rate, sourceRate);
}

/** Music, ambience, sound effects and speech placed across the script's rows. */
export const isRowAudio = sound => ["music", "ambience", "effects", "dialogue"].includes(sound.kind);

/** Everything the preview can play, in seconds. Sound that exists only in a Resolve project is left to Resolve. */
export function previewSounds(plan, quietGainDb = -18) {
  const rate = fps(plan), pictures = new Map(plan.pictures.map(picture => [picture.id, picture]));
  return plan.sounds.filter(sound => (sound.kind === "narration" || sound.kind === "clip" || isRowAudio(sound) && sound.source?.artifactId) && playable(sound)).map(sound => {
    if (isRowAudio(sound)) return { start: sound.startFrame / rate, end: sound.endFrame / rate, sound, picture: null,
      key: JSON.stringify([sound.kind, sound.id, sound.source.artifactId, sound.sourceRange?.startFrame ?? 0]),
      inPoint: (sound.sourceRange?.startFrame ?? 0) / rate, gain: sound.gainDb === null ? 0 : 10 ** (sound.gainDb / 20),
      fadeIn: sound.fadeInFrames / rate, fadeOut: sound.fadeOutFrames / rate };
    const picture = sound.kind === "clip" ? pictures.get(sound.pictureId) ?? null : null;
    // A picture can occupy the rounded-up final project frame; PCM cannot.
    // Use the exact selected source range rather than demanding nonexistent tail samples.
    const end = previewSoundEnd(sound, picture, rate);
    return { start: sound.startFrame / rate, end, sound, picture,
      key: JSON.stringify(picture ? [picture.source, picture.mediaReferenceId, clipInPoint(picture, rate)] : [sound.voice, sound.audioId, sound.sourceStartFrame ?? 0]),
      inPoint: picture ? clipInPoint(picture, rate) : (sound.sourceStartFrame ?? 0) / rate,
      gain: sound.kind === "clip" && sound.level === "quiet" ? 10 ** (quietGainDb / 20) : 1 };
  }).filter(item => item.end > item.start);
}

/** A sound's level at each moment it changes between two script times; it moves evenly from one to the next. */
export function soundLevels({ start, end, gain, fadeIn = 0, fadeOut = 0 }, from, to) {
  const level = at => gain * Math.max(0, Math.min(1, fadeIn ? (at - start) / fadeIn : 1, fadeOut ? (end - at) / fadeOut : 1));
  const turns = [...(fadeIn ? [start + fadeIn] : []), ...(fadeOut ? [end - fadeOut] : [])].filter(at => at > from && at < to);
  return [from, ...turns, to].map(at => ({ at, level: level(at) }));
}

/** The same place in a replaced plan: same row, same distance into it. A deleted row gives way to the next one that is left. */
export function samePlace(before, after, seconds, rowId) {
  const from = fps(before), to = fps(after);
  const at = before.rows.findIndex(row => row.rowId === rowId);
  if (at < 0) return { seconds: 0, rowId: after.rows[0]?.rowId ?? null };
  const rows = new Map(after.rows.map(row => [row.rowId, row]));
  const same = rows.get(rowId);
  if (same) {
    const length = (same.endFrame - same.startFrame) / to;
    return { seconds: same.startFrame / to + Math.min(length, Math.max(0, seconds - before.rows[at].startFrame / from)), rowId };
  }
  const next = before.rows.slice(at + 1).find(row => rows.has(row.rowId));
  if (next) return { seconds: rows.get(next.rowId).startFrame / to, rowId: next.rowId };
  const previous = before.rows.slice(0, at).findLast(row => rows.has(row.rowId));
  return previous ? { seconds: rows.get(previous.rowId).endFrame / to, rowId: previous.rowId } : { seconds: 0, rowId: after.rows[0]?.rowId ?? null };
}

/** The layout of a PCM WAV file from its first bytes, or null for anything else. */
export function readWavHead(bytes) {
  const view = new DataView(bytes);
  const tag = at => String.fromCharCode(...new Uint8Array(bytes, at, 4));
  if (view.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let format = null;
  for (let at = 12; at + 8 <= view.byteLength;) {
    const name = tag(at), size = view.getUint32(at + 4, true);
    if (name === "fmt " && at + 24 <= view.byteLength) {
      let code = view.getUint16(at + 8, true);
      if (code === 0xfffe && size >= 40 && at + 34 <= view.byteLength) code = view.getUint16(at + 32, true);
      format = { code, channels: view.getUint16(at + 10, true), sampleRate: view.getUint32(at + 12, true), frameBytes: view.getUint16(at + 20, true), bits: view.getUint16(at + 22, true) };
    }
    if (name === "data") {
      const known = format && format.channels > 0 && format.sampleRate > 0 && format.frameBytes === format.channels * format.bits / 8 &&
        (format.code === 1 && [16, 24, 32].includes(format.bits) || format.code === 3 && format.bits === 32);
      return known ? { ...format, dataAt: at + 8, dataBytes: size } : null;
    }
    at += 8 + size + size % 2;
  }
  return null;
}

/** Interleaved PCM as one Float32Array per channel. */
export function readWavSamples(bytes, { code, channels, bits, frameBytes }) {
  const view = new DataView(bytes), frames = Math.floor(view.byteLength / frameBytes), width = bits / 8;
  return Array.from({ length: channels }, (_, channel) => {
    const samples = new Float32Array(frames);
    for (let i = 0, at = channel * width; i < frames; i += 1, at += frameBytes) {
      samples[i] = code === 3 ? view.getFloat32(at, true) : bits === 16 ? view.getInt16(at, true) / 0x8000
        : bits === 32 ? view.getInt32(at, true) / 0x80000000 : (view.getInt8(at + 2) * 65536 + view.getUint16(at, true)) / 0x800000;
    }
    return samples;
  });
}

export function createPreviewPlayer({ host, media, onChange = () => {}, onFrame = () => {}, quietGainDb = -18, fetchSound = (url, init) => fetch(url, init),
  createContext = () => new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: "interactive" }), output = context => context.destination, closeContext = true }) {
  const doc = host.ownerDocument, win = doc.defaultView;
  let plan = null, segments = [], sounds = [];
  let backdropGraphics = [], backdropFilter = "";
  let status = "paused";
  let destroyed = false;
  /** Every play, pause and seek gets a new number, so work begun for an earlier one can tell it is out of date. */
  let run = 0;
  /** While paused, `base` is the position. While playing, `base` is heard at context time `origin`. */
  let base = 0, origin = 0, latest = 0;
  let until = null;
  /** Row just played to its end: the playhead sits on the boundary but its last picture stays up. */
  let heldRowId = null;
  let context = null, master = null, idleTimer = null, clockSeen = 0, clockMoved = 0;
  let animation = null, interval = null, corrected = 0;
  let shown = null, waitingSince = null, reported = "";

  const stage = doc.createElement("div");
  style(stage, { position: "relative", width: "100%", height: "100%", overflow: "hidden", background: "#000", isolation: "isolate", containerType: "size" });
  stage.className = "script-preview-stage";
  const layer = tag => {
    const element = doc.createElement(tag);
    style(element, { position: "absolute", inset: "0", width: "100%", height: "100%", zIndex: "0", background: "#000" });
    return element;
  };
  const videos = Array.from({ length: VIDEO_ELEMENTS }, () => {
    const video = layer("video");
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.disablePictureInPicture = true;
    video.setAttribute("aria-hidden", "true");
    return video;
  });
  const images = Array.from({ length: IMAGE_ELEMENTS }, () => { const image = layer("img"); image.alt = ""; return image; });
  const card = layer("div");
  card.className = "script-preview-card";
  style(card, { display: "flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box", padding: "6%", background: "#2a2f36", color: "#e8eaed",
    font: "600 15px/1.35 Inter, system-ui, sans-serif", textAlign: "center", overflowWrap: "anywhere" });
  const onCamera = silhouette(doc);
  const articleCanvas = layer("canvas");
  articleCanvas.className = "script-preview-article";
  articleCanvas.width = 960;
  articleCanvas.height = 540;
  articleCanvas.setAttribute("aria-hidden", "true");
  style(articleCanvas, { display: "none", objectFit: "contain", pointerEvents: "none" });
  const articleContext = articleCanvas.getContext("2d");
  let paintedArticle = null;
  function hideArticle() {
    if (!paintedArticle) return;
    paintedArticle = null;
    style(articleCanvas, { display: "none", zIndex: "0" });
  }
  // Blurs what is under it. A blur on the picture itself would fade its edges into the black behind it.
  const backdrop = doc.createElement("div");
  backdrop.className = "script-preview-backdrop";
  style(backdrop, { position: "absolute", inset: "0", zIndex: "2", display: "none", pointerEvents: "none" });
  stage.append(...videos, ...images, card, onCamera.element, articleCanvas, backdrop);
  show(card, "");
  host.append(stage);

  /** Pictures being prepared or shown, by segment; sounds likewise, by sound item. */
  const surfaces = new Map(), voices = new Map();

  // ---- the clock

  /** Context time of the sound leaving the speakers now, which trails `currentTime` by the output delay. */
  function heardContextTime() {
    const now = context.currentTime, stamp = context.getOutputTimestamp?.();
    if (stamp?.performanceTime > 0) {
      const heard = stamp.contextTime + (win.performance.now() - stamp.performanceTime) / 1000;
      if (heard > now - 1 && heard < now + 0.05) return Math.min(heard, now);
    }
    return now - (context.outputLatency || context.baseLatency || 0);
  }
  function position() {
    if (status !== "playing") return base;
    latest = Math.max(latest, Math.min(base + Math.max(0, heardContextTime() - origin), limit()));
    return latest;
  }
  /** Negative while the first sound is still on its way to the speakers; clips wait for it too. */
  const untilHeard = () => Math.min(0, heardContextTime() - origin);
  const duration = () => plan ? plan.durationFrames / fps(plan) : 0;
  const limit = () => until?.seconds ?? duration();
  const contextTimeAt = seconds => origin + seconds - base;
  const rowAt = seconds => plan?.rows.find(row => row.startFrame / fps(plan) <= seconds + EPSILON && seconds + EPSILON < row.endFrame / fps(plan)) ?? null;
  const rowEnd = row => row.endFrame / fps(plan);
  const segmentAt = seconds => {
    const at = heldRowId === null ? seconds : seconds - 0.5 / fps(plan);
    return segments.find(segment => segment.start <= at + EPSILON && at + EPSILON < segment.end) ?? null;
  };

  // ---- pictures

  function begin(kind, item) {
    return { kind, item, state: "loading", controller: new AbortController(), file: null, attempts: 0, retryAt: 0 };
  }
  /** Ask the panel for a file. It may answer late, with null, or with an error. */
  async function locate(entry, request) {
    const { signal } = entry.controller;
    const file = await request({ signal });
    if (signal.aborted) { file?.release?.(); throw stopped(); }
    if (!file?.url) throw new Error("No media");
    entry.file = file;
    return file;
  }
  /** Whether the file already asked for also covers a changed entry. A whole source always does; a trimmed copy may not. */
  function covers({ file, asked }, { inPoint, offset = 0, start, end }) {
    const whole = file && file.startSeconds === undefined;
    return whole || inPoint >= asked.from - 0.001 && inPoint + offset + end - start <= asked.to + 0.001;
  }
  function askFor(entry) {
    const { inPoint, offset = 0, start, end } = entry.item;
    entry.asked = { from: inPoint, to: inPoint + offset + end - start };
  }
  function fail(entry, error) {
    if (entry.controller.signal.aborted) return;
    entry.controller.abort();
    entry.file?.release?.();
    entry.file = null;
    entry.state = "failed";
    entry.error = error;
    entry.attempts += 1;
    // A file can go out of date, as after a save; a new one is worth asking for at once. After that, wait between tries.
    entry.retryAt = win.performance.now() + (entry.attempts > 1 ? RETRY_MS : 0);
    schedule();
  }

  function openSurface(segment, element) {
    const surface = { ...begin(segment.kind, segment), element, running: false, margin: 0.15, parking: 0 };
    surfaces.set(segment, surface);
    loadSurface(surface);
  }
  function loadSurface(surface) {
    const { item: segment, element } = surface;
    surface.state = "loading";
    surface.running = false;
    surface.shift = undefined;
    surface.parkLater = false;
    askFor(surface);
    element.style.objectFit = segment.picture.framingPolicy === "cover" ? "cover" : "contain";
    const signal = surface.controller.signal;
    void (async () => {
      const file = await locate(surface, options => media.picture({ picture: segment.picture, offsetSeconds: segment.offset, durationSeconds: segment.end - segment.start, attempt: surface.attempts, ...options }));
      if (segment.kind === "image") {
        element.src = file.url;
        await element.decode();
        if (signal.aborted) return;
        surface.state = "ready";
        tick();
        return;
      }
      element.addEventListener("error", () => fail(surface, new Error(element.error?.message || "This clip could not be played")), { signal });
      element.addEventListener("ended", () => { surface.ended = true; schedule(); }, { signal });
      element.src = file.url;
      element.playbackRate = 1;
      await once(element, "loadedmetadata", signal);
      // Where the plan's source clock starts in this file. It holds for any later segment of the same picture.
      surface.shift = (file.startSeconds ?? segment.inPoint) - segment.inPoint;
      park(surface);
    })().catch(error => fail(surface, error));
  }
  const zeroOf = ({ shift, item }) => shift + item.inPoint + item.offset;
  const sourceAt = (surface, seconds) => zeroOf(surface) + seconds - surface.item.start;
  /** Where a clip should wait: a little before its cut, or at the playhead when its cut has passed. */
  function parkingPlace(surface) {
    const now = position();
    if (now < surface.item.start - EPSILON) return Math.max(0, zeroOf(surface) - PREROLL);
    if (status === "playing") return Math.max(0, sourceAt(surface, now) + surface.margin);
    // Stopped anywhere inside a frame, show that frame: the hair added when parking must not tip it into the next one.
    return Math.max(0, sourceAt(surface, status === "loading" ? now : Math.max(surface.item.start, frameAt(now, plan) / fps(plan))));
  }
  function park(surface) {
    const { element } = surface, signal = surface.controller.signal, turn = ++surface.parking;
    const place = parkingPlace(surface);
    surface.state = "loading";
    surface.running = false;
    element.pause();
    element.playbackRate = 1;
    surface.ended = place > element.duration + 0.05;
    if (surface.ended) { surface.state = "ready"; tick(); return; }
    // Frames begin on exact multiples of the frame length; a hair later avoids showing the one before.
    element.currentTime = Math.min(place + 0.001, Math.max(0, element.duration - 0.01));
    void (async () => {
      await once(element, "seeked", signal);
      while (element.readyState < 3 && turn === surface.parking) await once(element, "canplay", signal);
      if (turn !== surface.parking) return;
      surface.state = "ready";
      tick();
    })().catch(error => fail(surface, error));
  }
  function closeSurface(segment) {
    const surface = surfaces.get(segment);
    surfaces.delete(segment);
    surface.controller.abort();
    if (surface.kind === "video") surface.element.pause();
    surface.element.removeAttribute("src");
    if (surface.kind === "video") surface.element.load();
    surface.file?.release?.();
    if (shown === surface.element) show(card, "");
  }

  function preparePictures(now) {
    const current = segmentAt(now);
    const wanted = segments.filter(segment => (segment.kind === "video" || segment.kind === "image") && (segment === current || segment.start < now + AHEAD && segment.end > now + EPSILON));
    const keep = new Set([...wanted.filter(item => item.kind === "video").slice(0, VIDEO_ELEMENTS), ...wanted.filter(item => item.kind === "image").slice(0, IMAGE_ELEMENTS)]);
    // The last picture stays until its successor is up, unless its element is needed.
    for (const kind of ["video", "image"]) {
      const missing = [...keep].filter(segment => segment.kind === kind && !surfaces.has(segment));
      for (const [segment, surface] of [...surfaces]) {
        if (surface.kind === kind && !keep.has(segment) && surface.element !== shown) closeSurface(segment);
      }
      for (const segment of missing) {
        const free = () => (kind === "video" ? videos : images).find(element => ![...surfaces.values()].some(surface => surface.element === element));
        if (!free()) { const old = [...surfaces.keys()].find(item => !keep.has(item) && item.kind === kind); if (old) closeSurface(old); }
        openSurface(segment, free());
      }
    }
    for (const surface of surfaces.values()) if (keep.has(surface.item)) retry(surface, loadSurface);
  }
  function retry(entry, load) {
    if (entry.state !== "failed" || entry.attempts > RETRIES || win.performance.now() < entry.retryAt) return;
    entry.controller = new AbortController();
    load(entry);
  }

  function movePictures(now) {
    const current = segmentAt(now), wait = status === "playing" ? untilHeard() : 0;
    for (const surface of surfaces.values()) {
      if (surface.kind !== "video" || surface.state !== "ready" || surface.ended || status !== "playing" || surface.running) continue;
      if (sourceAt(surface, now) + wait + 0.02 < surface.element.currentTime) continue;
      if (now >= surface.item.end) continue;
      surface.running = true;
      surface.element.play().catch(error => { if (surface.running && error.name !== "AbortError") fail(surface, error); });
    }
    const surface = surfaces.get(current);
    if (surface?.kind !== "video" || surface.state !== "ready" || !surface.running || status !== "playing" || surface.ended) return;
    const { element } = surface;
    // A browser may stop a muted clip by itself in a hidden tab.
    if (element.paused) { surface.running = false; return; }
    if (win.performance.now() - corrected < 200) return;
    corrected = win.performance.now();
    // Only the clip being watched is ever corrected.
    const ahead = element.currentTime - sourceAt(surface, now);
    if (Math.abs(ahead) > LOST_SECONDS) {
      surface.margin = Math.min(1, surface.margin * 2);
      park(surface);
      return;
    }
    const strength = Math.abs(ahead) > 0.12 ? 0.25 : 0.06;
    const rate = Math.abs(ahead) < 0.012 ? 1 : 1 - Math.max(-strength, Math.min(strength, ahead));
    if (Math.abs(element.playbackRate - rate) > 0.004) element.playbackRate = rate;
  }

  function show(element, text) {
    if (element === card && card.textContent !== text) card.textContent = text;
    if (shown === element) return;
    hideArticle();
    if (shown) shown.style.zIndex = "0";
    element.style.zIndex = "1";
    shown = element;
  }
  function showPicture(now) {
    const segment = segmentAt(now);
    if (!segment) { waitingSince = null; show(card, ""); return; }
    if (segment.kind === "card") { waitingSince = null; show(card, segment.text); return; }
    if (segment.kind === "on_camera") { waitingSince = null; onCamera.frame(segment.picture.onCamera?.framing); show(onCamera.element, ""); return; }
    const surface = surfaces.get(segment);
    // A clip may finish a moment before its cut; only a real gap is worth a card.
    const over = surface?.ended && surface.state === "ready" && sourceAt(surface, now) > surface.element.duration + 0.1;
    const isUp = surface && surface.state === "ready" && !over && (surface.ended || segment.kind === "image" || surface.running || status !== "playing");
    if (isUp) { waitingSince = null; surface.margin = 0.15; show(surface.element, ""); return; }
    if (over) { waitingSince = null; show(card, `Clip ends here: ${segment.text}`); return; }
    if (surface?.state === "failed") { waitingSince = null; show(card, `Could not load: ${segment.text}`); return; }
    waitingSince ??= win.performance.now();
    const patience = surface && shown === surface.element ? STALLED_MS : LATE_MS;
    if (win.performance.now() - waitingSince >= patience) show(card, `Loading: ${segment.text}`);
  }

  /** The zoom comes from the frame alone, so playing to a frame and scrubbing to it show the same picture. */
  function zoomPicture(now, frame) {
    const surface = surfaces.get(segmentAt(now));
    // A picture kept up while the next one loads stays as it was.
    if (surface?.kind !== "image" || surface.element !== shown) return;
    const shot = plan.shots.find(item => item.startFrame <= frame && frame < item.endFrame);
    if (!shot) return;
    const { element } = surface, picture = plan.pictures.find(item => item.id === shot.pictureId);
    if (picture?.article) {
      if (paintedArticle?.picture === picture && paintedArticle.element === element && paintedArticle.frame === frame) return;
      if (paintPreviewArticleAt(articleContext, element, picture, frame)) {
        paintedArticle = { picture, element, frame };
        style(articleCanvas, { display: "block", zIndex: "1" });
        return;
      }
    }
    hideArticle();
    const zoom = pictureZoomAt(picture, frame);
    let transform = "";
    if (zoom) {
      let x = 0, y = 0;
      if (zoom.focusX !== 0.5 || zoom.focusY !== 0.5) {
        // The picture's own size as a share of the frame, which its framing decides.
        const wide = element.naturalWidth / element.naturalHeight / (stage.clientWidth / stage.clientHeight) || 1;
        const fit = element.style.objectFit === "cover" ? Math.max : Math.min;
        x = (0.5 - zoom.focusX) * fit(1, wide) * zoom.scale * 100;
        y = (0.5 - zoom.focusY) * fit(1, 1 / wide) * zoom.scale * 100;
      }
      transform = `translate(${x.toFixed(4)}%, ${y.toFixed(4)}%) scale(${zoom.scale.toFixed(6)})`;
    }
    if (surface.transform === transform) return;
    surface.transform = transform;
    // A moved picture may show its own cropped edges, and black past them, never the picture underneath.
    style(element, { transform, overflow: transform ? "visible" : "", boxShadow: transform ? "0 0 0 100vmax #000" : "" });
  }

  // ---- sound

  function prepareSounds(now) {
    const horizon = Math.min(now + AHEAD, limit());
    const wanted = new Set(sounds.filter(item => item.start < horizon && item.end > now + EPSILON));
    for (const item of [...voices.keys()]) if (!wanted.has(item)) closeVoice(item);
    for (const item of wanted) {
      let voice = voices.get(item);
      if (!voice) { voice = { ...begin("sound", item), pieces: new Map(), nodes: new Map() }; voices.set(item, voice); loadVoice(voice); }
      retry(voice, loadVoice);
      if (voice.state === "ready") feed(voice, now, horizon);
    }
  }
  function loadVoice(voice) {
    voice.state = "loading";
    // A retry is a new verified source request, not permission to reuse old decoded pieces.
    voice.pieces.clear();
    voice.wav = undefined;
    askFor(voice);
    const { item } = voice, { signal } = voice.controller;
    void (async () => {
      const file = await locate(voice, options => media.sound({ sound: item.sound, picture: item.picture, durationSeconds: item.end - item.start, attempt: voice.attempts, ...options }));
      // The plan can have been replaced while the file was loading. Use the current entry.
      useVerifiedSoundClock(voice.item, file, fps(plan));
      voice.zero = file.startSeconds ?? voice.item.inPoint;
      const response = await fetchSound(file.url, { signal, headers: { Range: `bytes=0-${WAV_HEAD_BYTES - 1}` } });
      if (!response.ok) throw new Error(`Sound could not be read (${response.status})`);
      let bytes = await response.arrayBuffer();
      const total = response.status === 206 ? Number(/\/(\d+)$/u.exec(response.headers.get("Content-Range") ?? "")?.[1]) : NaN;
      const wav = Number.isFinite(total) ? readWavHead(bytes) : null;
      if (wav && wav.sampleRate === audio().sampleRate) {
        // A streamed WAV may not know its own length.
        voice.wav = { ...wav, frames: Math.floor(Math.min(wav.dataBytes || Infinity, total - wav.dataAt) / wav.frameBytes) };
      } else {
        if (response.status === 206 && !(bytes.byteLength >= total)) {
          const whole = await fetchSound(file.url, { signal });
          if (!whole.ok) throw new Error(`Sound could not be read (${whole.status})`);
          bytes = await whole.arrayBuffer();
        }
        const buffer = await audio().decodeAudioData(bytes);
        if (signal.aborted) return;
        voice.pieces.set(0, { at: 0, buffer });
      }
      if (signal.aborted) return;
      voice.state = "ready";
      tick();
    })().catch(error => fail(voice, error));
  }
  function pieceNumbers(voice, from, to) {
    if (!voice.wav) return [0];
    const last = Math.ceil(voice.wav.frames / voice.wav.sampleRate / PIECE_SECONDS) - 1;
    const first = Math.max(0, Math.floor((voice.zero + from - voice.item.start) / PIECE_SECONDS + EPSILON));
    const numbers = [];
    for (let n = first; n <= last && n * PIECE_SECONDS < voice.zero + to - voice.item.start - EPSILON; n += 1) numbers.push(n);
    return numbers;
  }
  function feed(voice, now, horizon) {
    const needed = pieceNumbers(voice, Math.max(now, voice.item.start), Math.min(horizon, voice.item.end));
    for (const number of voice.pieces.keys()) if (!needed.includes(number)) voice.pieces.delete(number);
    for (const number of needed) {
      const piece = voice.pieces.get(number);
      if (!piece) loadPiece(voice, number);
      else if (piece.buffer && status === "playing" && !voice.nodes.has(number)) sound(voice, number, piece);
    }
  }
  function loadPiece(voice, number) {
    const { wav, file } = voice, { signal } = voice.controller;
    const first = number * PIECE_SECONDS * wav.sampleRate, count = Math.min(wav.frames - first, PIECE_SECONDS * wav.sampleRate);
    const piece = { at: number * PIECE_SECONDS, buffer: null };
    voice.pieces.set(number, piece);
    void (async () => {
      const from = wav.dataAt + first * wav.frameBytes;
      const response = await fetchSound(file.url, { signal, headers: { Range: `bytes=${from}-${from + count * wav.frameBytes - 1}` } });
      if (response.status !== 206) throw new Error(`Sound could not be read (${response.status})`);
      const samples = readWavSamples(await response.arrayBuffer(), wav);
      if (signal.aborted) throw stopped();
      const buffer = audio().createBuffer(wav.channels, samples[0].length, wav.sampleRate);
      samples.forEach((channel, index) => buffer.copyToChannel(channel, index));
      piece.buffer = buffer;
      voice.attempts = 0;
      tick();
    })().catch(error => { voice.pieces.delete(number); fail(voice, error); });
  }
  /** Put one piece on the clock. Its end is set now too, so a row's sound stops on time without a timer. */
  function sound(voice, number, piece) {
    const { item } = voice;
    const starts = item.start + piece.at - voice.zero;
    const soonest = base + context.currentTime - origin + SOUND_LEAD;
    const from = Math.max(starts, item.start, base, soonest), to = Math.min(starts + piece.buffer.duration, item.end, limit());
    if (to - from <= 0.001) return;
    const node = context.createBufferSource(), gain = context.createGain();
    node.buffer = piece.buffer;
    const levels = soundLevels(item, from, to);
    gain.gain.value = levels[0].level;
    if (levels.some(({ level }) => level !== levels[0].level)) levels.forEach(({ at, level }, index) => {
      if (index) gain.gain.linearRampToValueAtTime(level, contextTimeAt(at)); else gain.gain.setValueAtTime(level, contextTimeAt(at));
    });
    node.connect(gain).connect(master);
    // Whole samples, so neighbouring pieces meet without a click.
    const whole = seconds => Math.round(seconds * context.sampleRate) / context.sampleRate;
    const entry = { node, gain, zeroAt: contextTimeAt(starts), endsAt: contextTimeAt(to), levels: pieceLevels(item, starts, to) };
    voice.nodes.set(number, entry);
    node.onended = () => { node.disconnect(); gain.disconnect(); if (voice.nodes.get(number) === entry) voice.nodes.delete(number); };
    node.start(whole(contextTimeAt(from)), whole(from - starts), whole(to - from));
  }
  /** One piece's levels on the audio clock, so a new plan can tell whether what is already playing still fits it. */
  const pieceLevels = (item, starts, to) => soundLevels(item, Math.max(starts, item.start), to).map(({ at, level }) => [contextTimeAt(at), level]);
  const sameLevels = (a, b) => a.length === b.length && a.every(([at, level], index) => Math.abs(at - b[index][0]) < 0.002 && Math.abs(level - b[index][1]) < 0.01);
  function silence(voice) {
    for (const { node, gain } of voice.nodes.values()) {
      node.onended = null;
      node.stop();
      node.disconnect();
      gain.disconnect();
    }
    voice.nodes.clear();
  }
  function closeVoice(item) {
    const voice = voices.get(item);
    voices.delete(item);
    voice.controller.abort();
    silence(voice);
    voice.file?.release?.();
  }
  function audio() {
    if (context) return context;
    context = createContext();
    master = context.createGain();
    master.connect(output(context));
    // The device went away or the system took the sound: stop, and let the panel ask for another press.
    context.addEventListener("statechange", audioStateChanged);
    return context;
  }
  function audioStateChanged() {
    if (status === "playing" && context.state !== "running") stop("blocked");
  }

  // ---- running

  /** One pass: finish, load, start, correct, show. Safe to call at any time and as often as wanted. */
  function tick() {
    if (destroyed || !plan) return;
    let now = position();
    if (status === "playing") {
      if (now >= limit() - EPSILON) {
        const row = until ? until.rowId : plan.rows.findLast(item => item.endFrame > item.startFrame)?.rowId ?? null;
        now = limit();
        stop("paused");
        base = latest = now;
        heldRowId = row;
      } else if (context.currentTime !== clockSeen) { clockSeen = context.currentTime; clockMoved = win.performance.now(); }
      else if (win.performance.now() - clockMoved > STALLED_MS) stop("blocked");
    }
    preparePictures(now);
    prepareSounds(now);
    movePictures(now);
    const before = shown;
    showPicture(now);
    // The picture it replaced is no longer needed on screen, and while paused there may be no later pass to let it go.
    if (shown !== before) preparePictures(now);
    parkCovered(now);
    // A row played to its end keeps its last picture up, although the playhead is on the next row's first frame.
    const frame = Math.max(0, frameAt(now, plan) - (heldRowId === null ? 0 : 1));
    zoomPicture(now, frame);
    // Keep the legacy/no-effect playback path free of style writes. A message card stays readable.
    // A replacement plan may remove the last enabled graphic; clear its filter once.
    if (backdropGraphics.length || backdropFilter) {
      const effect = graphicBackgroundAt(frame, backdropGraphics, plan.frameRate);
      const filter = shown !== card && (effect.blur || effect.darken)
        ? `blur(${(effect.blur * 100).toFixed(4)}cqh) brightness(${1 - effect.darken})` : "";
      if (filter !== backdropFilter) {
        style(backdrop, { backdropFilter: filter, display: filter ? "block" : "none" });
        backdropFilter = filter;
      }
    }
    onFrame(frame);
    report(now);
    schedule();
  }
  /** Animation frames place the cuts; the interval keeps sound fed when the tab is hidden and frames stop. */
  function schedule() {
    const busy = !destroyed && plan && (status !== "paused" && status !== "blocked" || waitingSince !== null || [...surfaces.values(), ...voices.values()].some(item => item.state === "failed" && item.attempts <= RETRIES));
    if (busy) {
      animation ??= win.requestAnimationFrame(() => { animation = null; tick(); });
      interval ??= win.setInterval(tick, 100);
      return;
    }
    if (animation !== null) win.cancelAnimationFrame(animation);
    if (interval !== null) win.clearInterval(interval);
    animation = interval = null;
  }
  function state(now = position()) {
    const row = heldRowId ?? rowAt(now)?.rowId ?? null;
    const quiet = [...voices.values()].find(voice => voice.state === "failed" && !media.silent?.(voice.item.picture?.id) && voice.item.start <= now + EPSILON && now < voice.item.end &&
      // What was already handed to the speakers still plays; only a gap at the playhead is a problem.
      ![...voice.nodes.values()].some(entry => entry.zeroAt <= contextTimeAt(now) && contextTimeAt(now) < entry.endsAt));
    return { status, seconds: now, frame: plan ? Math.min(plan.durationFrames, frameAt(now, plan)) : 0, durationFrames: plan?.durationFrames ?? 0, rowId: row,
      card: shown === card ? card.textContent : null, soundProblem: quiet ? `Could not load the sound: ${quiet.item.sound.name}` : null };
  }
  function report(now) {
    const next = state(now), mark = JSON.stringify([next.status, next.rowId, next.card, next.soundProblem, next.durationFrames]);
    if (mark === reported) return;
    reported = mark;
    onChange(next);
  }
  function stop(next) {
    const now = position();
    run += 1;
    status = next;
    base = latest = now;
    until = null;
    for (const voice of voices.values()) silence(voice);
    for (const surface of surfaces.values()) if (surface.kind === "video") { surface.running = false; surface.element.pause(); }
    win.clearTimeout(idleTimer);
    if (context) idleTimer = win.setTimeout(() => { if (status === "paused" || status === "blocked") void context.suspend(); }, IDLE_SUSPEND_MS);
  }
  function moveTo(seconds) {
    base = latest = Math.max(0, Math.min(seconds, duration()));
    heldRowId = null;
    replace();
  }
  /** After a jump, a pause or a new plan, send loaded clips to where they are now needed. One already playing in step is left alone. */
  function replace() {
    // While paused the exact frame matters. When starting, a clip a frame out is quicker to correct than to move.
    const exact = status === "paused" || status === "blocked", near = exact ? 0.25 / fps(plan) : 0.05;
    for (const surface of surfaces.values()) {
      if (surface.kind !== "video" || surface.shift === undefined || surface.controller.signal.aborted || surface.item.end <= base + EPSILON || !segments.includes(surface.item)) continue;
      if (surface.running && status === "playing") continue;
      const off = surface.element.currentTime - 0.001 - parkingPlace(surface);
      // Even slightly early would still show the frame before.
      const parked = !surface.running && !surface.ended && surface.state === "ready" && off < near && off > (exact ? -0.0005 : -near);
      // Still on screen after a seek back: moving it now would show its first frames until the earlier picture is up.
      surface.parkLater = !parked && surface.element === shown && base < surface.item.start - EPSILON;
      if (!parked && !surface.parkLater) park(surface);
    }
  }
  /** Send a clip that was left on screen to its place, once another picture covers it or its own cut arrives. */
  function parkCovered(now) {
    for (const surface of surfaces.values()) {
      if (!surface.parkLater || surface.state === "failed" || surface.element === shown && surface.item !== segmentAt(now)) continue;
      surface.parkLater = false;
      if (!surface.running) park(surface);
    }
  }
  function secondsOf(place) {
    if (typeof place === "number") return place / fps(plan);
    const row = plan.rows.find(item => item.rowId === place.rowId);
    return row ? row.startFrame / fps(plan) : null;
  }
  function readyToStart(now) {
    const segment = segmentAt(now), surface = surfaces.get(segment);
    if (segment && (segment.kind === "video" || segment.kind === "image") && (!surface || surface.state === "loading")) return false;
    return sounds.filter(item => item.start < now + 0.3 && item.end > now + EPSILON && item.start < limit()).every(item => {
      const voice = voices.get(item);
      if (!voice || voice.state === "loading") return false;
      return voice.state === "failed" || pieceNumbers(voice, Math.max(now, item.start), Math.min(now + 0.3, item.end, limit())).every(number => voice.pieces.get(number)?.buffer);
    });
  }

  function fullClipReadiness(now) {
    const horizon = Math.min(now + AHEAD, limit());
    let waiting = false;
    for (const item of sounds) {
      if (item.sound.kind !== "clip" || item.sound.level !== "full" || item.start >= horizon || item.end <= now + EPSILON) continue;
      const voice = voices.get(item);
      // A permanently unavailable source must not prevent the rest of the script playing.
      if (voice?.state === "failed" && voice.attempts > RETRIES) continue;
      if (voice?.state !== "ready") { waiting = true; continue; }
      const from = Math.max(now, item.start), to = Math.min(horizon, item.end);
      const numbers = pieceNumbers(voice, from, to);
      if (!numbers.length) { abandonClipSound(voice); continue; }
      if (!numbers.every(number => voice.pieces.get(number)?.buffer)) { waiting = true; continue; }
      // A header or a truncated WAV does not prove the requested source samples exist.
      const first = voice.pieces.get(numbers[0]), last = voice.pieces.get(numbers.at(-1));
      if (first.at > voice.zero + from - item.start + EPSILON ||
          last.at + last.buffer.duration < voice.zero + to - item.start - 1 / context.sampleRate) {
        abandonClipSound(voice);
      }
    }
    return waiting ? "waiting" : "ready";
  }

  function abandonClipSound(voice) {
    // Do not schedule an incomplete clip late after giving up on its start.
    fail(voice, new Error("Clip sound unavailable"));
    voice.attempts = RETRIES + 1;
    voice.pieces.clear();
    silence(voice);
  }

  async function play({ from, rowOnly = false } = {}) {
    if (destroyed || !plan || !plan.durationFrames) return "nothing_to_play";
    let start = from === undefined ? position() : secondsOf(from);
    if (start === null) return "nothing_to_play";
    let row = null;
    if (rowOnly) {
      const wanted = typeof from === "object" ? from.rowId : (from === undefined ? heldRowId : null) ?? rowAt(start)?.rowId;
      row = plan.rows.find(item => item.rowId === wanted) ?? null;
      if (!row || row.endFrame === row.startFrame) return "nothing_to_play";
      if (start >= rowEnd(row) - EPSILON) start = row.startFrame / fps(plan);
    } else if (start >= duration() - EPSILON) start = 0;
    stop("loading");
    const mine = run;
    until = row ? { rowId: row.rowId, seconds: rowEnd(row) } : null;
    // Must happen inside the press itself, or the browser refuses to make sound.
    win.clearTimeout(idleTimer);
    let resumed;
    try { resumed = audio().state === "running" ? Promise.resolve() : audio().resume().catch(() => {}); } catch { stop("blocked"); tick(); return "blocked"; }
    for (const entry of [...surfaces.values(), ...voices.values()]) entry.attempts = entry.retryAt = 0;
    moveTo(start);
    tick();
    const asked = win.performance.now();
    await Promise.race([resumed, pause(AUDIO_START_WAIT_MS)]);
    if (mine !== run) return "replaced";
    if (context.state !== "running") { stop("blocked"); tick(); return "blocked"; }
    for (;;) {
      const elapsed = win.performance.now() - asked, clip = fullClipReadiness(base);
      if (clip === "waiting" && elapsed >= CLIP_START_WAIT_MS) {
        // Bounded readiness wait. Abort only unresolved Full clips in this window,
        // leaving pictures, already-ready sound and narration available.
        for (const voice of voices.values()) {
          if (voice.item.sound.kind !== "clip" || voice.item.sound.level !== "full" ||
              voice.item.start >= Math.min(base + AHEAD, limit()) || voice.item.end <= base + EPSILON) continue;
          const numbers = voice.state === "ready" ?
            pieceNumbers(voice, Math.max(base, voice.item.start), Math.min(base + AHEAD, limit(), voice.item.end)) : [];
          if (!numbers.length || !numbers.every(number => voice.pieces.get(number)?.buffer)) abandonClipSound(voice);
        }
        break;
      }
      if (clip === "ready" && (readyToStart(base) || elapsed >= START_WAIT_MS)) break;
      await pause(10);
      if (mine !== run) return "replaced";
      if (context.state !== "running") { stop("blocked"); tick(); return "blocked"; }
    }
    origin = context.currentTime + SOUND_LEAD * 2;
    latest = base;
    clockSeen = context.currentTime;
    clockMoved = win.performance.now();
    status = "playing";
    tick();
    return "playing";
  }
  const pause = ms => new Promise(resolve => { win.setTimeout(resolve, ms); });

  /** Take a new plan without stopping. Pictures and sounds that did not change carry on untouched. */
  function load(next) {
    if (destroyed) return;
    const old = plan, now = position(), wasPlaying = status === "playing";
    const place = old ? samePlace(old, next, now, heldRowId ?? rowAt(now)?.rowId ?? old.rows.at(-1)?.rowId ?? null) : { seconds: 0, rowId: null };
    const finished = heldRowId !== null && place.rowId === heldRowId;
    const oldSurfaces = [...surfaces.values()], oldVoices = [...voices.values()];
    if (wasPlaying) origin = contextTimeAt(now);
    plan = next;
    backdropGraphics = (next.graphics ?? []).filter(graphic => graphic.backgroundEffect?.enabled);
    segments = previewSegments(next);
    sounds = previewSounds(next, quietGainDb);
    base = latest = Math.min(place.seconds, duration());
    if (!finished) heldRowId = null;
    if (until) {
      const row = next.rows.find(item => item.rowId === until.rowId);
      if (row) until = { rowId: row.rowId, seconds: rowEnd(row) };
      else stop("paused");
    }
    if (!next.durationFrames && status !== "paused") stop("paused");

    surfaces.clear();
    for (const surface of oldSurfaces) {
      const was = surface.item;
      const same = segments.find(item => !surfaces.has(item) && item.key === was.key && (item.kind === "image" ? (item.start <= base) === (was.start <= now)
        : Math.abs(item.inPoint + item.offset + base - item.start - (was.inPoint + was.offset + now - was.start)) < 0.02) && item.end > base && covers(surface, item));
      surfaces.set(same ?? was, surface);
      if (same) surface.item = same;
    }
    voices.clear();
    for (const voice of oldVoices) {
      const same = sounds.find(item => !voices.has(item) && item.key === voice.item.key && item.end > base && covers(voice, item));
      voices.set(same ?? voice.item, voice);
      if (!same) continue;
      useVerifiedSoundClock(same, voice.file, fps(next));
      const aligned = same.gain === voice.item.gain && [...voice.nodes].every(([number, entry]) => {
        const starts = same.start + number * PIECE_SECONDS - voice.zero, end = Math.min(starts + entry.node.buffer.duration, same.end, limit());
        return Math.abs(contextTimeAt(starts) - entry.zeroAt) < 0.002 && Math.abs(contextTimeAt(end) - entry.endsAt) < 0.002 && sameLevels(pieceLevels(same, starts, end), entry.levels);
      });
      voice.item = same;
      if (!aligned) silence(voice);
    }
    replace();
    waitingSince = null;
    tick();
  }

  function release() {
    if (status !== "paused") stop("paused");
    for (const item of [...voices.keys()]) closeVoice(item);
    for (const segment of [...surfaces.keys()]) closeSurface(segment);
    schedule();
  }
  // The page may be kept for the Back button; it must not keep sounding or hold media there.
  win.addEventListener("pagehide", release);
  win.addEventListener("pageshow", tick);

  return {
    load,
    play,
    playRow: rowId => play({ from: { rowId }, rowOnly: true }),
    pause() { if (destroyed || status === "paused") return; stop("paused"); if (plan) replace(); tick(); },
    /** Keeps playing if it was playing. While one row plays, a seek inside it still stops at its end; a seek outside it plays on. */
    seek(to) {
      if (destroyed || !plan) return Promise.resolve("nothing_to_play");
      if (status === "playing" || status === "loading") {
        const rowId = typeof to === "number" ? rowAt(secondsOf(to))?.rowId : to.rowId;
        return play({ from: to, rowOnly: until !== null && until.rowId === rowId });
      }
      const seconds = secondsOf(to);
      if (seconds === null) return Promise.resolve("nothing_to_play");
      run += 1;
      moveTo(seconds);
      waitingSince = null;
      tick();
      return Promise.resolve(status);
    },
    state: () => state(),
    destroy() {
      if (destroyed) return;
      release();
      destroyed = true;
      schedule();
      win.clearTimeout(idleTimer);
      win.removeEventListener("pagehide", release);
      win.removeEventListener("pageshow", tick);
      stage.remove();
      context?.removeEventListener("statechange", audioStateChanged);
      master?.disconnect();
      if (closeContext && context && context.state !== "closed") void context.close();
    },
  };
}

function style(element, values) { Object.assign(element.style, values); }

function once(target, type, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(stopped()); return; }
    const done = () => { signal.removeEventListener("abort", abort); resolve(); };
    const abort = () => { target.removeEventListener(type, done); reject(stopped()); };
    target.addEventListener(type, done, { once: true });
    signal.addEventListener("abort", abort, { once: true });
  });
}

function silhouette(doc) {
  const svg = (tag, values) => {
    const element = doc.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(values)) element.setAttribute(name, value);
    return element;
  };
  const element = svg("svg", { viewBox: "0 0 160 90", role: "img", "aria-label": "On Camera", class: "script-preview-on-camera" });
  style(element, { position: "absolute", inset: "0", width: "100%", height: "100%", zIndex: "0", background: "#3b414a" });
  const person = svg("g", { fill: "#8b929c" });
  person.append(svg("circle", { cx: 80, cy: 37, r: 14 }), svg("path", { d: "M50 90c0-20 12-32 30-32s30 12 30 32z" }));
  element.append(person);
  return { element, frame: framing => person.setAttribute("transform", framing === "tight" ? "translate(-48 -14) scale(1.6)" : "") };
}
