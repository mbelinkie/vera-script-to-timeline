import { applyPresenterChoicesV2, type PresenterChoicesCommandV2 } from "@vera/contracts/presenter-choices";
import { presenterEditWithSource, type PresenterPlay, type PresenterTakes } from "@vera/contracts/presenter-edit";
import { presenterWords } from "@vera/contracts/presenter-sentences";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";

/** Cut the server's continuous plays at picture and sentence boundaries for the row player. */
export function presenterPlayback(saved: ScriptDocumentV2, takes: PresenterTakes, rowId: string, command?: PresenterChoicesCommandV2) {
  const document = command ? structuredClone(saved) : saved;
  if (command && applyPresenterChoicesV2(document, command, new Set())) return null;
  const row = document.activeDraft.blocks.find(block => block.id === rowId);
  if (row?.type !== "narration") return null;
  return playbackForRow(row, presenterEditWithSource(document, takes, (_recording, _analysis, reading) => reading, { rowIds: [rowId] }));
}

export function presenterPlaybackEdit(document: ScriptDocumentV2, takes: PresenterTakes, recordingsNeedAttention: boolean) {
  const projection = presenterEditWithSource(document, takes, (_recording, _analysis, reading) => reading, { recordingsNeedAttention });
  const plays = new Map<string, PresenterPlay[]>();
  for (const play of projection.edit.plays) {
    const rows = play.kind === "take" ? new Set(play.pieces.map(piece => piece.rowId)) : [play.rowId];
    for (const id of rows) {
      if (!plays.has(id)) plays.set(id, []);
      plays.get(id)!.push(play);
    }
  }
  const playbackByRow: Record<string, PresenterPlaybackSpan[]> = {};
  const rows = new Map(document.activeDraft.blocks.map(row => [row.id, row]));
  for (const projected of projection.edit.rows) {
    const row = rows.get(projected.rowId);
    if (row?.type === "narration") {
      playbackByRow[row.id] = spansForRow(row, projected, plays.get(row.id) ?? [], projection.sourceFor);
    }
  }
  return { edit: projection.edit, playbackByRow };
}

type Projection = ReturnType<typeof presenterEditWithSource>;

function playbackForRow(row: NarrationBlockV2, { edit, sourceFor }: Projection) {
  const projected = edit.rows.find(item => item.rowId === row.id);
  if (!projected) return null;
  return {
    spans: spansForRow(row, projected, edit.plays, sourceFor),
    jumpCuts: projected.cuts.filter(cut => cut.jumpCut === "warns" && !cut.betweenRows)
      .map(cut => ({ after: cut.after.sentence, into: cut.into.sentence, insideSentence: cut.insideSentence })),
    uncertain: edit.timing.filter(issue => issue.rowId === row.id && !issue.settled).map(issue => issue.sentence),
  };
}

function spansForRow(row: NarrationBlockV2, projected: Projection["edit"]["rows"][number],
  plays: readonly PresenterPlay[], sourceFor: Projection["sourceFor"]): PresenterPlaybackSpan[] {
  const rowId = row.id;
  const places = new Map(row.tokens.map(({ id }, index) => [id, index]));
  const words = presenterWords(row);
  const text = (first: string, last: string) => words.slice(words.findIndex(word => word.wordId === first),
    words.findIndex(word => word.wordId === last) + 1).map(word => word.text + (word.joinsNext ? "" : " ")).join("").trimEnd();
  return plays.flatMap((play, group): PresenterPlaybackSpan[] => {
    if (play.kind === "temp_narration") return play.rowId === rowId ? [slate(play.sentence, play.startTokenId, play.endTokenId)] : [];
    if (!play.pieces.some(piece => piece.rowId === rowId)) return [];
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
      framing: projected.sentences[sentence - 1]?.pictures[0]?.framing ?? null };
  }
}

type PresenterPlaybackSpan =
  | { kind: "take"; group: number; sentence: number; takeId: string; takeNumber: number | null; recordingId: string;
      startFrame: number; endFrame: number; framing: "wide" | "tight" | null }
  | { kind: "slate"; sentence: number; startTokenId: string; endTokenId: string; text: string; message: string; framing: "wide" | "tight" | null };
