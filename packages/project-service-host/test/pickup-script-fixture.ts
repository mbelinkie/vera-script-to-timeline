import { randomUUID } from "node:crypto";
import type { NarrationBlockV2 } from "@vera/contracts/v2";
import { presenterWordMarkV2 } from "@vera/contracts/presenter-choices";
import { recordedScript } from "./presenter-recording-fixture.js";
import { base, clip } from "./review-pilot/harbor.js";

// #2012: the script in r3's pictures 4 to 9: the Recording panel's 11 passages (#1929), one recorded
// line marked for pickup with a note, and the last passage either voice only or with no visual chosen.
const rowId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const NOTE = "Slower, and look up on “changed.”";

export async function pickupScript({ undecided = false } = {}): ReturnType<typeof recordedScript> {
  const h = await recordedScript("some");
  try {
    const { document } = await h.documents.getDocument(h.projectId, h.actors.owner!);
    const row = (n: number) => document.activeDraft.blocks.find((block): block is NarrationBlockV2 => block.id === rowId(n))!;
    const marked = row(18), at = marked.tokens.findIndex((token, index) => token.value === "This" && marked.tokens[index + 1]?.value === "entry");
    const end = marked.tokens.findIndex((token, index) => index > at && token.value.startsWith("changed"));
    const words = marked.tokens.slice(at, end + 1).filter(({ spoken }) => spoken !== false).map(({ id }) => id);
    marked.presenterPickups = [{ id: randomUUID(), note: NOTE, words: { startTokenId: words[0]!, endTokenId: words.at(-1)!,
      wordMarks: words.map(presenterWordMarkV2).join("") } }];
    // The pictures leave this old sample line out of the script.
    const lesson = row(19), cue = "[future Project Audio theme begins softly under narration] ", from = lesson.text.indexOf(cue);
    if (from < 0) throw new Error("The sample line has changed");
    lesson.text = lesson.text.replace(cue, "");
    lesson.tokens = lesson.tokens.filter(({ startOffset }) => startOffset < from || startOffset >= from + cue.length)
      .map((token) => token.startOffset < from ? token : { ...token, startOffset: token.startOffset - cue.length, endOffset: token.endOffset - cue.length });
    if (!undecided) Object.assign(row(21).primaryVisualSequence!, { slots: [base(211, clip(211, "The housing after cleaning"))] });
    await h.save(document, "2026-12-13T15:00:00Z");
    return h;
  } catch (error) {
    await h.stop();
    throw error;
  }
}
