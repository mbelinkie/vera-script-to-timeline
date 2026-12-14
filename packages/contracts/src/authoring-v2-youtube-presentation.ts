import type {
  YouTubePresentationV2,
  YouTubePresentationWordV2,
} from "./generated/contracts-v2.js";
import { PAGE_HEIGHT, PAGE_WIDTH } from "./youtube-presentation-evaluator.js";

export interface YouTubePresentationStaticProblemV2 {
  path: string;
  message: string;
}

/**
 * Validate the semantic invariants of an already schema-checked saved presentation.
 * The ordinal is an immutable full-cut order witness, not timing evidence. Neither
 * this check nor the persisted word text authorizes rendering or retargeting.
 * Fresh verified Research evidence is required for edits and playable projection.
 */
export function youtubePresentationStaticProblemsV2(
  state: YouTubePresentationV2,
): YouTubePresentationStaticProblemV2[] {
  const problems: YouTubePresentationStaticProblemV2[] = [];
  const report = (path: string, message: string): void => { problems.push({ path, message }); };
  const ids = new Set<string>();
  const addId = (id: string, path: string): void => {
    const key = id.toLowerCase();
    if (ids.has(key)) report(path, "Presentation entity IDs must be distinct within a placement.");
    ids.add(key);
  };
  const wordsByToken = new Map<string, YouTubePresentationWordV2>();
  const tokensByOrdinal = new Map<number, string>();
  let track: YouTubePresentationWordV2["ref"] | undefined;
  const checkWord = (word: YouTubePresentationWordV2, path: string): void => {
    const ref = word.ref;
    track ??= ref;
    if (ref.transcriptVersionId !== track.transcriptVersionId || ref.trackId !== track.trackId ||
        ref.trackVersion !== track.trackVersion) {
      report(path, "Presentation anchors must refer to the same exact versioned source track.");
    }
    const prior = wordsByToken.get(ref.tokenId);
    if (prior && (prior.text !== word.text || prior.ordinal !== word.ordinal)) {
      report(path, "The same word identity must retain a consistent text and order witness.");
    }
    const priorToken = tokensByOrdinal.get(word.ordinal);
    if (priorToken !== undefined && priorToken !== ref.tokenId) {
      report(path, "Distinct source words cannot share an order witness.");
    }
    wordsByToken.set(ref.tokenId, word);
    tokensByOrdinal.set(word.ordinal, ref.tokenId);
  };
  const validRect = (x: number, y: number, width: number, height: number): boolean =>
    [x, y, width, height].every(Number.isFinite) && x >= 0 && y >= 0 && width > 0 && height > 0 &&
    x + width <= PAGE_WIDTH && y + height <= PAGE_HEIGHT;

  const holds = state.frames.map((frame, index) => {
    const path = `/frames/${index}`;
    addId(frame.id, `${path}/id`);
    checkWord(frame.first, `${path}/first`);
    checkWord(frame.last, `${path}/last`);
    if (frame.first.ordinal > frame.last.ordinal) report(path, "Camera hold words must be in source order.");
    const { x, y, width } = frame.crop;
    if (width < 160 || !validRect(x, y, width, width * 9 / 16)) {
      report(`${path}/crop`, "Camera crop must be at least 160 page units wide and inside the page.");
    }
    return { start: frame.first.ordinal, end: frame.last.ordinal, path };
  }).sort((a, b) => a.start - b.start);
  let lastEnd = -1;
  for (const hold of holds) {
    // First and last are inclusive; sharing a word overlaps a hold.
    if (hold.start <= lastEnd) report(hold.path, "Camera holds must not overlap.");
    lastEnd = Math.max(lastEnd, hold.end);
  }

  let boxCount = 0;
  state.groups.forEach((group, index) => {
    const path = `/groups/${index}`;
    addId(group.id, `${path}/id`);
    checkWord(group.on, `${path}/on`);
    if (group.off) {
      checkWord(group.off, `${path}/off`);
      if (group.off.ordinal < group.on.ordinal) report(`${path}/off`, "Fade out cannot start before fade in.");
    }
    group.boxes.forEach((box, boxIndex) => {
      const boxPath = `${path}/boxes/${boxIndex}`;
      addId(box.id, `${boxPath}/id`);
      if (!validRect(box.x, box.y, box.width, box.height)) report(boxPath, "Highlight box must be inside the page.");
    });
    boxCount += group.boxes.length;
  });
  if (boxCount > 2000) report("/groups", "A placement may contain at most 2000 highlight boxes.");
  return problems;
}
