import assert from "node:assert/strict";
import { seedId } from "../seed-design-script.mjs";

const body = '[data-z70-dark-panel] > [data-df-lift="z71-music-body"]';

// Independent oracle: use saved pins, not the production projection or the design's example.
export function expectedSavedRange(document, cueId) {
  const matches = document.rowAudioSpans.filter(cue => cue.id === cueId);
  assert.equal(matches.length, 1);
  const cue = matches[0];
  const endpoint = (pin, fallback, edge) => {
    if (pin?.kind === "frame") return "Frame " + pin.frame;
    const rowId = pin?.kind === "word" ? pin.anchor.blockId : pin?.blockId ?? fallback;
    const rows = document.activeDraft.blocks.filter(row => row.id === rowId);
    assert.equal(rows.length, 1);
    const row = rows[0];
    if (pin?.kind === "word") {
      const words = row.tokens.filter(token => token.id === pin.anchor.tokenId && token.spoken !== false);
      assert.equal(words.length, 1);
      assert.equal(words[0].value, pin.anchor.quotedWord);
      return (pin.anchor.affinity === "before" ? "Before " : "After ") + "“" + words[0].value + "”";
    }
    const text = row.text.replace(/\[[^\]]*\]/gu, " ").trim().split(/\s+/u).filter(Boolean);
    const label = text.length <= 8 ? text.join(" ") :
      text.slice(0, 3).join(" ").replace(/[,;:.]+$/u, "") + "… " + text.slice(-5).join(" ");
    return ((pin?.edge ?? edge) === "start" ? "Start of " : "End of ") + (label || row.id);
  };
  return endpoint(cue.timing?.timelineIn, cue.startRowId, "start") + " → " +
    endpoint(cue.timing?.timelineOut, cue.endRowId, "end");
}

export async function assertSavedRange(next, document, cueId) {
  const root = next.locator(body);
  assert.equal(await root.count(), 1, "Z71 body is missing from the Z70 shell");
  assert.ok(await root.isVisible());
  const range = root.locator('[data-f="tsentence"]');
  assert.equal(await range.count(), 1);
  assert.equal(await range.innerText(), expectedSavedRange(document, cueId));
}

export default {
  id: "z71-music-cue",
  setup({ saved }) {
    const cue = saved.document.rowAudioSpans.find(span => (span.role ?? "music") === "music");
    assert.equal(cue.id, seedId("music-cue", "M1"));
    expectedSavedRange(saved.document, cue.id);
    return cue.id;
  },
  async afterLoad({ next }) { assert.equal(await next.locator(body).count(), 0); },
  async perViewportStates({ next, url, frame, saved }, cueId) {
    try {
      await next.goto(url + "&float=music");
      await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
      await assertSavedRange(next, saved.document, cueId);
    } finally {
      await next.goto(url);
      await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    }
  },
  async empty({ next }) { assert.equal(await next.locator(body).count(), 0); },
  async denied({ denied }) { assert.equal(await denied.locator(body).count(), 0); },
};
