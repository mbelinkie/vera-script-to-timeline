import { describe, expect, it } from "vitest";

import { EV24_QUOTE_PROFILE, EV24_QUOTE_REVISION, selectNewQuoteTemplatePin, projectQuoteBoxControls, validateQuoteTemplateFields, validateQuoteTemplateProfile } from "../src/quote-template-profile.js";

const separate = {
  quote: "QuoteText", speakerName: "Name", speakerTitle: "Title",
  citation: "CitationText", italicStart: "ItalicFrom", italicEnd: "ItalicTo",
};
const quote = {
  displayText: "A quotation", speakerName: " Ada ", speakerTitle: " Archivist ",
  citationText: "  🌍 Café  ", italicSpan: { start: 2, end: 6 },
};

describe("quote template semantic ABI", () => {
  it("preserves EV24 combined attribution and Unicode italics", () => {
    validateQuoteTemplateProfile(EV24_QUOTE_PROFILE);
    expect(projectQuoteBoxControls(quote, EV24_QUOTE_PROFILE.fields)).toEqual({
      Quote: "A quotation", Speaker: "Ada, Archivist", Citation: "🌍 Café", ItalicStart: 3, ItalicEnd: 6,
    });
    expect(projectQuoteBoxControls({ ...quote, speakerName: "", italicSpan: null }, EV24_QUOTE_PROFILE.fields)).toMatchObject({
      Speaker: "Archivist", ItalicStart: 0, ItalicEnd: 0,
    });
  });
  it("maps independent attribution controls", () => {
    expect(projectQuoteBoxControls(quote, separate)).toEqual({
      Name: "Ada", Title: "Archivist", QuoteText: "A quotation", CitationText: "🌍 Café", ItalicFrom: 3, ItalicTo: 6,
    });
    expect(projectQuoteBoxControls({ ...quote, speakerTitle: "" }, separate)).toMatchObject({ Name: "Ada", Title: "" });
  });
  it("refuses missing controls, duplicates, conflicting layouts and malformed spans", () => {
    expect(() => validateQuoteTemplateFields({ ...separate, speakerTitle: "" })).toThrow(/speakerTitle/);
    expect(() => validateQuoteTemplateFields({ ...separate, italicStart: "" })).toThrow(/italicStart/);
    expect(() => validateQuoteTemplateFields({ ...separate, speakerTitle: "Name" })).toThrow(/unique/);
    expect(() => validateQuoteTemplateFields({ ...separate, speaker: "Speaker" })).toThrow(/either combined/);
    expect(() => projectQuoteBoxControls({ ...quote, italicSpan: { start: 0, end: 7 } }, separate)).toThrow(/italic span/);
    expect(() => validateQuoteTemplateProfile({ ...EV24_QUOTE_PROFILE, fields: separate })).toThrow(/EV24/);
  });
});

it("selects an exact new-use pin without changing an earlier pin", () => {
  const projectId = "00000000-0000-4000-8000-000000000001";
  const settings = { schemaVersion: "authoring-project-settings/v1" as const,
    id: projectId, projectId, version: 1, settingsHash: "sha256:" + "a".repeat(64) };
  const earlier = selectNewQuoteTemplatePin(projectId, undefined, []);
  const choice = { projectId, projectRevisionId: "revision_" + "b".repeat(24),
    settingSha256: "sha256:" + "c".repeat(64), displayName: "Separate", revisionLabel: "1", attribution: "separate" as const };
  const selected = { ...settings, quoteTemplateProjectRevisionId: choice.projectRevisionId };
  const next = selectNewQuoteTemplatePin(projectId, selected, [choice]);
  expect(earlier).toEqual({ templateRevision: EV24_QUOTE_REVISION });
  expect(next).toEqual({ templateRevision: choice.settingSha256, templateProjectRevisionId: choice.projectRevisionId });
  expect(selectNewQuoteTemplatePin(projectId, settings, [choice])).toEqual(earlier);
  expect(() => selectNewQuoteTemplatePin(projectId, selected, [])).toThrow(/unavailable/);
  expect(() => selectNewQuoteTemplatePin(projectId, selected, [{ ...choice, projectId: "other" }])).toThrow(/unavailable/);
  expect(() => selectNewQuoteTemplatePin("other", selected, [choice])).toThrow(/another project/);
});
