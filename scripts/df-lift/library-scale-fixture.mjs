// Deterministic projected catalog for #1820. No real media, credentials or data.
export const sizes = [100, 1000, 3000];
export const projectId = "00000000-0000-4000-8000-000000000001";
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export function libraryFixture(size) {
  if (!sizes.includes(size)) throw new RangeError("Unsupported catalog size");
  const footage = [], quotes = [];
  for (let i = 0; i < size; i++) {
    const group = i % 7, used = i % 4 === 0 ? 0 : i % 4 === 1 ? 1 : 3;
    const title = `Source ${group}`, transcript = `${i % 3 === 0 ? "Harbor" : "Mountain"} testimony. ` + "Archive interview transcript. ".repeat(10);
    const loggedAt = i % 13 === 0 ? null : `2026-10-${String(1 + i % 20).padStart(2, "0")}T00:00:00.000Z`;
    const identity = id(i + 100);
    if (i % 5 < 3) footage.push({ id: identity, clipId: identity, projectId, clipVersion: 1,
      title, transcript, loggedAt, scriptCount: used, stashCount: i % 3, labels: ["Archive", `Group ${group}`],
      startMs: 0, endMs: 15000, mediaUnavailable: true });
    else quotes.push({ id: identity, itemId: identity, projectId, sourceId: id(group + 10), itemVersion: 1,
      title, text: transcript, speaker: `Speaker ${group}`, citation: `Archive Gazette ${group}`, loggedAt,
      presentationKind: "article", useCount: used });
  }
  return { footage, quotes };
}

// Independent oracle: exact IDs, not just counts, and the documented title/date
// tie break. Keep this independent from the implementation being timed.
export function expectedLibrary({ footage, quotes }, { query, kind, use, sort }) {
  const words = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const matches = (fields, count) => words.every(word => fields.join(" ").toLowerCase().includes(word)) &&
    (use === "all" || (use === "used" ? count > 0 : count === 0));
  // Generated titles are ASCII 'Source N'; plain lexical order suffices for
  // this oracle and avoids copying the production collator optimization.
  const lexical = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const title = (a, b) => lexical(a.title, b.title) || lexical(a.id, b.id);
  const date = (a, b) => lexical(a.loggedAt ?? "", b.loggedAt ?? "");
  const ordered = [...footage].sort((a, b) => sort === "title" ? title(a, b) : (sort === "old" ? date(a, b) : date(b, a)) || title(a, b));
  const clipIds = kind === "quotes" ? [] : ordered.filter(c => matches([c.title, c.transcript], c.scriptCount)).map(c => c.id);
  const quoteIds = kind === "footage" ? [] : quotes.filter(c => matches([c.text, c.speaker, c.citation, c.title], c.useCount)).map(c => c.id);
  const usedClips = footage.filter(c => c.scriptCount > 0).length;
  const usedQuotes = quotes.filter(c => c.useCount > 0).length;
  const clipLine = `${clipIds.length === footage.length ? footage.length : `${clipIds.length} of ${footage.length}`} clips · ${usedClips} used in the script. Click a clip to preview it.`;
  const quoteLine = `${quoteIds.length} ${quoteIds.length === 1 ? "quote" : "quotes"}${usedQuotes ? ` · ${usedQuotes} used` : ""}`;
  return { order: ordered.map(c => c.id), footage: clipIds, quotes: quoteIds,
    count: kind === "footage" ? clipLine : kind === "quotes" ? quoteLine + ". Drag a quote to a sentence boundary or the line between rows to insert it, or onto selected words to attach it." : quoteLine + " · " + clipLine };
}

export function percentiles(samples) {
  if (!samples.length || samples.some(n => !Number.isFinite(n) || n < 0)) throw new Error("Invalid measurement samples");
  const ordered = [...samples].sort((a, b) => a - b);
  return { count: ordered.length, p50: ordered[Math.ceil(ordered.length * .5) - 1], p95: ordered[Math.ceil(ordered.length * .95) - 1], max: ordered.at(-1) };
}

// The 95% bootstrap range of (median after - median before). Whole opens are
// resampled, since repeats inside one open are not independent. Seeded, so the
// same samples always print the same range. A range spanning zero is no change.
export function medianGap(before, after, opens, rounds = 2000) {
  let state = 1820;
  const random = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
  const median = samples => {
    const per = samples.length / opens, drawn = [];
    for (let i = 0; i < opens; i++) {
      const open = Math.floor(random() * opens);
      for (let j = 0; j < per; j++) drawn.push(samples[open * per + j]);
    }
    return percentiles(drawn).p50;
  };
  const gaps = Array.from({ length: rounds }, () => median(after) - median(before)).sort((a, b) => a - b);
  return [gaps[Math.floor(rounds * .025)], gaps[Math.ceil(rounds * .975) - 1]];
}
