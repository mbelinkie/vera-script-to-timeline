// What S17 r11's Trim and timing panel says about one saved sound. Pure: every
// frame comes from the saved pins or the host's verified geometry.

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const pad = value => String(value).padStart(2, "0");

export const clockRate = rate => Math.round(rate.numerator / rate.denominator);
export function timecode(frames, fps) {
  const f = Math.abs(Math.round(frames)), seconds = Math.floor(f / fps);
  return (frames < 0 ? "−" : "") + Math.floor(seconds / 60) + ":" + pad(seconds % 60) + ":" + pad(f % fps);
}
export function duration(frames, fps) {
  const f = Math.abs(Math.round(frames)), seconds = Math.floor(f / fps), rest = f % fps;
  if (!seconds) return rest + " f";
  const text = seconds >= 60 ? Math.floor(seconds / 60) + " min " + (seconds % 60) + " s" : seconds + " s";
  return rest ? text + " " + rest + " f" : text;
}
const gap = (frames, fps) => frames < fps ? frames + " f" : frames + " f (" + (frames / fps).toFixed(1) + "s)";

/** "12", "12 f", "1.5 s", "1 s 6 f", "1:06" or "off", in frames. Null when it is none of them. */
export function parseDuration(input, fps) {
  const text = String(input).trim().toLowerCase().replace(/\s+/gu, " ");
  if (text === "off") return 0;
  let match = /^(\d+)\s*f?$/u.exec(text);
  if (match) return Number(match[1]);
  match = /^(\d+(?:\.\d+)?)\s*s(?:\s*(\d+)\s*f?)?$/u.exec(text);
  if (match) return Math.round(Number(match[1]) * fps) + Number(match[2] ?? 0);
  match = /^(\d+):(\d{1,2})$/u.exec(text);
  return match ? Number(match[1]) * fps + Number(match[2]) : null;
}
// Fades are saved in whole milliseconds and built rounded up to a frame. Rounding
// down here gives that same frame back, and never passes half the cue.
export const fadeMs = (frames, rate) => Math.floor(frames * 1000 * rate.denominator / rate.numerator);
export const fadeFrames = (ms, rate) => Math.floor(ms * rate.numerator / (1000 * rate.denominator));

const spoken = row => row?.type === "narration" && !row.plainDirection
  ? (row.tokens ?? []).filter(token => token.spoken !== false) : [];
/** Every current spoken word in script order, as the writer sees it: “sold.” with its full stop. */
export function scriptWords(document) {
  return (document?.activeDraft?.blocks ?? []).flatMap(row => row.state === "active" ? spoken(row).map(token => {
    const { startOffset, endOffset } = token;
    const text = !Number.isSafeInteger(startOffset) || typeof row.text !== "string" ? token.value
      : /\S*$/u.exec(row.text.slice(0, startOffset))[0] + row.text.slice(startOffset, endOffset) + /^\S*/u.exec(row.text.slice(endOffset))[0];
    return { rowId: row.id, token, text };
  }) : []);
}
/** A word in quotes. One said more than once takes a neighbour, so it can be told apart. */
export function quoteWord(words, index) {
  const same = text => text.toLowerCase().replace(/[^\p{L}\p{N}’']/gu, "");
  const word = words[index];
  if (!word) return null;
  if (words.filter(other => same(other.text) === same(word.text)).length < 2) return "“" + word.text.replace(/,$/u, "") + "”";
  const next = words[index + 1], before = words[index - 1];
  if (next?.rowId === word.rowId) return "“" + word.text + " " + next.text.replace(/[,.]$/u, "") + "…”";
  return "“…" + (before ? before.text + " " : "") + word.text + "”";
}

export function trimModel(document, cue, geometry) {
  const rate = geometry.frameRate, fps = clockRate(rate);
  const tc = frames => timecode(frames, fps), dur = frames => duration(frames, fps);
  const timing = cue.timing ?? {};
  const fixed = timing.sourceInFrame !== undefined && timing.sourceOutFrame !== undefined;
  // The writer pins three points. An older sound that saved fewer plays its rows from its first frame.
  const anchor = fixed ? timing.timelineIn ? "start" : "end" : timing.sourceOutFrame !== undefined ? "out" : "in";
  const pinned = { tIn: !fixed || anchor === "start", tOut: !fixed || anchor === "end",
    sIn: fixed || anchor === "in", sOut: fixed || anchor === "out" };
  const words = scriptWords(document);
  const at = point => words.findIndex(({ rowId, token }) => rowId === point?.anchor?.blockId && token.id === point.anchor.tokenId);
  const source = { in: geometry.sourceRange.startFrame, out: geometry.sourceRange.endFrame };
  const shortfall = geometry.shortfall ?? { uncoveredStartFrames: 0, cutOffFrames: 0, cutOffAtStart: false };
  // A fixed length keeps the frames the writer pinned, even where the video cuts them off.
  if (fixed) { source.in = timing.sourceInFrame; source.out = timing.sourceOutFrame; }
  const script = geometry.scriptRange, end = geometry.programEndFrame, length = script.endFrame - script.startFrame;
  const gapStart = shortfall.uncoveredStartFrames, gapEnd = fixed ? 0 : Math.max(0, script.endFrame - geometry.recordRange.endFrame);
  const cutStart = shortfall.cutOffAtStart ? shortfall.cutOffFrames : 0, cutEnd = shortfall.cutOffAtStart ? 0 : shortfall.cutOffFrames;
  const inWord = at(geometry.modeTimelineIn), outWord = at(geometry.modeTimelineOut);
  const inLabel = inWord >= 0 ? quoteWord(words, inWord) : null;
  const endOfVideo = script.endFrame === end;
  const outLabel = endOfVideo ? "End of video" : outWord >= 0 ? quoteWord(words, outWord) : null;
  const plainOut = outLabel ?? tc(script.endFrame), afterOut = endOfVideo || !outLabel ? plainOut : "after " + outLabel;
  const point = (side, frame, label) => {
    const key = side === "In" ? "tIn" : "tOut", pin = pinned[key];
    const value = frame < 0 ? "Before the video" : frame > end ? "After the video" : label ?? "Between words";
    return { key, label: side, pinned: pin, value,
      sub: (pin ? "" : "VERA · " + (label === null || frame < 0 || frame >= end ? ""
        : geometry.onWordEdge?.[side === "In" ? "before" : "after"] ? (side === "In" ? "start · " : "end · ") : "during · ")) + tc(frame) + (pin && side === "In" && frame === 0 ? " · Beginning of video" : ""),
      aria: "Script " + side + ", " + (pin ? "pinned" : "calculated by VERA") + ": " + value + ", " + tc(frame) };
  };
  const edge = (side, frame) => {
    const key = "s" + side, pin = pinned[key];
    return { key, label: side + " · " + side[0], pinned: pin, frame, value: tc(frame),
      sub: !pin ? "VERA · " + (side === "In" && gapStart ? "held at file start" : side === "Out" && gapEnd ? "held at file end" : "calculated")
        : side === "In" && frame === 0 ? "Start of file" : side === "Out" && frame === geometry.sourceFrames ? "End of file" : "Pinned",
      aria: "Source " + side + ", " + (pin ? "pinned" : "calculated by VERA") + ", " + tc(frame) };
  };
  const atEnd = source.out === geometry.sourceFrames;
  return {
    fps, rate, fixed, anchor, pinned, words, inWord, outWord, source, tc, dur, length,
    play: { in: geometry.sourceRange.startFrame, out: geometry.sourceRange.endFrame },
    sourceFrames: geometry.sourceFrames, gapStart, gapEnd,
    heading: (cue.source?.researchClipAudio ? "Footage clip · sound only · "
      // A Research sound is kept under an internal id; only a real file name helps the writer.
      : "Audio file · " + (geometry.displayFilename && !/^[0-9a-f-]{36}\./iu.test(geometry.displayFilename) ? geometry.displayFilename + " · " : "")) + tc(geometry.sourceFrames),
    sentence: fixed
      ? "Plays " + tc(source.in) + "–" + tc(source.out) + " (" + dur(source.out - source.in) + ") " +
        (anchor === "start" ? "starting on " + (inLabel ?? tc(script.startFrame)) : "ending after " + plainOut) + "."
      : "Plays from " + (inLabel ?? tc(script.startFrame)) + " to " + afterOut + ", " + dur(length) + " of audio" +
        (anchor === "in" ? " from " + tc(source.in) : atEnd ? " ending at End of file" : " ending at " + tc(source.out)) + ".",
    script: [point("In", script.startFrame, inLabel), point("Out", script.endFrame, outLabel)],
    sources: [edge("In", source.in), edge("Out", source.out)],
    scriptLength: fixed ? "" : dur(length), sourceLength: fixed ? dur(source.out - source.in) : "",
    warning: gapStart ? { head: "⚠ " + gap(gapStart, fps) + " at the start has no audio", text: "The file is " + dur(geometry.sourceFrames) + "; the cue is " + dur(length) + "." }
      : gapEnd ? { head: "⚠ " + gap(gapEnd, fps) + " at the end has no audio", text: "The source ends at " + tc(geometry.sourceFrames) + "." }
      : cutStart ? { head: "⚠ " + gap(cutStart, fps) + " is cut off before the video starts", text: "Playback starts at 0:00:00." }
      : cutEnd ? { head: "⚠ " + gap(cutEnd, fps) + " is cut off after the video ends", text: "The video ends first." }
      : null,
    edgeNote: gapStart ? { side: "left", text: "← " + gap(gapStart, fps) + " with no audio before the file starts" }
      : gapEnd ? { side: "right", text: gap(gapEnd, fps) + " with no audio after the file ends →" } : null,
    fades: { fadeInMs: geometry.fadeInFrames, fadeOutMs: geometry.fadeOutFrames },
    maxFade: fadeFrames(geometry.maxFadeMs, rate),
    fadesTooLong: geometry.fadesTooLong === true,
  };
}

/** The waveform's visible frames: the whole source, or a zoomed window inside it. */
export function visibleFrames(view, length) {
  if (!view || view.span >= length) return { start: 0, span: length };
  return { start: clamp(view.start, 0, length - view.span), span: view.span };
}
export function windowAt(start, span, length, fps) {
  const width = Math.max(Math.min(fps, length), Math.min(Math.round(span), length));
  return width >= length ? null : { start: clamp(Math.round(start), 0, length - width), span: width };
}
export function zoomed(view, length, fps, playhead, direction) {
  const { start, span } = visibleFrames(view, length);
  const levels = [length, ...[120, 60, 30, 10, 4, 2, 1].map(seconds => seconds * fps).filter(frames => frames < length)];
  const next = direction > 0 ? levels.find(level => level < span) ?? Math.min(fps, length)
    : levels.toReversed().find(level => level > span) ?? length;
  const centre = playhead >= start && playhead <= start + span ? playhead : start + span / 2;
  return windowAt(centre - next / 2, next, length, fps);
}
export function rulerTicks(visible, width, fps) {
  const steps = [1, 2, 4, 6, 12, fps, 2 * fps, 5 * fps, 10 * fps, 20 * fps, 30 * fps, 60 * fps, 120 * fps, 300 * fps, 600 * fps];
  const step = steps.find(frames => frames * width / visible.span >= 92) ?? steps.at(-1), ticks = [];
  for (let frame = Math.ceil(visible.start / step) * step; frame <= visible.start + visible.span; frame += step) {
    const left = (frame - visible.start) / visible.span * 100;
    if (left > 70) break;
    ticks.push({ left, text: timecode(frame, fps) });
  }
  return ticks;
}
