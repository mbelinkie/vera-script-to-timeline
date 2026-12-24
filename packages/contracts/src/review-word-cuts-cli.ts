// #2067: take the words an editor cut in Resolve out of the script, with the script page's own text edit.
// Reads {document, cuts: [{rowId, tokenIds, editId}]} on stdin and prints {ok, document} or {ok, message}.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

import type { NarrationBlockV2, ScriptDocumentV2 } from "./generated/contracts-v2.ts";

export interface WordCutV2 { rowId: string; tokenIds: string[]; editId: string }

/** The text to replace for one unbroken run of words, last run first. */
export function wordCutEdits(row: NarrationBlockV2, tokenIds: readonly string[]): { startOffset: number; endOffset: number; insertedText: string }[] {
  const cut = new Set(tokenIds);
  const spoken = row.tokens.filter((token) => token.spoken !== false);
  if (spoken.filter((token) => cut.has(token.id)).length !== cut.size) throw new Error("Its words have changed since the build.");
  if (spoken.length === cut.size) throw new Error("Every word was cut. Remove the row instead.");
  const edits = [];
  for (let first = 0; first < spoken.length; first += 1) {
    if (!cut.has(spoken[first]!.id)) continue;
    let last = first;
    while (last + 1 < spoken.length && cut.has(spoken[last + 1]!.id)) last += 1;
    const previous = spoken[first - 1], following = spoken[last + 1];
    // A direction beside the cut is not a spoken word, so it stays.
    const until = row.tokens.find((token) => token.startOffset >= spoken[last]!.endOffset);
    const from = [...row.tokens].reverse().find((token) => token.endOffset <= spoken[first]!.startOffset);
    if (following && until === following) {
      edits.push({ startOffset: spoken[first]!.startOffset, endOffset: following.startOffset, insertedText: "" });
    } else {
      // The sentence still ends where it is now said to end.
      const mark = /[.!?][)"\u2019\u201d]*$/u.exec(spoken[last]!.value)?.[0] ?? "";
      const keep = previous && from === previous && !/[.!?][)"\u2019\u201d]*$/u.test(previous.value) ? mark : "";
      const dangling = keep ? /[,;:]$/u.exec(previous!.value)?.[0].length ?? 0 : 0;
      edits.push({
        startOffset: from ? from.endOffset - dangling : spoken[first]!.startOffset,
        endOffset: spoken[last]!.endOffset, insertedText: keep,
      });
    }
    first = last;
  }
  return edits.reverse();
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], "file:").href) {
  const directory = new URL("./", import.meta.url).href;
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    return nextResolve(context.parentURL?.startsWith(directory) && specifier.startsWith("./") && specifier.endsWith(".js")
      ? specifier.slice(0, -3) + ".ts" : specifier, context);
  } });
  const { createRowEditSessionV2 } = await import("./authoring-v2.ts");
  hooks.deregister();
  const input = JSON.parse(readFileSync(0, "utf8")) as { document: ScriptDocumentV2; cuts: WordCutV2[] };
  let document = input.document;
  let message: string | null = null;
  try {
    for (const { rowId, tokenIds, editId } of input.cuts) {
      const row = document.activeDraft.blocks.find((block) => block.id === rowId);
      if (row?.type !== "narration") throw new Error("Its row is no longer in the script.");
      for (const edit of wordCutEdits(row, tokenIds)) {
        const result = createRowEditSessionV2(document).apply({ kind: "edit_narration_text", rowId, editId, ...edit });
        if (!result.ok) throw new Error(result.diagnostics.map((item) => item.message).join(" "));
        document = result.document;
      }
    }
  } catch (error) { message = error instanceof Error ? error.message : String(error); }
  process.stdout.write(JSON.stringify(message === null ? { ok: true, document } : { ok: false, message }));
}
