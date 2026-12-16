import { describe, expect, it } from "vitest";
import { researchId } from "./issue-367-fixture.js";
import { readResearchQuote, describeResearchQuote, publicResearchQuote } from "../src/research-quote-records.js";
import type { ResearchLibrarySource } from "../src/research-library-records.js";

const projectId = researchId(710002);
const itemId = researchId(710001);
const sourceId = researchId(710003);
const logger = researchId(710004);
const content = { text: " Original quote. ", latestDisplayText: " Display excerpt. ", speaker: "Speaker",
  speakerTitle: "Historian", location: "12" };
const item = { id: itemId, projectId, sourceId, version: 3, kind: "quote", content,
  createdAt: "2026-01-02T03:04:05Z", createdBy: logger, topics: ["History"], privateField: "hidden" };
const source: ResearchLibrarySource = { id: sourceId, projectId, kind: "offline",
  bibliography: { title: { value: "Synthetic Book" }, credit: { value: "Synthetic credit" } },
  details: { subtype: "book" } };
const choice = { itemId, researchProjectId: projectId, sourceId, itemVersion: 3, text: "Original quote.",
  displayText: "Display excerpt.", speakerName: "Speaker", speakerTitle: "Historian",
  createdAt: item.createdAt, logger, topics: ["History"] };
describe("Research quote record readers", () => {
  it("reads the saved quote and normalizes IDs, with a display fallback", () => {
    expect(readResearchQuote({ ...item, id: itemId.toUpperCase(), projectId: projectId.toUpperCase(),
      sourceId: sourceId.toUpperCase() }, projectId, itemId)).toEqual({ ...choice, details: { location: "12" } });
    expect(readResearchQuote({ ...item, content: { text: " Fallback " }, topics: undefined }, projectId)).toEqual({
      itemId, researchProjectId: projectId, sourceId, itemVersion: 3, text: "Fallback", displayText: "Fallback",
      createdAt: item.createdAt, logger, topics: [], details: {},
    });
  });

  it("refuses wrong identities, missing quote text and invalid metadata", () => {
    for (const invalid of [{ ...item, projectId: sourceId }, { ...item, id: sourceId }, { ...item, id: "bad" },
      { ...item, sourceId: undefined }, { ...item, version: 0 }, { ...item, kind: "still" },
      { ...item, content: {} }, { ...item, content: { text: "  " } }, { ...item, content: { ...content, text: "bad\0text" } },
      { ...item, content: { ...content, speaker: 42 } }, { ...item, topics: [""] },
      { ...item, createdAt: "invalid" }, { ...item, createdBy: "invalid" }]) {
      expect(() => readResearchQuote(invalid, projectId, itemId)).toThrow();
    }
  });

  it("describes the quote with a stable citation and italic span", () => {
    expect(describeResearchQuote(readResearchQuote(item, projectId), source)).toEqual({
      ...choice, citationText: "Synthetic Book. p. 12.", italicSpan: { start: 0, end: 14 },
      sourceKind: "offline", sourceTitle: "Synthetic Book", credit: "Synthetic credit",
    });
  });

  it("preserves explicit citation overrides internally but projects only public fields", () => {
    const quote = readResearchQuote({ ...item, content: { ...content, citationOverride: " Custom citation " } }, projectId);
    const described = describeResearchQuote(quote, source);
    expect(described).toMatchObject({ citationText: "Custom citation", citationOverridden: true, italicSpan: null });
    expect(publicResearchQuote(described)).toEqual({
      ...choice, sourceTitle: "Synthetic Book", citationText: "Custom citation", credit: "Synthetic credit",
    });
    expect(() => describeResearchQuote({ ...quote, details: { citationOverride: "x".repeat(20001) } }, source)).toThrow("invalid or too long");
    expect(Object.keys(publicResearchQuote(described))).not.toContain("citationOverridden");
    expect(Object.keys(publicResearchQuote(described))).not.toContain("sourceKind");
    expect(Object.keys(publicResearchQuote(described))).not.toContain("italicSpan");
  });
});
