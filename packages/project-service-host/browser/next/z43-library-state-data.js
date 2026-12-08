// Presentation only: callers must supply a complete authorized Library read,
// not saved placements, filtered results, a single missing thumbnail or an HTTP error.
export function libraryStatus(evidence) {
  if (evidence?.authorized !== true || evidence.catalogComplete !== true ||
      !Number.isSafeInteger(evidence.itemCount) || evidence.itemCount < 0) return null;
  if (evidence.itemCount === 0) return "empty";
  if (evidence.quoteMetadataReadable === true && evidence.picturesUnavailable === true) return "media";
  return null;
}
