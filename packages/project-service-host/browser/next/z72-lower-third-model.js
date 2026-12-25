import { canEditAuthoring, scriptPageRole } from "./authoring-role.js";
import { savedGraphics } from "./z33-graphics-data.js";

// As the classic form names a country when the lookup's own names aren't there.
const countryName = id => id === "turkiye" ? "Türkiye" : id.split("-").map(word =>
  word === "and" ? word : word.slice(0, 1).toUpperCase() + word.slice(1)).join(" ");
const nonempty = value => typeof value === "string" && value.trim().length > 0;

function savedRange(row, timing) {
  const start = timing?.start?.anchor, end = timing?.end?.anchor;
  if (start?.blockId !== row.id || end?.blockId !== row.id) return null;
  const first = row.tokens?.find(token => token.id === start.tokenId);
  const last = row.tokens?.find(token => token.id === end.tokenId);
  if (!first || !last || typeof row.text !== "string" ||
      !Number.isInteger(first.startOffset) || !Number.isInteger(last.endOffset) ||
      first.startOffset < 0 || last.endOffset > row.text.length || first.startOffset >= last.endOffset) return null;
  return row.text.slice(first.startOffset, last.endOffset);
}

export function savedLowerThirds(document) {
  return savedGraphics(document).filter(g => g.kind === "overlay" && g.lowerThird != null).map(g => {
    const { templateRevision, values } = g.lowerThird;
    if (!nonempty(templateRevision) || !nonempty(values?.country) ||
        g.source?.kind !== "graphic_revision" || !nonempty(g.source.graphicId) || !nonempty(g.source.revisionId)) {
      throw Error("Invalid saved lower-third identity or values");
    }
    const row = document.activeDraft.blocks.find(block => block.id === g.rowId);
    return {
      id: g.id, rowId: g.rowId, payloadId: g.payloadId,
      graphicId: g.source.graphicId, graphicRevisionId: g.source.revisionId,
      templateRevision, range: savedRange(row, g.timing), country: values.country,
      year: values.year ?? null, topLineOverride: values.topLineOverride ?? null,
      bottomLineOverride: values.bottomLineOverride ?? null, badgeOverrideAssetId: values.badgeOverrideAssetId ?? null,
    };
  });
}

// The only authoritative metadata is the existing host schema module, and
// its exact revision must match the saved overlay. It cannot prove installation.
export function lowerThirdFields(item, pinned) {
  const schemaKnown = nonempty(pinned?.revision);
  const match = schemaKnown && pinned.revision === item.templateRevision;
  const countries = match && Array.isArray(pinned.values?.properties?.country?.enum)
    ? pinned.values.properties.country.enum : [];
  const label = (country, index) => nonempty(pinned?.automatic?.countries?.[index])
    ? pinned.automatic.countries[index] : countryName(country);
  const options = countries.filter(nonempty).map(country => ({ value: country, label: label(country, countries.indexOf(country)) }));
  if (!options.some(option => option.value === item.country)) options.unshift({ value: item.country, label: countryName(item.country) });
  const countryLabel = options.find(option => option.value === item.country).label;
  const omitYear = item.country === (match ? pinned.values?.if?.properties?.country?.const ?? "otis" : "otis");
  const automatic = field => {
    if (!match || !countries.includes(item.country)) return null;
    const table = pinned.automatic?.[field];
    const key = String(item.year) + "|" + countryLabel;
    const result = omitYear ? table?.otis : item.year != null && Object.hasOwn(table?.entries ?? {}, key) ? table.entries[key] : null;
    return nonempty(result) ? result : null;
  };
  // The template itself sets the song title in quotes, except for Otis.
  const title = automatic("top"), topAutomatic = title === null || omitYear ? title : "“" + title + "”", bottomAutomatic = automatic("bottom");
  return {
    ...item, countryLabel, options, omitYear,
    schemaStatus: !schemaKnown ? "unknown" : match ? "matched" : "revision-mismatch",
    hasLookup: Boolean(match && pinned.automatic),
    lookupStatus: match && topAutomatic !== null && bottomAutomatic !== null ? "available" : "unknown",
    topText: nonempty(item.topLineOverride) ? item.topLineOverride : topAutomatic,
    bottomText: nonempty(item.bottomLineOverride) ? item.bottomLineOverride : bottomAutomatic,
    yearMinimum: match ? pinned.values?.properties?.year?.minimum : undefined,
    yearMaximum: match ? pinned.values?.properties?.year?.maximum : undefined,
  };
}

// There is no saved panel selection yet. Never arbitrarily choose one of
// multiple occurrences, and never choose a viewer-only editing surface.
export function selectedLowerThird(receipt, pinned) {
  if (!receipt?.head?.document || !canEditAuthoring(scriptPageRole(receipt))) return null;
  const items = savedLowerThirds(receipt.head.document);
  return items.length === 1 ? lowerThirdFields(items[0], pinned) : null;
}
