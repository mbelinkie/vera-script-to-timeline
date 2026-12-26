// S17 r11's "Pick Script In · click a word" bar: click a word, or use the arrows and Enter.
import { readSelection } from "./z51-selection-toolbar.js";
import { quoteWord, scriptWords } from "./z71-trim-model.js";

const HIGHLIGHT = "z71-pick";
// Marks the candidate without changing the script's own elements.
function mark(document, script, word) {
  const view = document.defaultView, marks = view?.CSS?.highlights;
  if (!marks || !view.Highlight) return;
  marks.delete(HIGHLIGHT);
  const prose = word && script.querySelector('[data-prose="' + word.rowId + '"]');
  if (!prose) return;
  const walker = document.createTreeWalker(prose, 4), range = document.createRange();
  let node, offset = 0, open = false;
  while ((node = walker.nextNode())) {
    const { startOffset, endOffset } = word.token;
    if (!open && startOffset < offset + node.data.length) { range.setStart(node, startOffset - offset); open = true; }
    if (open && endOffset <= offset + node.data.length) { range.setEnd(node, endOffset - offset); break; }
    offset += node.data.length;
  }
  if (node) { marks.set(HIGHLIGHT, new view.Highlight(range)); prose.scrollIntoView?.({ block: "nearest" }); }
}

/**
 * `choose(target)` returns null to refuse, or a message to explain and keep picking;
 * anything else ends the pick. `beside` is the open panel. Returns a cancel function.
 */
export function pickWord({ document, script, basis, side, start, beside, choose, done }) {
  const words = scriptWords(basis), abort = new AbortController();
  const listen = (node, name, fn, capture = true) => node.addEventListener(name, fn, { capture, signal: abort.signal });
  let candidate = Math.max(0, Math.min(words.length - 1, start));
  const bar = document.createElement("div");
  for (const [name, value] of Object.entries({ "data-f": "wpickbar", tabindex: "-1", role: "group",
    "aria-label": "Pick Script " + side + " · click a word" })) bar.setAttribute(name, value);
  const part = (tag, name, label) => {
    const node = document.createElement(tag);
    if (tag === "button") node.type = "button";
    if (name) node.setAttribute("data-f", name);
    node.append(document.createTextNode(label));
    bar.append(node);
    return node;
  };
  part("span", "", "Pick Script " + side + " · click a word");
  const state = part("span", "wpstate", "");
  state.setAttribute("aria-live", "polite");
  part("span", "wphelp", "← → and Enter · Esc cancels");
  const cancelButton = part("button", "wpcancel", "Cancel"), setButton = part("button", "wpok", "Set");
  const show = message => {
    state.textContent = message ?? quoteWord(words, candidate) + (side === "Out" && candidate === words.length - 1 ? " · End of video"
      : side === "In" && candidate === 0 ? " · Beginning of video" : "");
    state.toggleAttribute("data-refused", message !== undefined);
    mark(document, script, words[candidate]);
  };
  const stop = () => { if (abort.signal.aborted) return; abort.abort(); bar.remove(); mark(document, script, null); done(); };
  const submit = target => {
    const refusal = target ? choose(target) : null;
    if (refusal === null) show("Choose a different current spoken word.");
    else if (typeof refusal === "string") show(refusal);
    else stop();
  };
  const accept = () => {
    const word = words[candidate], row = word && basis.activeDraft.blocks.find(block => block.id === word.rowId);
    submit(row && { rowId: row.id, text: row.text, selection: { start: word.token.startOffset, end: word.token.startOffset } });
  };
  listen(cancelButton, "click", stop);
  listen(setButton, "click", accept);
  listen(script, "pointerdown", event => {
    if (event.button !== 0 || !event.target?.closest?.("[data-prose]")) return;
    const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
    if (!range) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const target = readSelection(script, { rangeCount: 1, isCollapsed: true, getRangeAt: () => range }, { caret: true })?.target;
    const hit = target && words.findIndex(({ rowId, token }) => rowId === target.rowId &&
      token.startOffset <= target.selection.start && target.selection.start <= token.endOffset);
    if (hit >= 0) candidate = hit;
    submit(target);
  });
  listen(document, "keydown", event => {
    if (event.isComposing) return;
    const act = { Escape: stop, ArrowLeft: () => { candidate = Math.max(0, candidate - 1); show(); },
      ArrowRight: () => { candidate = Math.min(words.length - 1, candidate + 1); show(); },
      Enter: () => (event.target === cancelButton ? stop : accept)() }[event.key];
    if (!act || !(bar.contains(event.target) || script.contains(event.target) || event.key === "Escape")) return;
    event.preventDefault(); event.stopImmediatePropagation();
    act();
  });
  script.before(bar);
  // The panel floats over the script's right side; its buttons must stay reachable.
  const room = beside && beside.getBoundingClientRect().left - bar.getBoundingClientRect().left - 8;
  if (room > 0 && room < bar.offsetWidth) bar.style.maxWidth = room + "px";
  show();
  bar.focus({ preventScroll: true });
  return stop;
}
