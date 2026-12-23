import { readFileSync } from "node:fs";

import type { PresenterAnalysisV1, ScriptDocumentV2 } from "../../src/generated/contracts-v2.js";
import { presenterScript, type PresenterReadingUse, type PresenterReadingWord } from "../../src/presenter-sentences.js";

/** The recordings catalogue's shared example, with its two script revisions. */
export const recordingsExample = JSON.parse(readFileSync(new URL(
  "../../../../tests/data/presenter_recordings/example.v1.json", import.meta.url,
), "utf8")) as { script: ScriptDocumentV2; rewordedScript: ScriptDocumentV2; analyses: [PresenterAnalysisV1, PresenterAnalysisV1] };

/**
 * The published readings of analysis 1 (of `script`) or 2 (of `rewordedScript`),
 * as uses of the words they were heard to read, keyed by the end of their ID.
 */
export function exampleReadings(analysis: 1 | 2): Record<string, PresenterReadingUse> {
  const document = analysis === 1 ? recordingsExample.script : recordingsExample.rewordedScript;
  const published = recordingsExample.analyses[analysis - 1]!;
  const { wordPlaces } = presenterScript(document.activeDraft.blocks.filter((block) => block.type === "narration"));
  return Object.fromEntries(published.takes.flatMap((take) => take.readings).map((reading) => {
    // A word without a listed difference was said as written, even where the
    // transcript spells it another way ("three point five").
    const words: PresenterReadingWord[] = reading.words.map(({ scriptWordId }) => {
      const place = wordPlaces.get(scriptWordId)!;
      const word = place.sentence.words[place.position]!;
      return { ...word, said: word.text };
    });
    for (const difference of reading.differences) {
      const said = reading.said.words.slice(difference.saidFrom, difference.saidTo).join(" ");
      if (difference.kind === "added") {
        const before = words[Math.max(0, difference.scriptFrom - 1)]!;
        before.said = difference.scriptFrom === 0 ? `${said} ${before.said}` : `${before.said} ${said}`;
      } else {
        for (let index = difference.scriptFrom; index < difference.scriptTo; index += 1) {
          words[index]!.said = index === difference.scriptFrom ? said : "";
        }
      }
    }
    const heard = reading.words.flatMap((word, index) => word.heard ? [index] : []);
    return [reading.readingId.slice(-2), { readingId: reading.readingId.slice(-2), words, from: heard[0]!, to: heard.at(-1)! }];
  }));
}
