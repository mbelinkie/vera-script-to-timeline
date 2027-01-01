/** The safest reading of one narration row for the prompter, even when its saved marks are damaged (TL#2009). */
import type { NarrationBlock } from "./generated/contracts.js";
import type { NarrationBlockV2 } from "./generated/contracts-v2.js";
import {
  inspectStageDirectionsV2,
  removeStageDirectionsV2,
  spokenTokensV2,
  type SpokenNarrationViewV2,
  type StageDirectionRunV2,
} from "./authoring-v2-stage-directions.js";

type Narration = NarrationBlock | NarrationBlockV2;
type DirectionRange = Pick<StageDirectionRunV2, "openOffset" | "closeOffset">;

export interface PrompterRowReading {
  /** As written, with its directions. */
  text: string;
  /** Spoken words, with offsets into `text`. */
  words: { startOffset: number; endOffset: number }[];
  directions: { start: number; end: number }[];
  /** The spoken words alone: what recorded takes are matched against. */
  spoken: SpokenNarrationViewV2;
  /** False when saved word positions disagree with the text, so nothing anchored to words can be trusted. */
  wordsReadable: boolean;
  directionsClear: boolean;
}

export function readPrompterRow(block: Narration): PrompterRowReading {
  const wordsReadable = wordsMatchText(block);
  const row = (wordsReadable ? block : { ...block, tokens: wordsFromText(block) }) as NarrationBlockV2;
  const { runs, issues } = inspectStageDirectionsV2(row);
  const ranges: DirectionRange[] = issues.length === 0 ? runs : looseDirections(row);
  return {
    text: row.text,
    words: spokenTokensV2(row),
    directions: ranges.map(({ openOffset, closeOffset }) => ({ start: openOffset, end: closeOffset + 1 })),
    spoken: removeStageDirectionsV2(row, ranges),
    wordsReadable,
    directionsClear: issues.length === 0,
  };
}

function wordsMatchText({ text, tokens }: Narration): boolean {
  let end = 0;
  return tokens.every((token) => {
    const matches = token.startOffset >= end && token.endOffset > token.startOffset &&
      text.slice(token.startOffset, token.endOffset) === token.value;
    end = token.endOffset;
    return matches;
  });
}

/** Every word in the text, in order. Brackets are directions only if the row had any. */
function wordsFromText(block: Narration): NarrationBlockV2["tokens"] {
  const hasDirections = block.tokens.some((token) => "spoken" in token && token.spoken === false);
  const inside = hasDirections
    ? [...block.text.matchAll(/\[[^[\]]*\]/gu)].map((match) => ({ start: match.index, end: match.index + match[0].length }))
    : [];
  const pattern = hasDirections ? /[^\s[\]]+/gu : /\S+/gu;
  return [...block.text.matchAll(pattern)].map((match, index) => ({
    id: block.tokens[index]?.id ?? `${block.id}:${index}`,
    value: match[0],
    startOffset: match.index,
    endOffset: match.index + match[0].length,
    ...(inside.some(({ start, end }) => match.index > start && match.index < end) ? { spoken: false } : {}),
  }));
}

/** Neighboring words marked as not spoken, with whatever brackets touch them. */
function looseDirections(row: NarrationBlockV2): DirectionRange[] {
  const ranges: DirectionRange[] = [];
  row.tokens.forEach((token, index) => {
    if (token.spoken !== false) return;
    const previous = row.tokens[index - 1];
    const gap = previous === undefined ? "" : row.text.slice(previous.endOffset, token.startOffset);
    if (previous?.spoken === false && !/\][^[\]]*\[/u.test(gap)) ranges.at(-1)!.closeOffset = token.endOffset - 1;
    else ranges.push({ openOffset: token.startOffset, closeOffset: token.endOffset - 1 });
  });
  for (const range of ranges) {
    while (row.text[range.openOffset - 1] === "[") range.openOffset -= 1;
    while (row.text[range.closeOffset + 1] === "]") range.closeOffset += 1;
  }
  return ranges;
}
