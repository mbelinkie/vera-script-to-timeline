// A sample-resolution timeline preserves exact source cuts even when a row uses mixed frame rates.
const RATE = 48000;
const ticks = seconds => Math.round(seconds * RATE);
const ratio = time => Number(time.numerator) / Number(time.denominator);
const sourceRate = recording => {
  const [n, d] = recording.frameRate.split("/").map(Number);
  return n / d;
};
const OFFLINE = "Recording not on this computer";

export function presenterFramingScale(framing, size, timeline) {
  if (framing !== "tight" || !size || !timeline) return 1;
  return Math.max(1, size.width / timeline.width, size.height / timeline.height);
}

export function presenterRowPieces({ playback, recordings, row, cached }) {
  const sources = new Map(recordings.map(recording => [recording.recordingId, recording]));
  const clock = cached?.plan;
  const pace = clock?.pace ?? { wordsPerMinute: 150, source: "default" };
  const oldRow = clock?.rows.find(line => line.rowId === row.rowId);
  const voice = clock?.sounds.find(sound => sound.rowId === row.rowId && sound.kind === "narration" && sound.status === "available");
  const oldRate = clock ? ratio(clock.frameRate) : 0;
  return playback.spans.map(span => {
    if (span.kind === "take") {
      const recording = sources.get(span.recordingId), rate = sourceRate(recording);
      return { ...span, recording, rate, length: ticks((span.endFrame - span.startFrame) / rate), trim: 0 };
    }
    const partial = span.message === "Sentence missing" && cached?.cachedSentences?.[span.rowId ?? row.rowId]?.find(item =>
      item.startTokenId === span.startTokenId && item.endTokenId === span.endTokenId);
    if (partial) return { ...span, length: partial.endSample - partial.startSample, trim: 0,
      voice: { voice: "computer", audioId: partial.audioId }, audioStart: partial.startSample / RATE };
    const first = (span.rowId ?? row.rowId) === row.rowId ? oldRow?.words.find(word => word.tokenId === span.startTokenId) : null;
    const last = oldRow?.words.find(word => word.tokenId === span.endTokenId);
    const start = first ? Math.max(0, first.startFrame - (voice?.startFrame ?? 0)) : 0;
    const end = last ? Math.min(last.endFrame, voice?.endFrame ?? Infinity) - (voice?.startFrame ?? 0) : start;
    const narrated = span.message === "Sentence missing" && voice && end > start;
    const seconds = narrated ? (end - start) / oldRate :
      Math.max(0.6, span.text.split(/\s+/u).length * 60 / pace.wordsPerMinute);
    return { ...span, length: ticks(seconds), trim: 0,
      ...(narrated && { voice, audioStart: (voice.sourceStartFrame ?? 0) / oldRate + start / oldRate }) };
  });
}

export async function planPresenterRow({ playback, recordings, read, path, row, range, cached, cachedOnly, timeline, documentId, signal }) {
  const pieces = presenterRowPieces({ playback, recordings, row, cached });
  const assets = new Map();
  const pace = cached?.plan.pace ?? { wordsPerMinute: 150, source: "default" };
  const selected = range ? pieces.filter(piece => piece.sentence >= range.from && piece.sentence <= range.to) : pieces;
  const context = (candidates, before, seconds = 3) => {
    let room = ticks(seconds);
    const nearby = [];
    for (const piece of candidates) {
      if (room <= 0) break;
      const length = Math.min(piece.length, room);
      nearby.push({ ...piece, length, trim: before ? piece.length - length : 0 });
      room -= length;
    }
    return before ? nearby.reverse() : nearby;
  };
  const sequence = playback.joinIndex !== undefined ? [
    ...context(pieces.slice(0, playback.joinIndex).reverse(), true, 4),
    ...context(pieces.slice(playback.joinIndex), false, 4),
  ] : range ? [
    ...context(pieces.filter(piece => piece.sentence < range.from).reverse(), true),
    ...selected, ...context(pieces.filter(piece => piece.sentence > range.to), false),
  ] : selected;

  const mediaRoot = id => path + "/" + id + "/preview";
  await Promise.all([...new Set(sequence.flatMap(piece => piece.recordingId ?? []))].map(async id => {
    const url = mediaRoot(id);
    try { assets.set(id, { ...await read(url, signal), url }); } catch { /* The cut still has its original time. */ }
  }));

  const pictures = [], sounds = [], shots = [], files = new Map(), moments = [];
  let at = 0;
  for (const piece of sequence) {
    const { recording, framing, length, trim } = piece;
    const id = "presenter-" + pictures.length;
    const entry = { id, rowId: row.rowId, startFrame: at, endFrame: at + length, timing: piece.kind === "take" ? "measured" : "estimated" };
    const asset = assets.get(piece.recordingId);
    const available = asset && ratio(asset.frameRate) === piece.rate &&
      (recording.hasPicture ? piece.endFrame <= asset.frameCount : piece.startFrame < asset.frameCount);
    const video = available && recording.hasPicture;
    const zoom = presenterFramingScale(framing, recording?.pictureSize, timeline);
    const start = recording ? piece.startFrame / piece.rate + trim / RATE : 0;
    let audio, picture, waveform, soundStart = at, soundEnd = at + length;
    const card = recording ? !available ? OFFLINE : video ? null : "Audio only" : piece.message + " · " + piece.text;
    if (available) {
      if (video) picture = { url: asset.url + "/video", startSeconds: start + ratio(asset.atFrameZero.video) };
      const audioStart = start + ratio(asset.atFrameZero.audio);
      const audioDuration = ratio(asset.audioDuration);
      const useCamera = asset.atFrameZero.cameraAudio && (audioStart < -1e-6 || audioStart + length / RATE > audioDuration + 1e-6);
      const audioTime = useCamera ? start + ratio(asset.atFrameZero.cameraAudio) : audioStart;
      const duration = useCamera ? ratio(asset.cameraAudioDuration) : audioDuration;
      soundStart = at + Math.max(0, ticks(-audioTime));
      soundEnd = at + Math.min(length, ticks(duration - audioTime));
      if (soundEnd > soundStart) {
        audio = { url: asset.url + (useCamera ? "/camera-audio" : "/audio"), startSeconds: Math.max(0, audioTime) };
      }
      if (!video) waveform = { url: asset.url + "/waveform", start, length: length / RATE };
    } else if (piece.voice) {
      audio = { url: path.replace(/\/presenter-recordings$/u, cachedOnly ? "/preview-plan/cached/audio" : "/preview-narration") +
        "/" + piece.voice.voice + "/" + piece.voice.audioId, startSeconds: piece.audioStart + trim / RATE };
    }
    files.set(id, { audio, picture });
    pictures.push({ ...entry, layer: "main", payloadId: null, source: null, mediaReferenceId: recording?.recordingId ?? id,
      kind: video ? "clip" : "none", name: recording?.name ?? piece.message, status: video ? "available" : "missing", card,
      ...(video && { clip: { sourceInFrame: ticks(start), sourceOutFrame: null, frameRate: { numerator: RATE, denominator: 1 } } }) });
    const previous = moments.at(-1);
    const continuous = available && previous?.available && previous.group === piece.group;
    shots.push({ ...entry, pictureId: id, pictureOffsetFrames: 0, continuesPrevious: Boolean(continuous && video && previous.framing === framing) });
    if (audio) {
      const prior = sounds.at(-1), file = files.get(prior?.pictureId)?.audio;
      if (continuous && file && file.url === audio.url && prior.endFrame === soundStart &&
        Math.abs(file.startSeconds + (soundStart - prior.startFrame) / RATE - audio.startSeconds) < 1 / RATE) {
        prior.endFrame = soundEnd;
      } else {
        sounds.push({ ...entry, startFrame: soundStart, endFrame: soundEnd, kind: "clip", level: "full", pictureId: id, status: "available",
          name: recording?.name ?? "Temp narration", card: null });
      }
    }
    moments.push({ ...piece, ...entry, rowId: piece.rowId ?? row.rowId, available, waveform, zoom, card });
    at += length;
  }
  for (const group of Map.groupBy(moments, moment => moment.rowId + "/" + moment.sentence).values()) {
    const first = group[0].startFrame, length = group.at(-1).endFrame - first;
    for (const moment of group) { moment.sentenceStart = first; moment.sentenceLength = length; }
  }
  const narration = sequence.find(piece => piece.voice)?.voice;
  const plan = { schemaVersion: "preview-plan/v2", documentId,
    frameRate: { numerator: RATE, denominator: 1 }, durationFrames: at, pace,
    rows: [{ rowId: row.rowId, startFrame: 0, endFrame: at, kind: "narration", section: null,
      timing: sequence.some(piece => piece.kind === "slate" && !piece.voice) ? "estimated" : "measured",
      wordTiming: null, narration: narration ? "current" : "missing", voice: narration?.voice ?? "silent", words: [], notices: [] }],
    pictures, shots, sounds, graphics: [], unplaced: [] };
  return { plan, files, moments };
}
