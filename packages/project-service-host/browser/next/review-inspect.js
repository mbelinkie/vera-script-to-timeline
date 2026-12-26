// Pointing at or tabbing to a visual in a review lights the words it covers, as the approved r14 does. A clip or
// picture gets its own pale wash. A transparent Graphic gets a dashed underline and a full-frame one a solid
// underline, never both. Music is dotted. At rest nothing is lit.
// The browser's own text highlights draw it, so no row, word or mark on the page is ever changed.
import { projectReturnCards } from "./z35-data.js";
import { savedMusicBrackets } from "./z23-music-model.js";

// How each kind of picture is lit. On Camera and undecided visuals have no words of their own to show.
const WASH = { clip: "clip", image: "still", capture: "still", unresolved_visual: "plain", intentional_placeholder: "plain" };
const TRIGGERS = "[data-next-card-slot][data-slot], [data-z22-slot][data-z22-cap], [data-z34-cap], [data-z23-face], [data-z23-bed][data-z23-cap]";

// The runs of saved text one visual covers in its row: [start, end] offsets.
function runs(row, blocks, slotId) {
  const spoken = row.tokens.filter(token => token.spoken !== false);
  const event = (row.overlayEvents ?? []).find(item => item.id === slotId);
  if (event) {
    const at = point => row.tokens.find(token => token.id === point?.anchor?.tokenId);
    const first = at(event.timing?.start), last = at(event.timing?.end);
    return first && last ? { kind: "dashed", list: [[first.startOffset, last.endOffset]] } : null;
  }
  const payload = row.primaryVisualSequence?.slots.find(slot => slot.id === slotId)?.payload;
  const kind = payload?.pictureKind === "graphic" ? "solid" : WASH[payload?.pictureKind];
  // A visual that plays either side of a cutaway covers two runs.
  return kind ? { kind, list: projectReturnCards(row, blocks).cards.filter(card => card.slotId === slotId)
    .map(card => [spoken[card.startTokenIndex].startOffset, spoken[card.endTokenIndexExclusive - 1].endOffset]) } : null;
}

// The page's text for those offsets. Text the review itself put in (words struck out) isn't the row's own.
function ranges(prose, list) {
  const document = prose.ownerDocument, walker = document.createTreeWalker(prose, 4, node => node.parentElement.closest(".review-cut, .review-new") ? 2 : 1);
  const found = [];
  let from = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const to = from + node.data.length;
    for (const [start, end] of list) {
      if (start >= to || end <= from) continue;
      const range = document.createRange();
      range.setStart(node, Math.max(start - from, 0));
      range.setEnd(node, Math.min(end - from, node.data.length));
      found.push(range);
    }
    from = to;
  }
  return found;
}

// The page has one pointer, one focus and one set of highlights, however many changes are on screen. So they share
// this: what is pointed at wins, then what has focus.
const watching = new WeakMap();
function watch(document) {
  if (watching.has(document)) return watching.get(document);
  const view = document.defaultView, { highlights } = view.CSS;
  let lit = null;
  const eye = { pointed: null, focused: null, look(next) {
    Object.assign(eye, next);
    if (lit) highlights.delete(lit);
    lit = null;
    const at = eye.pointed ?? eye.focused, found = at?.find(at.node);
    if (!found?.list.length) return;
    lit = "review-" + found.name;
    highlights.set(lit, new view.Highlight(...found.list));
  } };
  // Escape puts the words out but leaves focus where it is.
  view.addEventListener("keydown", event => { if (event.key === "Escape" && lit) eye.look({ pointed: null, focused: null }); });
  watching.set(document, eye);
  return eye;
}

// `side` comes from reviewSides, and `shown` is the document its rows were drawn from. Returns how to stop.
export function mountInspection(root, side, shown) {
  const view = root.ownerDocument.defaultView;
  if (!view.CSS?.highlights || !view.Highlight) return () => {}; // An older browser shows the marks without this.
  const blocks = shown.activeDraft.blocks, beds = savedMusicBrackets(shown);
  const added = new Set(side.marks.filter(mark => mark.kind === "card" || mark.slotId && mark.pauseTokenId).map(mark => mark.slotId));
  const prose = id => root.querySelector(`[data-prose="${id}"]`);
  const find = node => {
    const bed = node.getAttribute("data-z23-face") ?? node.getAttribute("data-z23-bed");
    if (bed) {
      const music = beds.find(item => item.id === bed);
      return music && { name: "dotted", list: music.rows.flatMap((id, index) => {
        const row = blocks.find(block => block.id === id), at = token => row.tokens.find(item => item.id === token);
        if (!row?.tokens?.length || !prose(id)) return [];
        const start = index ? 0 : at(music.startToken)?.startOffset ?? 0, end = index < music.rows.length - 1 ? row.text.length : at(music.endToken)?.endOffset ?? row.text.length;
        return ranges(prose(id), [[start, end]]);
      }) };
    }
    const slotId = node.getAttribute("data-next-card-slot") ?? node.getAttribute("data-z22-slot") ?? node.getAttribute("data-z34-cap");
    const row = blocks.find(block => block.id === node.closest("[data-z20-block]")?.getAttribute("data-z20-block"));
    const covered = row?.type === "narration" ? runs(row, blocks, slotId) : null;
    return covered && prose(row.id) && { name: covered.kind + (added.has(slotId) ? "-new" : ""), list: ranges(prose(row.id), covered.list) };
  };
  const eye = watch(root.ownerDocument), here = node => ({ root, node, find });
  const target = event => { const node = event.target.closest?.(TRIGGERS); return node && root.contains(node) ? node : null; };
  const over = event => { const node = target(event); if (node !== (eye.pointed?.node ?? null)) eye.look({ pointed: node && here(node) }); };
  const out = () => { if (eye.pointed?.root === root) eye.look({ pointed: null }); };
  const focus = event => { const node = target(event); eye.look({ focused: node && here(node) }); };
  const blur = () => { if (eye.focused?.root === root) eye.look({ focused: null }); };
  const events = { pointerover: over, pointerleave: out, focusin: focus, focusout: blur };
  for (const [name, listener] of Object.entries(events)) root.addEventListener(name, listener);
  return () => { for (const [name, listener] of Object.entries(events)) root.removeEventListener(name, listener); out(); blur(); };
}
