// Read-only trial renderer for the lifted On Camera → Footage → On Camera row.
// The generated DOM is shared by every row with this card/coverage structure.
import { liftedNodes, presenterFixtureVideoId } from "./s03-row-lift.generated.js";

function excerptFromClip(clip) {
  const text = (clip?.loggedSelection?.text ?? clip?.englishText ?? "").trim();
  const sentence = text.split(/(?<=[.!?])\s+/u, 1)[0]?.replace(/[.!?]+$/u, "") ?? "";
  if (!sentence) return clip?.video?.title ?? "Footage";
  return `“…${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}…”`;
}

export function renderLiftedRow(ownerDocument, block, projected, rowOrdinal) {
  // Keep this experimental renderer confined to the explicitly seeded
  // fidelity session; ordinary authoring and inventory tests use the app view.
  const query = new URL(ownerDocument.location.href).searchParams;
  if (!query.has("fidelityPresenterImageId")) return null;
  if (block?.type !== "narration" || projected?.cards?.length !== 3 || projected.brackets?.length !== 1) return null;
  const [base, cutaway, returning] = projected.cards;
  if (base.kind !== "on_camera" || cutaway.kind !== "visual" || returning.kind !== "on_camera" || !returning.compact) return null;
  const slots = block.primaryVisualSequence?.slots ?? [];
  const baseSlot = slots.find((slot) => slot.kind === "content" && slot.id === base.slotId);
  const cutawaySlot = slots.find((slot) => slot.kind === "content" && slot.id === cutaway.slotId);
  const payload = cutawaySlot?.payload;
  const clip = payload?.researchClip;
  if (baseSlot?.kind !== "content" || baseSlot.payload?.kind !== "on_camera" || payload?.kind !== "visual" ||
      !["clip", "unresolved_visual"].includes(payload.pictureKind) || !clip?.video?.youtubeVideoId) return null;

  const { startTokenIndex: start, endTokenIndexExclusive: end } = projected.brackets[0];
  const words = block.tokens.filter((token) => token.spoken !== false);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end <= start + 1 || end >= words.length) return null;
  const range = (from, to) => {
    if (to <= from) return "";
    const fromOffset = from === 0 ? 0 : words[from]?.startOffset ?? block.text.length;
    const toOffset = to >= words.length ? block.text.length : words[to]?.startOffset ?? block.text.length;
    return block.text.slice(fromOffset, toOffset);
  };
  const short = `${block.text.trim().split(/\s+/u).slice(0, 5).join(" ")}…`;
  // An unresolved Research clip has no supported occurrence rename. Show its
  // saved source description rather than copying the design's sample title.
  const title = payload.displayName ?? payload.source?.text ?? payload.source?.description ?? payload.title ?? clip.video.title ?? "Footage";
  const ordinal = String(cutaway.humanOrdinal ?? 1);
  const framing = base.framing ?? "wide";
  const returnFraming = returning.framing ?? framing;
  const presenterName = query.get("fidelityPresenterName") ?? "";
  const presenterImageId = query.get("fidelityPresenterImageId") ?? presenterFixtureVideoId;
  const frameLabel = (value) => value === "tight" ? "Tight" : "Wide";
  const values = {
    row: block.id,
    base: base.slotId,
    cutaway: cutaway.slotId,
    short,
    title,
    excerpt: excerptFromClip(clip),
    ordinal,
    rowOrdinal: String(rowOrdinal),
    start,
    middleStart: start + 1,
    lastIndex: end - 1,
    end,
    startWord: words[start].value,
    endWord: words[end - 1].value,
    before: range(0, start),
    first: range(start, start + 1),
    middle: range(start + 1, end - 1),
    last: range(end - 1, end),
    after: range(end, words.length),
    needed: `~${(Math.max(0, end - start - 1) * 0.4).toFixed(1)}s needed`,
    sound: payload.audioPolicy === "mute" ? "No sound" : "Quiet sound",
    kindLabel: payload.pictureKind === "clip" ? "Footage" : "Need to find",
    description: payload.pictureKind === "clip"
      ? "Full-frame footage cutaway. Narration is VO until On Camera resumes."
      : payload.source?.description ?? "Unresolved Research visual",
    presenter: `Configured presenter ${presenterName}, ${frameLabel(returnFraming)} framing`,
    baseWideLabel: `${framing === "wide" ? "✓ " : ""}Wide`,
    baseTightLabel: `${framing === "tight" ? "✓ " : ""}Tight`,
    returnWideLabel: `${returnFraming === "wide" ? "✓ " : ""}Wide`,
    returnTightLabel: `${returnFraming === "tight" ? "✓ " : ""}Tight`,
  };
  const substitute = (text) => text.replace(/\{\{(\w+)\}\}/gu, (_, key) => String(values[key] ?? ""));
  const elements = liftedNodes.map(([, tag, attrs]) => {
    const element = ownerDocument.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, substitute(value));
    return element;
  });
  for (const [index, [, , , children]] of liftedNodes.entries()) {
    for (const [kind, value] of children) {
      elements[index].append(kind === "node" ? elements[value] : ownerDocument.createTextNode(substitute(value)));
    }
  }
  const row = elements[0];
  row.dataset.s03Lift = "";
  row.dataset.rowId = block.id;

  const clipThumbnail = `https://i.ytimg.com/vi/${clip.video.youtubeVideoId}/mqdefault.jpg`;
  const presenterThumbnail = `https://i.ytimg.com/vi/${presenterImageId}/mqdefault.jpg`;
  for (const image of row.querySelectorAll('[data-s03-image="footage"]')) image.style.backgroundImage = `url("${clipThumbnail}")`;
  for (const image of row.querySelectorAll('[data-s03-image="presenter"]')) image.style.backgroundImage = `url("${presenterThumbnail}")`;

  const selectedFrames = [
    [`[data-frame$=":frame:wide"]`, framing === "wide"],
    [`[data-frame$=":frame:tight"]`, framing === "tight"],
    [`[data-frame$=":returnFrame:wide"]`, returnFraming === "wide"],
    [`[data-frame$=":returnFrame:tight"]`, returnFraming === "tight"],
  ];
  for (const [selector, selected] of selectedFrames) {
    const button = row.querySelector(selector);
    if (button) {
      button.setAttribute("aria-pressed", String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
  }
  return row;
}
