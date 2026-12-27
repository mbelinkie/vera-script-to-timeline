// Test-only S17 1b scene: the design's own words and values, saved in a separate project through
// the ordinary contract. The app then draws them from saved data, so the whole panel can be compared.
import { randomUUID } from "node:crypto";
import { narration, provision } from "./z68-extras-fixture.mjs";

const entity = n => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

export function z72FixtureDocument(templateRevision) {
  const row = narration(1301, "Then the twelfth act walked out. Nemo sang The Code, and the juries were sold.");
  const anchor = (value, affinity) => ({ blockId: row.id, tokenId: row.tokens.find(token => token.value === value).id,
    affinity, anchorVersion: row.version, quotedWord: value });
  row.overlayEvents = [{ id: entity(130195), version: 1,
    lowerThird: { templateRevision, values: { country: "switzerland", year: 2024, topLineOverride: null,
      bottomLineOverride: null, badgeOverrideAssetId: null } },
    timing: { kind: "timed", start: { kind: "word", anchor: anchor("Nemo", "before") },
      end: { kind: "audible_word_end", anchor: anchor("Code,", "after") } },
    payload: { kind: "visual", payloadId: entity(130196), pictureKind: "graphic", sourceUsage: null, audioPolicy: "mute",
      framingPolicy: "contain", source: { kind: "graphic_revision", graphicId: "5580321e-660b-4e31-aabc-a922a940055d",
        revisionId: "7abb4e07-a3c6-472f-993e-6b752a862385" } } }];
  return { schemaVersion: "script-document/v2", id: randomUUID(), projectId: randomUUID(), title: "S17 lower third fixture",
    activeDraft: { blocks: [row], supportingItems: [] }, ideaOutline: [], extras: [], liveHeadSequence: 0, liveStateVector: "",
    liveContentHash: `sha256:${"0".repeat(64)}`, stash: [], stashOutline: [], stashGroups: [] };
}

/** S17 1c: the saved graphic names a template VERA doesn't have. */
export function provisionZ72MismatchFixture(page, options) {
  return provision(page, options, z72FixtureDocument("sha256:" + "0".repeat(64)));
}
export async function provisionZ72Fixture(page, options) {
  const revision = await page.evaluate(async () => (await import("/ev24-lower-third-schema.js")).default.revision);
  return provision(page, options, z72FixtureDocument(revision));
}
