import { verifyTemplate } from "./measure-region.mjs";
import { MUSIC_CUE_ID, musicScene, provisionMeasuredShortfall, provisionRangeToEnd } from "./z71-music-cue-fixture.mjs";

const panel = "[data-z70-dark-panel]", body = panel + " > [data-z71-music-body]";
const provisions = { "measured-shortfall": provisionMeasuredShortfall, "range-to-end": provisionRangeToEnd };
// A whole panel body, or a part of it compared on its own.
const named = /^s17\.dfz-z71-music-body\.([a-z-]+)(?:\.[a-z-]+)?$/u;

// Answers only the panel's own timing question, with the design's timing for this exact saved sound. The
// waveform is left unanswered: the design's sample sound is made up in the page. Nothing else gets through.
export async function answerTiming(route, timing) {
  const request = route.request(), sent = request.method() === "POST" ? request.postDataJSON() : null;
  if (sent?.command?.cueId === MUSIC_CUE_ID && sent.command.kind === "get_row_audio_settings") {
    return route.fulfill({ json: { ok: true, settings: timing } });
  }
  if (sent?.command?.cueId === MUSIC_CUE_ID && sent.command.kind === "get_row_audio_waveform") {
    return route.fulfill({ status: 503, json: { error: "research_audio_unavailable" } });
  }
  return route.abort();
}

// Each state is the live panel a writer opens from the sound's bracket, not the read-only preview.
export const stateHook = {
  matches: region => region.id.startsWith("s17.dfz-z71-music-body."),
  plan(region) {
    const state = named.exec(region.id)?.[1], provisionFixture = provisions[state];
    if (!provisionFixture) return null;
    return {
      query: {},
      label: "isolated saved sound with the design's words and timing, opened from its bracket",
      provisionFixture,
      readPosts: [/^\/authoring\/command$/u],
      async setup({ page }) {
        const { timing } = musicScene(state);
        await page.route("**/authoring/command", route => answerTiming(route, timing));
        await page.locator(`[data-bed-face="${MUSIC_CUE_ID}"]`).first().click();
        await page.locator(body + "[data-z71-live]").waitFor();
        // The opened panel focuses its title; the design's panel has no pointer or focus on it either.
        await page.mouse.move(0, 0);
      },
      async verify(args) {
        await verifyTemplate({ ...args, selector: panel, template: "z70-floating-shell" });
        await verifyTemplate({ ...args, selector: body, template: "z71-music-body" });
        const root = args.page.locator(panel);
        if (await root.getAttribute("data-z70-dark-panel") !== MUSIC_CUE_ID || await args.page.locator(body + "[data-z71-live]").count() !== 1) {
          throw Error("Z71 must show the saved sound's live timing");
        }
        if (await args.page.locator('[data-f="float"]').count() !== 1) throw Error("Duplicate floating panel");
      },
      async restore({ page }) {
        await page.locator(panel + ' [data-f="fclose"]').click();
        await page.unroute("**/authoring/command");
      },
    };
  },
};
