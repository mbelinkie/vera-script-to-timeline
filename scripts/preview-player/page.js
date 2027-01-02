// The page used by the player's browser tests and timing run. It checks the player from outside: words are timed from the
// sound itself, pictures from the frames the browser reports on screen, and both are compared with the plan's own times.
import { createPreviewPlayer } from "/player.js";

const { plan, expected } = await (await fetch("/plan.json")).json();
const host = document.querySelector("#stage");
const log = { sound: [], states: [], frame: null };

const media = {
  picture: ({ picture }) => ({ url: `/media/${picture.mediaReferenceId}.${picture.kind === "clip" ? "mp4" : "jpg"}` }),
  sound: ({ sound, picture }) => ({ url: `/media/${sound.kind === "clip" ? picture.mediaReferenceId : sound.audioId ?? sound.source.artifactId}.wav` }),
};
const context = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
await context.audioWorklet.addModule("/tap.worklet.js");
const tap = new AudioWorkletNode(context, "preview-tap", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
const gain = context.createGain();
gain.gain.value = new URL(location).searchParams.has("sound") ? 1 : 0;
tap.connect(gain).connect(context.destination);

const player = createPreviewPlayer({ host, media, createContext: () => context, output: () => tap,
  onFrame: frame => { log.frame = frame; },
  onChange: state => { log.states.push({ at: performance.now(), ...state }); if (log.states.length > 500) log.states.shift(); } });
player.load(plan);

/** Context time reaching the speakers at a moment on the page's clock. */
function heardAt(at) {
  const stamp = context.getOutputTimestamp();
  return stamp.contextTime + (at - stamp.performanceTime) / 1000;
}
const visible = () => [...host.firstChild.children].find(element => element.style.zIndex === "1");
const nameOf = element => element.tagName === "VIDEO" || element.tagName === "IMG" ? element.currentSrc.split("/").at(-1) : element.tagName === "svg" ? "on_camera" : "card";

function measurement() {
  return { frames: 0, words: 0, wordErrorMs: 0, differences: [], worst: [], freezeMs: 0, freezeAt: null, freezes: [], cuts: [], wrongMs: 0, wrongAt: null, cards: 0, animationGapMs: 0, peak: 0 };
}
let result = measurement(), measuring = false;
/** Script time zero on the audio clock, learned from the words actually heard. */
let zero = null, anchors = [];
let lastPicture = null, lastFrameAt = null, lastAnimation = null, wrongSince = null, nextCut = null;

tap.port.onmessage = ({ data }) => {
  if (data.type === "peak") { result.peak = Math.max(result.peak, data.peak); loudest = Math.max(loudest, data.peak); return; }
  log.sound.push(data);
  if (log.sound.length > 5000) log.sound.shift();
  if (data.type !== "word" || !measuring) return;
  // The first word after a start is recognised by the player's own position; from then on the sound speaks for itself.
  const about = zero === null ? player.state().seconds + data.time - heardAt(performance.now()) : data.time - zero;
  const word = expected.words.reduce((best, time) => Math.abs(time - about) < Math.abs(best - about) ? time : best, Infinity);
  anchors.push(data.time - word);
  if (zero === null) zero = data.time - word;
  result.words += 1;
  result.wordErrorMs = Math.max(result.wordErrorMs, Math.abs(data.time - word - zero) * 1000);
};
const shotAt = seconds => expected.shots.find(shot => shot.start <= seconds && seconds < shot.end);
const scriptTime = at => heardAt(at) - zero;

function presented(at) {
  const seconds = scriptTime(at), shot = shotAt(seconds);
  if (shot?.kind === "clip" && lastFrameAt !== null) {
    const gap = Math.min(at - lastFrameAt, (seconds - shot.start) * 1000);
    if (gap > result.freezeMs) { result.freezeMs = gap; result.freezeAt = seconds; }
    if (gap > 100) result.freezes.push({ at: Math.round(seconds * 100) / 100, ms: Math.round(gap) });
  }
  lastFrameAt = at;
}
for (const video of host.querySelectorAll("video")) {
  const onFrame = (now, { mediaTime, expectedDisplayTime }) => {
    video.requestVideoFrameCallback(onFrame);
    if (!measuring || zero === null || visible() !== video) return;
    const seconds = scriptTime(expectedDisplayTime), shot = shotAt(seconds);
    presented(now);
    if (shot?.file !== nameOf(video)) return;
    // Positive: picture ahead of sound. A frame still on time is up to one frame length behind.
    const ms = (mediaTime - (shot.source + seconds - shot.start)) * 1000;
    result.frames += 1;
    result.differences.push(Math.round(ms * 10) / 10);
    if (Math.abs(ms) > 45) result.worst.push({ at: Math.round(seconds * 100) / 100, ms: Math.round(ms), intoShot: Math.round((seconds - shot.start) * 1000) });
  };
  video.requestVideoFrameCallback(onFrame);
}
function watch(now) {
  requestAnimationFrame(watch);
  if (!measuring || zero === null || player.state().status !== "playing") { lastAnimation = null; return; }
  if (lastAnimation !== null) result.animationGapMs = Math.max(result.animationGapMs, now - lastAnimation);
  lastAnimation = now;
  const seconds = scriptTime(performance.now()), shot = shotAt(seconds), name = nameOf(visible());
  if (!shot) return;
  if (name !== lastPicture) { presented(performance.now()); lastPicture = name; }
  if (name === shot.file) wrongSince = null;
  else {
    wrongSince ??= performance.now();
    const ms = performance.now() - wrongSince;
    if (ms > result.wrongMs) { result.wrongMs = ms; result.wrongAt = seconds; }
    if (name === "card") { result.cards += 1; result.cardAt ??= Math.round(seconds * 1000) / 1000; }
  }
  if (nextCut !== null && shot !== nextCut && name === shot.file) { result.cuts.push(Math.round((seconds - shot.start) * 1000)); nextCut = shot; }
  nextCut ??= shot;
}
requestAnimationFrame(watch);

/** Times one press of Play until the right picture is moving and its sound has reached the speakers. */
async function timedStart(rowId, file) {
  const pressed = performance.now(), from = context.currentTime;
  const played = player.play({ from: { rowId } });
  let picture = null, frames = 0;
  while (performance.now() - pressed < 15000) {
    const now = performance.now(), element = visible(), moving = element.tagName === "VIDEO";
    const seen = moving ? element.getVideoPlaybackQuality().totalVideoFrames : 0;
    if (picture === null && nameOf(element) === file && element.readyState >= 2) { picture = now; frames = seen; }
    // Sound already playing is cut by the press, so the next start belongs to it.
    const on = log.sound.find(item => item.type === "on" && item.time > from);
    if (picture !== null && seen > frames && on && heardAt(now) >= on.time) {
      const stamp = context.getOutputTimestamp(), heard = stamp.performanceTime + (on.time - stamp.contextTime) * 1000;
      return { result: await played, pictureMs: Math.round(picture - pressed), soundMs: Math.round(heard - pressed), bothMs: Math.round(Math.max(picture, heard) - pressed) };
    }
    await new Promise(requestAnimationFrame);
  }
  throw new Error(`Did not start: ${JSON.stringify(player.state())}`);
}

/** The frame and clip numbers painted into the generated pictures, read from the pixels on screen. */
const canvas = Object.assign(document.createElement("canvas"), { width: 960, height: 540 }), pixels = canvas.getContext("2d", { willReadFrequently: true });
function barcode() {
  pixels.drawImage(visible(), 0, 0, 960, 540);
  const read = (y, bits) => Array.from({ length: bits }, (_, bit) => pixels.getImageData(bit * 40 + 20, y + 20, 1, 1).data[1] > 127 ? 2 ** bit : 0).reduce((sum, value) => sum + value);
  return { frame: read(0, 9), clip: read(500, 8) };
}

let loudest = 0;
window.preview = {
  barcode, peak: () => loudest,
  player, plan, expected, log, context, media, createPreviewPlayer,
  visibleName: () => nameOf(visible()),
  heardAt,
  begin() { result = measurement(); zero = null; anchors = []; lastPicture = lastFrameAt = lastAnimation = wrongSince = nextCut = null; measuring = true; },
  finish() { measuring = false; return { ...result, scriptSeconds: player.state().seconds }; },
  peek: () => ({ state: player.state(), frames: result.frames, words: result.words }),
  timedStart,
};
document.querySelector("#play").addEventListener("click", () => { window.preview.pressed = (window.preview.onPress ?? (() => player.play()))(); });
if (new URL(location).searchParams.has("autoplay")) void player.play().then(result => { console.log(`autoplay: ${result} ${player.state().status}`); });
document.body.dataset.ready = "true";
