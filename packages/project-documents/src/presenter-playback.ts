import { applyPresenterChoicesV2, type PresenterChoicesCommandV2 } from "@vera/contracts/presenter-choices";
import { applyVisualSequenceEditV2 } from "@vera/contracts/authoring-v2";
import { presenterEditWithSource, type PresenterTakes } from "@vera/contracts/presenter-edit";
import { presenterWords } from "@vera/contracts/presenter-sentences";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";

/** Cut the server's continuous plays at picture and sentence boundaries for the row player. */
export function presenterPlayback(saved: ScriptDocumentV2, takes: PresenterTakes, rowId: string, command?: PresenterChoicesCommandV2,
  auditionWide = false) {
  let document = command ? structuredClone(saved) : saved;
  if (command && applyPresenterChoicesV2(document, command, new Set())) return null;
  const row = document.activeDraft.blocks.find(block => block.id === rowId);
  if (row?.type !== "narration") return null;
  if (auditionWide && command && row.primaryVisualSequence) {
    const readings = command.changes.filter(change => change.kind === "use_reading");
    const first = readings[0], last = readings.at(-1);
    // An alternate is heard with its full picture. Only the audition copy gets this framing.
    if (first && last) {
      document = applyVisualSequenceEditV2(document, row.primaryVisualSequence.version, {
        kind: "set_on_camera_framing_range", blockId: rowId, framing: "wide",
        startTokenId: first.words.startTokenId, endTokenId: last.words.endTokenId,
      }).document;
    }
  }
  const { edit, sourceFor } = presenterEditWithSource(document, takes, (_recording, _analysis, reading) => reading, { rowIds: [rowId] });
  const projected = edit.rows[0];
  if (!projected) return null;

  const places = new Map(row.tokens.map(({ id }, index) => [id, index]));
  const words = presenterWords(row);
  const text = (first: string, last: string) => words.slice(words.findIndex(word => word.wordId === first),
    words.findIndex(word => word.wordId === last) + 1).map(word => word.text + (word.joinsNext ? "" : " ")).join("").trimEnd();
  const spans = edit.plays.flatMap((play, group): PresenterPlaybackSpan[] => {
    if (play.kind === "temp_narration") return [slate(play.sentence, play.startTokenId, play.endTokenId)];
    const start = play.start.frame, end = play.end.frame;
    if (start === null || end === null || start >= end || play.start.cannotCut || play.end.cannotCut) {
      return play.pieces.flatMap(piece => piece.rowId === rowId
        ? [slate(piece.sentence, piece.startTokenId, piece.endTokenId, "Reading timing unavailable")] : []);
    }
    // The whole stretch keeps its exact outer cut. The next piece's first word
    // locates a sentence or framing change inside it without cutting the sound.
    const edges = play.pieces.map((piece, index) => {
      const timing = sourceFor(piece);
      const edge = timing.edge("start").frame;
      return index === 0 ? start : edge ?? Math.round(start + (end - start) * index / play.pieces.length);
    });
    for (let i = 1; i < edges.length; i++) edges[i] = Math.max(edges[i - 1]!, Math.min(end, edges[i]!));
    return play.pieces.flatMap((piece, index) => {
      if (piece.rowId !== rowId) return [];
      const sentence = projected.sentences[piece.sentence - 1]!;
      const from = edges[index]!, to = edges[index + 1] ?? end;
      const left = places.get(piece.startTokenId)!, right = places.get(piece.endTokenId)!;
      const timing = sourceFor(piece);
      const pictures = sentence.pictures.filter(picture =>
        places.get(picture.startTokenId)! <= right && places.get(picture.endTokenId)! >= left);
      const cuts = pictures.map((picture, pictureIndex) => {
        if (pictureIndex === 0) return from;
        const offset = timing.wordIds.indexOf(picture.startTokenId);
        const edge = offset < 0 ? null : timing.startAt(piece.from + offset);
        const boundary = edge && !edge.cannotCut ? edge.frame : null;
        return boundary === null ? null : Math.max(from, Math.min(to, boundary));
      });
      const changes = pictures.flatMap((picture, pictureIndex) => {
        const frame = cuts[pictureIndex];
        return frame == null ? [] : [{ frame, framing: picture.framing }];
      });
      if (!changes.length) changes.push({ frame: from, framing: null });
      return changes.flatMap(({ frame, framing }, pictureIndex): PresenterPlaybackSpan[] => {
        const endFrame = changes[pictureIndex + 1]?.frame ?? to;
        return endFrame <= frame ? [] : [{
          kind: "take", group, sentence: piece.sentence, takeId: piece.takeId,
          takeNumber: piece.takeNumber, recordingId: play.recordingId, startFrame: frame, endFrame, framing,
        }];
      });
    });
  });
  function slate(sentence: number, startTokenId: string, endTokenId: string, message = "Sentence missing"): PresenterPlaybackSpan {
    return { kind: "slate", sentence, startTokenId, endTokenId, message, text: text(startTokenId, endTokenId),
      framing: projected?.sentences[sentence - 1]?.pictures[0]?.framing ?? null };
  }
  return {
    spans,
    jumpCuts: projected.cuts.filter(cut => cut.jumpCut === "warns" && !cut.betweenRows)
      .map(cut => ({ after: cut.after.sentence, into: cut.into.sentence, insideSentence: cut.insideSentence })),
    uncertain: edit.timing.filter(issue => issue.rowId === rowId && !issue.settled).map(issue => issue.sentence),
  };
}

type PresenterPlaybackSpan =
  | { kind: "take"; group: number; sentence: number; takeId: string; takeNumber: number | null; recordingId: string;
      startFrame: number; endFrame: number; framing: "wide" | "tight" | null }
  | { kind: "slate"; sentence: number; startTokenId: string; endTokenId: string; text: string; message: string; framing: "wide" | "tight" | null };
