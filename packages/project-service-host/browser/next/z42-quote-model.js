import { libraryLogger, libraryLabels } from "./z41-library-data.js";
// Project and quote identity, never source identity, determine a saved use.
import { importMark } from "./library-import-provenance.js";
import { activeResearchProjects, quoteReferences, validId } from "./saved-research-uses.js";
export { activeResearchProjects, validId } from "./saved-research-uses.js";
const norm = value => typeof value === "string" ? value.toLowerCase() : "";
const text = value => typeof value === "string" ? value : "";
export function selectQuoteProject(projects, document, ownId = null) {
  if (!Array.isArray(projects) || !projects.every(p => validId(p?.id))) return null;
  const authorized = new Set(projects.map(p => norm(p.id)));
  if (authorized.size !== projects.length) return null;
  const active = activeResearchProjects(document);
  if (!active.every(validId)) return null;
  const selected = new Set(active.map(norm));
  if (selected.size === 1 && authorized.has([...selected][0])) return [...selected][0];
  if (!selected.size && validId(ownId) && authorized.has(norm(ownId))) return norm(ownId);
  if (!selected.size && authorized.size === 1) return [...authorized][0];
  return null;
}

function matchingQuoteReferences(document, projectId, itemId, allowLegacy) {
  if (!validId(projectId) || !validId(itemId)) return [];
  return quoteReferences(document).filter(ref =>
    norm(ref.project ?? (allowLegacy ? projectId : "")) === norm(projectId) &&
    norm(ref.item) === norm(itemId) && ref.row);
}

export function quoteUses(document, projectId, itemId, allowLegacy = false) {
  const seen = new Map();
  for (const ref of matchingQuoteReferences(document, projectId, itemId, allowLegacy)) {
    const useId = norm(ref.use || ref.row);
    if (!seen.has(useId)) seen.set(useId, { rowId: ref.row, useId });
  }
  return [...seen.values()];
}

// Re-resolve the exact logical use in its original active row. Prefer its box,
// then its first surviving word; a box and its words count as one use.
export function quoteUseTarget(document, card, use) {
  const allowLegacy = card.allowLegacyUses === true;
  if (!quoteUses(document, card.projectId, card.itemId, allowLegacy)
    .some(entry => entry.rowId === use.rowId && entry.useId === use.useId)) return null;
  const refs = matchingQuoteReferences(document, card.projectId, card.itemId, allowLegacy)
    .filter(ref => ref.row === use.rowId && norm(ref.use || ref.row) === use.useId);
  return { rowId: use.rowId, eventId: refs.find(ref => ref.eventId)?.eventId,
    tokenId: refs.find(ref => ref.tokenId)?.tokenId };
}

// Citation spans use Unicode code points, not JavaScript UTF-16 offsets.
export function citationParts(citation, span) {
  const full = text(citation), points = Array.from(full);
  if (!span || !Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end) ||
      span.start < 0 || span.start >= span.end || span.end > points.length) {
    return { before: full, italic: "", after: "" };
  }
  return { before: points.slice(0, span.start).join(""), italic: points.slice(span.start, span.end).join(""),
    after: points.slice(span.end).join("") };
}

function presentationKind(quote) {
  if (quote.sourceKind === "web_page") return "article";
  if (quote.sourceKind === "offline" && ["book", "interview"].includes(quote.sourceSubtype)) return quote.sourceSubtype;
  return "unknown";
}

function loggerName(value) {
  if (typeof value !== "string" || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Surrogate}]/u.test(value)) return null;
  const name = value.trim();
  return name && name.length <= 80 && !validId(name) ? name : null;
}

// Validate each received page before requesting another. The same guard also
// protects direct projection of a complete catalog, including duplicate IDs.
export function validQuotePage(quotes, projectId, seen = new Set()) {
  if (!validId(projectId) || !Array.isArray(quotes)) return false;
  for (const quote of quotes) {
    if (!validId(quote?.itemId) || !validId(quote.researchProjectId) ||
        norm(quote.researchProjectId) !== norm(projectId) || !validId(quote.sourceId) ||
        !Number.isSafeInteger(quote.itemVersion) || quote.itemVersion < 1 ||
        typeof quote.text !== "string" || !quote.text.trim() ||
        [quote.displayText, quote.speakerName, quote.speakerTitle, quote.sourceTitle, quote.citationText]
          .some(value => value != null && typeof value !== "string") ||
        seen.has(norm(quote.itemId))) return false;
    seen.add(norm(quote.itemId));
  }
  return true;
}

export function projectQuoteCards(quotes, document, projectId, allowLegacy = false) {
  if (!validQuotePage(quotes, projectId)) return null;
  const cards = [];
  for (const quote of quotes) {
    const uses = quoteUses(document, projectId, quote.itemId, allowLegacy);
    const provenance = importMark(quote.importProvenance, quote.importedByName, projectId, quote.itemId);
    cards.push({
      ...(provenance ? { importMark: provenance } : {}),
      projectId: norm(projectId), itemId: norm(quote.itemId), sourceId: norm(quote.sourceId),
      itemVersion: quote.itemVersion, title: text(quote.sourceTitle) || text(quote.speakerName) || "Research quote",
      text: text(quote.displayText) || quote.text,
      speaker: [text(quote.speakerName), text(quote.speakerTitle)].filter(Boolean).join(presentationKind(quote) === "interview" ? ", " : " · "),
      citation: text(quote.citationText), citationParts: citationParts(quote.citationText, quote.italicSpan),
      presentationKind: presentationKind(quote), ...libraryLogger(quote.logger, quote.loggerName),
      loggerName: loggerName(quote.loggerName), labels: libraryLabels(quote.topics, 100, 200),
      useCount: uses.length, uses, allowLegacyUses: allowLegacy,
      loggedAt: typeof quote.createdAt === "string" && Number.isFinite(Date.parse(quote.createdAt))
        ? new Date(quote.createdAt).toISOString() : null,
    });
  }
  return cards.sort((a, b) => (b.loggedAt ?? "").localeCompare(a.loggedAt ?? "") ||
    a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) || a.itemId.localeCompare(b.itemId));
}
