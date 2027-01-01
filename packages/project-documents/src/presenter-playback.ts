import { applyPresenterChoicesV2, type PresenterChoicesCommandV2 } from "@vera/contracts/presenter-choices";
import { presenterEditWithSource, type PresenterCut, type PresenterPlay, type PresenterTakes } from "@vera/contracts/presenter-edit";
import { presenterWords } from "@vera/contracts/presenter-sentences";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";

/** Cut the server's continuous plays at picture and sentence boundaries for the row player. */
export function presenterPlayback(saved: ScriptDocumentV2, takes: PresenterTakes, rowId: string, command?: PresenterChoicesCommandV2,
  cut?: PresenterCut) {
  const document = command ? structuredClone(saved) : saved;
  if (command && applyPresenterChoicesV2(document, command, new Set())) return null;
  const rowIds = cut?.betweenRows ? [cut.after.rowId, rowId] : [rowId];
  const { edit, sourceFor } = presenterEditWithSource(document, takes, (_recording, _analysis, reading) => reading, { rowIds });
  const rows = edit.rows.flatMap(projected => {
    const block = document.activeDraft.blocks.find(block => block.id === projected.rowId);
    return block?.type === "narration" ? [{ block, projected }] : [];
  });
  const projected = rows.find(item => item.block.id === rowId)?.projected;
  if (!projected) return null;
  const spans = playbackSpans(rows, edit.plays, sourceFor, cut?.to?.tokenId);
  const joinIndex = cut ? spans.findIndex(span => span.kind === "take" && span.join) : -1;
  if (cut && joinIndex < 0) return null;
  return {
    spans, ...(cut && { joinIndex, jumpAtCut: edit.cuts.some(item => item.at.tokenId === cut.at.tokenId && item.jumpCut === "warns") }),
    jumpCuts: projected.cuts.filter(cut => cut.jumpCut === "warns" && !cut.betweenRows)
      .map(cut => ({ after: cut.after.sentence, into: cut.into.sentence, insideSentence: cut.insideSentence })),
    uncertain: edit.timing.filter(issue => issue.rowId === rowId && !issue.settled).map(issue => issue.sentence),
  };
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
      playbackByRow[row.id] = playbackSpans([{ block: row, projected }], plays.get(row.id) ?? [], projection.sourceFor);
    }
  }
  return { edit: projection.edit, playbackByRow };
}

type Projection = ReturnType<typeof presenterEditWithSource>;

function playbackSpans(rows: readonly { block: NarrationBlockV2; projected: Projection["edit"]["rows"][number] }[],
  plays: readonly PresenterPlay[], sourceFor: Projection["sourceFor"], cutToken?: string): PresenterPlaybackSpan[] {
  const byRow = new Map(rows.map(({ block, projected }) => [block.id, {
    projected, places: new Map(block.tokens.map(({ id }, index) => [id, index])), words: presenterWords(block),
  }] as const));
  return plays.flatMap((play, group): PresenterPlaybackSpan[] => {
    if (play.kind === "temp_narration") {
      return byRow.has(play.rowId) ? [slate(play.rowId, play.sentence, play.startTokenId, play.endTokenId)] : [];
    }
    const start = play.start.frame, end = play.end.frame;
    if (start === null || end === null || start >= end || play.start.cannotCut || play.end.cannotCut) {
      return play.pieces.flatMap(piece => byRow.has(piece.rowId)
        ? [slate(piece.rowId, piece.sentence, piece.startTokenId, piece.endTokenId, "Reading timing unavailable")] : []);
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
      const row = byRow.get(piece.rowId);
      if (!row) return [];
      const { projected, places } = row;
      const sentence = projected.sentences[piece.sentence - 1]!;
      const from = edges[index]!, to = edges[index + 1] ?? end;
      const left = places.get(piece.startTokenId)!, right = places.get(piece.endTokenId)!;
      const timing = sourceFor(piece);
      const pictures = sentence.pictures.filter(picture =>
        places.get(picture.startTokenId)! <= right && places.get(picture.endTokenId)! >= left);
      const frameAt = (token: string) => {
        const offset = timing.wordIds.indexOf(token);
        const edge = offset < 0 ? null : timing.startAt(piece.from + offset);
        return edge && !edge.cannotCut && edge.frame !== null ? Math.max(from, Math.min(to, edge.frame)) : null;
      };
      const changes = pictures.flatMap((picture, index) => {
        const frame = index === 0 ? from : frameAt(picture.startTokenId);
        return frame === null ? [] : [{ frame, framing: picture.framing }];
      });
      if (!changes.length) changes.push({ frame: from, framing: null });
      const at = cutToken ? cutToken === piece.startTokenId ? from : frameAt(cutToken) : null;
      if (at !== null && at < to && !changes.some(change => change.frame === at)) {
        const framing = changes.findLast(change => change.frame < at)?.framing ?? null;
        changes.push({ frame: at, framing });
        changes.sort((a, b) => a.frame - b.frame);
      }
      return changes.flatMap(({ frame, framing }, pictureIndex): PresenterPlaybackSpan[] => {
        const endFrame = changes[pictureIndex + 1]?.frame ?? to;
        return endFrame <= frame ? [] : [{
          kind: "take", group, sentence: piece.sentence, takeId: piece.takeId, rowId: piece.rowId,
          takeNumber: piece.takeNumber, recordingId: play.recordingId, startFrame: frame, endFrame, framing,
          ...(at === frame && { join: true }),
        }];
      });
    });
  });
  function slate(rowId: string, sentence: number, startTokenId: string, endTokenId: string, message = "Sentence missing"): PresenterPlaybackSpan {
    const { words, projected } = byRow.get(rowId)!;
    const text = words.slice(words.findIndex(word => word.wordId === startTokenId),
      words.findIndex(word => word.wordId === endTokenId) + 1).map(word => word.text + (word.joinsNext ? "" : " ")).join("").trimEnd();
    return { kind: "slate", rowId, sentence, startTokenId, endTokenId, message, text,
      framing: projected.sentences[sentence - 1]?.pictures[0]?.framing ?? null };
  }
}

type PresenterPlaybackSpan =
  | { kind: "take"; rowId: string; group: number; join?: true; sentence: number; takeId: string; takeNumber: number | null; recordingId: string;
      startFrame: number; endFrame: number; framing: "wide" | "tight" | null }
  | { kind: "slate"; rowId: string; sentence: number; startTokenId: string; endTokenId: string; text: string; message: string; framing: "wide" | "tight" | null };
