import { isSentenceEnd, type SentenceText } from "./sentence-end.js";

/**
 * How prompter text is laid out (TL#2009): `[OC]`/`[VO]` in line with the words,
 * every stage direction in square brackets where it sits, spoken words untouched.
 */
export type PrompterCamera = "on_camera" | "voiceover" | "unresolved";

interface Span {
  start: number;
  /** Exclusive. */
  end: number;
}

/** One row as the presenter sees it. Offsets are into `text`, which still holds its directions. */
export interface PrompterSpokenItem {
  kind: "spoken";
  sections: readonly string[];
  text: string;
  words: readonly Span[];
  directions: readonly Span[];
  /** One per word. "unresolved" is labeled `[OC]` for safety. */
  cameras: readonly PrompterCamera[];
  omittedCameraCues?: ReadonlySet<number>;
  beatStarts: readonly number[];
  notes: readonly { word: number; cue: string }[];
}

export type PrompterItem =
  | PrompterSpokenItem
  | { kind: "direction"; sections: readonly string[]; text: string };

export function renderPrompterText(items: readonly PrompterItem[], includeBeatNumbers: boolean): string {
  let camera: PrompterCamera | undefined;
  let beatNumber = 1;
  const rendered = items.map((item) => {
    if (item.kind === "direction") {
      return [...item.sections.map(sectionCue), directionCue(item.text)].join("\n");
    }
    const lines = new Map<number, string[]>();
    const addLine = (word: number, line: string): void => {
      lines.set(word, [...(lines.get(word) ?? []), line]);
    };
    item.sections.forEach((section) => addLine(0, sectionCue(section)));
    for (const word of item.beatStarts) {
      if (includeBeatNumbers) addLine(word, `[BEAT ${beatNumber}]`);
      beatNumber += 1;
    }
    item.notes.forEach(({ word, cue }) => addLine(word, cue));

    let text = "";
    let cursor = 0;
    for (const word of item.words.keys()) {
      const label = item.omittedCameraCues?.has(word) ? undefined : cameraLabel(item.cameras, word, camera);
      const cues = lines.get(word);
      if (label === undefined && cues === undefined) continue;
      const position = prompterCuePosition(item, word);
      text += textWithDirections(item, cursor, position);
      cursor = position;
      if (cues !== undefined) {
        text = text.replace(/[\t ]+$/u, "");
        if (text.length > 0 && !text.endsWith("\n")) text += "\n";
        text += `${cues.join("\n")}\n`;
      }
      if (label !== undefined) {
        if (/\S$/u.test(text)) text += " ";
        text += `${label} `;
      }
    }
    text += textWithDirections(item, cursor, item.text.length);
    camera = item.cameras.at(-1);
    // A terminal LF belongs to the authored row, not the row separator.
    return text.replace(/[\t ]+$/u, "");
  });
  return rendered.length === 0 ? "" : `${rendered.join("\n\n")}\n`;
}

/** Find pairs in the saved states, taking the first pair if two islands share a cue. */
export function briefCameraCues(block: SentenceText, cameras: readonly PrompterCamera[]): ReadonlySet<number> {
  const omitted = new Set<number>();
  for (let end = 0; end < cameras.length;) {
    const start = end;
    const camera = cameras[start];
    end += 1;
    while (end < cameras.length && cameras[end] === camera) end += 1;
    const surrounding = cameras[start - 1];
    if (start === 0 || end === cameras.length || end - start > 5 || surrounding !== cameras[end] ||
        camera === "unresolved" || surrounding === "unresolved" || omitted.has(start)) continue;

    let word = start - 1;
    for (; word < end; word += 1) {
      const gap = block.text.slice(block.tokens[word]!.endOffset, block.tokens[word + 1]!.startOffset);
      if (/[\r\n\u2028\u2029]/u.test(gap) || isSentenceEnd(block, word)) break;
    }
    if (word === end) {
      omitted.add(start);
      omitted.add(end);
    }
  }
  return omitted;
}

/** The label to write before this word: at the start, at a change, and at every unresolved passage. */
function cameraLabel(
  cameras: readonly PrompterCamera[],
  word: number,
  priorRow: PrompterCamera | undefined,
): string | undefined {
  const camera = cameras[word]!;
  const previous = word === 0 ? priorRow : cameras[word - 1];
  if (camera === "unresolved") return word === 0 || previous !== camera ? "[OC]" : undefined;
  if (camera === (previous === "unresolved" ? "on_camera" : previous)) return undefined;
  return camera === "on_camera" ? "[OC]" : "[VO]";
}

/** Before the word, its opening punctuation and any directions right in front of it. */
export function prompterCuePosition(item: Pick<PrompterSpokenItem, "text" | "words" | "directions">, word: number): number {
  if (word === 0) return /^\s*/u.exec(item.text)![0].length;
  const floor = item.words[word - 1]!.end;
  const before = item.directions.filter(({ start, end }) => start >= floor && end <= item.words[word]!.start);
  let position = item.words[word]!.start;
  for (;;) {
    const direction = before.pop();
    const gap = item.text.slice(direction?.end ?? floor, position);
    position -= /(?:^|\s)([“‘"([{]+)$/u.exec(gap)?.[1]?.length ?? 0;
    if (direction === undefined || item.text.slice(direction.end, position).trim() !== "") return position;
    position = direction.start;
  }
}

function textWithDirections(item: PrompterSpokenItem, start: number, end: number): string {
  let text = "";
  let cursor = start;
  for (const direction of item.directions) {
    if (direction.start < start || direction.end > end) continue;
    text += item.text.slice(cursor, direction.start) + directionCue(item.text.slice(direction.start, direction.end));
    cursor = direction.end;
  }
  return text + item.text.slice(cursor, end);
}

/**
 * One bracketed direction on one line. Brackets inside it become parentheses,
 * so nobody, and no later reader of this text, can mistake where it ends.
 */
function directionCue(authored: string): string {
  const text = authored.replace(/[\s\p{Cc}]+/gu, " ").trim();
  const inner = /^\[[^[\]]*\]$/u.test(text) ? text.slice(1, -1).trim() : text;
  const safe = inner.replaceAll("[", "(").replaceAll("]", ")");
  // Only actual camera labels may use these two exact reserved cues.
  return safe === "OC" || safe === "VO" ? `[Direction: ${safe}]` : `[${safe}]`;
}

export function sectionCue(title: string): string {
  return `[SECTION: ${escapeCueText(title)}]`;
}

export function escapeCueText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (character) => {
      if (character === "\n") return "\\n";
      if (character === "\r") return "\\r";
      if (character === "\t") return "\\t";
      return `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;
    })
    .replaceAll("]", "\\]");
}
