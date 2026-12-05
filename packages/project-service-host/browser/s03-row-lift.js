// Read-only trial renderer. All script content and coverage come from the saved
// row and its ordinary authoring projection, not from the design fixture.
import { liftedNodes } from "./s03-row-lift.generated.js";

export function renderLiftedFirstRow(document, block, projected, imageSource) {
  if (block.type !== "narration" || projected?.cards?.length !== 3 || projected.brackets?.length !== 1) return null;
  const [base, cutaway, returning] = projected.cards;
  if (base.kind !== "on_camera" || cutaway.kind !== "visual" || returning.kind !== "on_camera" || !returning.compact) return null;
  const slot = block.primaryVisualSequence?.slots.find((entry) => entry.id === cutaway.slotId && entry.kind === "content");
  const payload = slot?.payload;
  if (!payload?.researchClip && payload?.pictureKind !== "clip") return null;
  const { startTokenIndex: start, endTokenIndexExclusive: end } = projected.brackets[0];
  const words = block.tokens.filter((token) => token.spoken !== false);
  if (block.tokens.length !== words.length || start < 1 || end <= start + 1 || end >= words.length) return null;

  // Preserve the saved whitespace and punctuation, including the spaces between
  // the coverage spans. The final space is the design's word-run separator.
  const range = (from, to) => {
    if (to <= from) return "";
    return block.text.slice(from === 0 ? 0 : words[from].startOffset,
      to < words.length ? words[to].startOffset : block.text.length) + (to === words.length ? " " : "");
  };
  const short = block.text.trim().split(/\s+/u).slice(0, 5).join(" ") + (words.length > 5 ? "…" : "");
  const clip = payload.researchClip;
  const title = clip?.video?.title ?? payload.title ?? payload.source?.description ?? "Footage";
  const ordinal = String(cutaway.humanOrdinal ?? 1);
  const selected = (framing, choice) => framing === choice;
  const framing = base.framing ?? "wide";
  const returnFraming = returning.framing ?? "wide";
  const values = {
    row: block.id, base: base.slotId, cutaway: cutaway.slotId,
    short, title, ordinal, start, middleStart: start + 1, lastIndex: end - 1, end,
    startWord: words[start].value, endWord: words[end - 1].value,
    before: range(0, start), first: range(start, start + 1), middle: range(start + 1, end - 1),
    last: range(end - 1, end), after: range(end, words.length),
    endMark: ordinal + "⟧",
    excerpt: clip?.englishText ?? clip?.loggedSelection?.text ?? title,
    // Use the application's ordinary 400ms-per-token fallback, not a sample duration.
    needed: "~" + ((end - start) * 0.4).toFixed(1) + "s needed",
    sound: payload.audioPolicy === "mute" ? "No sound" : "Quiet sound",
    presenter: "On Camera, " + (returnFraming === "tight" ? "Tight" : "Wide") + " framing",
    wideLabel: (selected(framing, "wide") ? "✓ " : "") + "Wide",
    tightLabel: (selected(framing, "tight") ? "✓ " : "") + "Tight",
    returnWideLabel: (selected(returnFraming, "wide") ? "✓ " : "") + "Wide",
    returnTightLabel: (selected(returnFraming, "tight") ? "✓ " : "") + "Tight",
  };
  const substitute = (text) => text.replace(/\{\{(\w+)\}\}/g, (_, key) => String(values[key] ?? ""));
  const nodes = liftedNodes.map(([parent, tag, attrs, text], index) => {
    const node = document.createElement(tag);
    node.dataset.s03Node = String(index);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, substitute(value));
    if (text) node.append(document.createTextNode(substitute(text)));
    return node;
  });
  for (const [index, [parent]] of liftedNodes.entries()) if (parent >= 0) nodes[parent].append(nodes[index]);

  for (const [index, choice, current] of [[51, "wide", framing], [53, "tight", framing],
    [82, "wide", returnFraming], [84, "tight", returnFraming]]) {
    const node = nodes[index];
    node.setAttribute("aria-pressed", String(selected(current, choice)));
    node.tabIndex = selected(current, choice) ? 0 : -1;
    // The generated rules are lifted for the selected Tight example. Switch
    // the visual style source for a different saved framing, without retyping it.
    if (current === "wide") node.dataset.s03Node = String(index + (choice === "wide" ? 2 : -2));
  }
  const row = nodes[0];
  row.dataset.s03Lift = "";
  row.dataset.rowId = block.id;
  // The design thumbnails are not app assets. Use only an existing safe
  // same-origin media URL, otherwise retain the lifted thumbnail frame.
  const source = imageSource(document, payload);
  if (source) nodes[66].style.backgroundImage = "url(" + JSON.stringify(source) + ")";
  return row;
}
