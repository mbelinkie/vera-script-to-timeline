// Test-only S17 2a and 2d scenes: the design's own words, sounds and pins, saved in a separate project
// through the ordinary contract. The fidelity host has no prepared narration, so `timing` holds the frame
// numbers the host would verify; they are the design's own (its `wordTimes`, at 24 fps).
import { randomUUID } from "node:crypto";
import { narration, provision } from "./z68-extras-fixture.mjs";

const entity = n => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const LINES = ["In Malmö, twenty-five acts made the final.",
  "Then the twelfth act walked out. Nemo sang The Code, and the juries were sold.",
  "The scoreboard flipped twice before midnight.", "By the last televote, the margin was nine points."];
export const MUSIC_CUE_ID = entity(170901);

const pin = (row, index, affinity) => {
  const token = row.tokens.at(index);
  return { kind: "word", anchor: { blockId: row.id, tokenId: token.id, affinity, anchorVersion: row.version, quotedWord: token.value } };
};

// 2d: “In” to after “out.”, 12 s 14 f, over a 10 s 12 f file. 2a: “The scoreboard…” to the end of the video,
// 12 s, over a 3-minute file. Both play up to the end of the file.
const SCENES = {
  "measured-shortfall": { title: "Scoreboard sting", file: "scoreboard-sting.wav", sourceFrames: 252, script: [0, 302], programEnd: 698, gap: 50,
    first: 0, last: 1, start: rows => pin(rows[0], 0, "before"), end: rows => pin(rows[1], 5, "after") },
  "range-to-end": { title: "Scoreboard tension", file: "scoreboard-tension.wav", sourceFrames: 4320, script: [396, 684], programEnd: 684, gap: 0,
    first: 2, last: 3, start: rows => pin(rows[2], 0, "before"), end: rows => ({ kind: "row_edge", blockId: rows[3].id, edge: "end" }) },
};

export function musicScene(name) {
  const scene = SCENES[name], rows = LINES.map((line, i) => narration(1701 + i, line));
  const timelineIn = scene.start(rows), timelineOut = scene.end(rows), { sourceFrames, script: [startFrame, endFrame], gap } = scene;
  const hash = `sha256:${"7".repeat(64)}`;
  const cue = { id: MUSIC_CUE_ID, startRowId: rows[scene.first].id, endRowId: rows[scene.last].id, role: "music",
    source: { mediaReferenceId: entity(170902), artifactId: entity(170903), artifactVersion: 1, contentHash: hash,
      researchSelection: { researchProjectId: entity(170904), sourceId: entity(170905), sourceVersion: 1, itemId: entity(170906), itemVersion: 1,
        title: scene.title, startMs: 0, endMs: sourceFrames * 1000 / 24, playbackHash: hash } },
    settings: { gainDb: -12, fadeInMs: 0, fadeOutMs: 0 }, timing: { timelineIn, timelineOut, sourceOutFrame: sourceFrames } };
  const played = endFrame - startFrame - gap;
  return {
    document: { schemaVersion: "script-document/v2", id: randomUUID(), projectId: randomUUID(), title: "S17 audio cue fixture",
      activeDraft: { blocks: rows, supportingItems: [] }, ideaOutline: [], extras: [], liveHeadSequence: 0, liveStateVector: "",
      liveContentHash: `sha256:${"0".repeat(64)}`, stash: [], stashOutline: [], stashGroups: [], rowAudioSpans: [cue] },
    timing: { modeTimelineIn: timelineIn, modeTimelineOut: timelineOut.kind === "word" ? timelineOut : pin(rows.at(-1), -1, "after"),
      onWordEdge: { before: true, after: true }, frameRate: { numerator: 24, denominator: 1 },
      sourceRange: { startFrame: sourceFrames - played, endFrame: sourceFrames }, recordRange: { startFrame: startFrame + gap, endFrame },
      scriptRange: { startFrame, endFrame }, programEndFrame: scene.programEnd,
      shortfall: gap ? { uncoveredStartFrames: gap, cutOffFrames: 0, cutOffAtStart: false } : null,
      displayFilename: scene.file, sourceFrames, sourceDurationMs: sourceFrames * 1000 / 24, fadeInFrames: 0, fadeOutFrames: 0, gainDb: -12,
      maxFadeMs: Math.min(8000, Math.floor(played * 1000 / 48)), fadesTooLong: false, overlaps: false, warnings: [] },
  };
}

// Distinct stable provisioner identities keep the measurement cache isolated.
export const provisionMeasuredShortfall = (page, options) => provision(page, options, musicScene("measured-shortfall").document);
export const provisionRangeToEnd = (page, options) => provision(page, options, musicScene("range-to-end").document);
