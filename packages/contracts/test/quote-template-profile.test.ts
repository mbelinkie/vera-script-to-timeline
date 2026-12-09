import { describe, expect, it } from "vitest";

import { EV24_QUOTE_PROFILE, projectQuoteBoxControls, validateQuoteTemplateFields, validateQuoteTemplateProfile } from "../src/quote-template-profile.js";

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
