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

  it("carries only validated target-side provenance, independently of quote identity and citation", () => {
    const provenance = { originProjectId: researchId(720001), originItemId: researchId(720002),
      originVersion: 4, originProjectName: "Stored <project>", importedBy: researchId(720003),
      importedAt: "2026-08-09T23:30:00Z", operationId: researchId(720004) };
    const baseline = describeResearchQuote(readResearchQuote(item, projectId), source);
    const raw = { ...item, importProvenance: { ...provenance, originProjectId: provenance.originProjectId.toUpperCase(),
      privateField: "not public" } };
    const actual = describeResearchQuote(readResearchQuote(raw, projectId), source);
    expect(actual).toEqual({ ...baseline, importProvenance: provenance });
    expect(publicResearchQuote(actual)).toEqual({ ...publicResearchQuote(baseline), importProvenance: provenance });
    for (const bad of [null, {}, { ...provenance, originProjectId: projectId }, { ...provenance, originItemId: itemId },
      { ...provenance, originVersion: 0 }, { ...provenance, originVersion: 2147483648 },
      { ...provenance, originProjectName: "bad\u202ename" }, { ...provenance, originProjectName: " ".repeat(3) },
      { ...provenance, importedAt: "2026-02-30T00:00:00Z" }, { ...provenance, importedAt: "2026-08-09" },
      { ...provenance, importedAt: "2026-08-09T24:00:00Z" }, { ...provenance, importedBy: "nope" },
      { ...provenance, operationId: "nope" }]) {
      const described = describeResearchQuote(readResearchQuote({ ...item, importProvenance: bad }, projectId), source);
      expect(described).toEqual(baseline);
    }
    expect(() => readResearchQuote({ ...raw, projectId: provenance.originProjectId }, projectId)).toThrow("different Library item");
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
      sourceKind: "offline", sourceSubtype: "book", sourceTitle: "Synthetic Book", credit: "Synthetic credit",
    });
  });

  it("preserves explicit citation overrides internally but projects only public fields", () => {
    const quote = readResearchQuote({ ...item, content: { ...content, citationOverride: " Custom citation " } }, projectId);
    const described = describeResearchQuote(quote, source);
    expect(described).toMatchObject({ citationText: "Custom citation", citationOverridden: true, italicSpan: null });
    expect(publicResearchQuote(described)).toEqual({
      ...choice, sourceTitle: "Synthetic Book", citationText: "Custom citation", credit: "Synthetic credit",
      italicSpan: null, sourceKind: "offline", sourceSubtype: "book",
    });
    expect(() => describeResearchQuote({ ...quote, details: { citationOverride: "x".repeat(20001) } }, source)).toThrow("invalid or too long");
    expect(Object.keys(publicResearchQuote(described))).not.toContain("citationOverridden");
  });
});
