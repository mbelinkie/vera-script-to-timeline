import { seedId } from "../seed-design-script.mjs";

// Only this named state uses the separate opt-in seed. The shared CLI keeps
// the original one-bed project for all other comparisons.
export const isZ23AudioVisualOnly = region => region.id.startsWith("s03.dfz-z23-")
  && region.state === "s03.audio-visual-only";

export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z23-"),
  plan(region) {
    const distinct = isZ23AudioVisualOnly(region);
    if (!distinct && !region.id.endsWith(".default")) return null;
    const selector = region.app.selector;
    const primaryId = seedId("music-cue", "M1");
    const secondId = seedId("music-cue", "Z23-visual-only");
    return {
      query: {},
      label: (distinct ? "separate saved two-bed fixture " : "saved music bed (rowAudioSpans) ")
        + region.id.slice("s03.dfz-z23-".length),
      async verify({ page, viewport }) {
        const receipt = await page.evaluate(async () => (await import("/next/app.js")).currentProject());
        const document = receipt.head.document;
        const beds = (document.rowAudioSpans ?? []).filter(span => (span.role ?? "music") === "music");
        const expectBed = (id, title, first, last) => {
          const bed = beds.find(span => span.id === id);
          if (bed?.source?.researchSelection?.title !== title
              || bed.timing?.timelineIn?.kind !== "row_edge" || bed.timing.timelineIn.edge !== "start"
              || bed.timing.timelineIn.blockId !== seedId("row", first)
              || bed.timing?.timelineOut?.kind !== "row_edge" || bed.timing.timelineOut.edge !== "end"
              || bed.timing.timelineOut.blockId !== seedId("row", last))
            throw new Error("wrong seeded state: missing saved pins for " + title);
        };
        if (beds.length !== (distinct ? 2 : 1)) throw new Error("wrong seeded state: unexpected saved bed count");
        expectBed(primaryId, "Harbor Tide Bed", "s16", "s18");
        if (distinct) {
          expectBed(secondId, "Pier Morning Strings", "s02", "s03");
          const rows = document.activeDraft.blocks.filter(row => row.type !== "section" && row.state !== "deleted");
          const start = rows.findIndex(row => row.id === seedId("row", "s02"));
          if (start < 0 || rows[start + 1]?.type !== "visual_only" || rows[start + 2]?.id !== seedId("row", "s03"))
            throw new Error("wrong seeded state: second bed does not cross the saved visual-only row");
        }
        const found = page.locator(selector);
        if (await found.count() !== 1) throw new Error("wrong seeded state: expected one saved music bracket part " + selector);
        const variant = await found.evaluate(el => el.getAttribute("data-df-variant"));
        if (variant !== viewport) throw new Error("wrong seeded state: music bracket part is not drawn for " + viewport);
      },
    };
  },
};
