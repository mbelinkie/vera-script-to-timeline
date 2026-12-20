// Project and quote identity, never source identity, determine a saved use.
export const validId = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
const norm = value => typeof value === "string" ? value.toLowerCase() : "";
const text = value => typeof value === "string" ? value : "";
const rows = document => document?.activeDraft?.blocks ?? [];

function quoteReferences(document) {
  const references = [];
  for (const row of rows(document)) {
    if (row.type !== "narration") continue;
    const tokens = (row.tokens ?? []).map(token => token.researchQuoteProvenance).filter(Boolean);
    for (const p of tokens) references.push({ project: p.researchProjectId, item: p.researchQuoteId, use: p.useId, row: row.id });
    for (const event of row.overlayEvents ?? []) {
      const box = event.quoteBox;
      if (!box) continue;
      const matches = tokens.filter(p => norm(p.researchQuoteId) === norm(box.researchQuoteId) &&
        norm(p.useId) === norm(box.researchQuoteUseId));
      const projects = new Set(matches.map(p => norm(p.researchProjectId)).filter(Boolean));
      // Never infer a legacy box from conflicting token identities.
      const project = box.researchProjectId ?? (projects.size === 1 ? [...projects][0] : projects.size > 1 ? "ambiguous" : undefined);
      references.push({ project, item: box.researchQuoteId, use: box.researchQuoteUseId, row: row.id });
    }
  }
  return references;
}

// Only the active saved Script may disambiguate the authorized project list.
// Stashed material cannot select a Library belonging to another project.
export function activeResearchProjects(document) {
  const ids = new Set(quoteReferences(document).map(p => p.project).filter(Boolean));
  const add = pin => { if (pin?.researchProjectId) ids.add(pin.researchProjectId); };
  function visual(owner) {
    const p = owner?.payload;
    add(owner?.researchClip ?? p?.researchClip);
    add(p?.researchStill);
    add(p?.researchQuotePicture);
  }
  for (const row of rows(document)) {
    if (row.type === "visual_only") {
      visual(row);
      for (const extra of row.additionalVisuals ?? []) visual(extra);
    } else if (row.type === "narration") {
      for (const slot of row.primaryVisualSequence?.slots ?? []) if (slot.kind === "content") visual(slot);
      for (const overlay of row.overlayEvents ?? []) visual(overlay);
      for (const loose of row.unattachedVisuals ?? []) visual(loose);
      visual(row.attachedFootage?.clip);
    }
  }
  for (const span of document?.rowAudioSpans ?? []) {
    if (rows(document).some(row => row.id === span.startRowId && row.type !== "section")) add(span.source?.researchClipAudio?.snapshot);
  }
  return [...ids];
}

export function selectQuoteProject(projects, document) {
  if (!Array.isArray(projects) || !projects.every(p => validId(p?.id))) return null;
  const authorized = new Set(projects.map(p => norm(p.id)));
  if (authorized.size !== projects.length) return null;
  const active = activeResearchProjects(document);
  if (!active.every(validId)) return null;
  const selected = new Set(active.map(norm));
  if (selected.size === 1 && authorized.has([...selected][0])) return [...selected][0];
  if (!selected.size && authorized.size === 1) return [...authorized][0];
  return null;
}

export function quoteUses(document, projectId, itemId, allowLegacy = false) {
  if (!validId(projectId) || !validId(itemId)) return [];
  const seen = new Map();
  for (const ref of quoteReferences(document)) {
    if (norm(ref.project ?? (allowLegacy ? projectId : "")) !== norm(projectId) ||
        norm(ref.item) !== norm(itemId) || !ref.row) continue;
    const useId = norm(ref.use || ref.row);
    if (!seen.has(useId)) seen.set(useId, { rowId: ref.row, useId });
  }
  return [...seen.values()];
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
    cards.push({
      projectId: norm(projectId), itemId: norm(quote.itemId), sourceId: norm(quote.sourceId),
      itemVersion: quote.itemVersion, title: text(quote.sourceTitle) || text(quote.speakerName) || "Research quote",
      text: text(quote.displayText) || quote.text,
      speaker: [text(quote.speakerName), text(quote.speakerTitle)].filter(Boolean).join(presentationKind(quote) === "interview" ? ", " : " · "),
      citation: text(quote.citationText), citationParts: citationParts(quote.citationText, quote.italicSpan),
      presentationKind: presentationKind(quote), loggerName: loggerName(quote.loggerName),
      useCount: uses.length, uses,
      loggedAt: typeof quote.createdAt === "string" && Number.isFinite(Date.parse(quote.createdAt))
        ? new Date(quote.createdAt).toISOString() : null,
    });
  }
  return cards.sort((a, b) => (b.loggedAt ?? "").localeCompare(a.loggedAt ?? "") ||
    a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) || a.itemId.localeCompare(b.itemId));
}
