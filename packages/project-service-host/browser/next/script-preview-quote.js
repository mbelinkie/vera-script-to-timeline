// The built-in EV24 graphic, not a project's imported title template.
import { graphicPartProgress, quotePanelProgress } from "../../../contracts/browser/graphic-background-effect.js";
import { citationParts } from "./z42-quote-model.js";

export const QUOTE_SIZES = Object.freeze([70, 58, 50]);
export const isBuiltInQuote = item => item.kind === "quote_box" && !item.card && item.templateProjectRevisionId === undefined;
export function quoteWords(item) {
  const speaker = [item.speaker, item.speakerTitle].map(text => text.trim()).filter(Boolean).join(", ");
  let quote = item.quote;
  if (speaker && quote.trim()) {
    quote = quote.trim();
    // Strip outer pairs (including straight or typographic quotes), not internal quotation marks.
    while (/^["“”'‘’].*["“”'‘’]$/su.test(quote)) quote = quote.slice(1, -1).trim();
    quote = `“${quote}”`;
  }
  return { quote, speaker, citation: citationParts(item.citation, item.italicSpan) };
}

export function quoteProgress(frame, { startFrame, endFrame }) {
  const t = frame - startFrame, u = endFrame - 1 - frame;
  const part = (start, length, outStart, outLength) => graphicPartProgress(t, u, start, length, outStart, outLength);
  return { border: part(0, 12, 0, 10), panel: quotePanelProgress(t, u), quote: part(5, 10, 3, 7),
    rule: part(8, 9, 4, 6), name: part(9, 8, 4, 6), citation: part(10, 8, 5, 6) };
}

export function createEv24Quote(document, make, item) {
  const { quote, speaker, citation } = quoteWords(item);
  const box = make("div", "preview-ev24-quote");
  box.append(make("div", "preview-ev24-panel"));
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("preview-ev24-border");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("pathLength", "1");
  svg.append(path);
  box.append(svg);
  if (quote.trim()) box.append(make("p", "preview-ev24-words preview-long", quote));
  if (speaker) {
    const attribution = make("div", "preview-ev24-attribution");
    attribution.append(make("div", "preview-ev24-rule"), make("p", "preview-speaker preview-long", speaker));
    box.append(attribution);
  }
  if (item.citation.trim()) {
    const line = make("p", "preview-citation preview-long");
    line.append(citation.before, make("i", "", citation.italic), citation.after);
    box.append(line);
  }
  return box;
}

// Recalculate after fitting and resizing; SVG coordinates are CSS pixels, with the stroke inside the box.
export function sizeQuoteBorder(box) {
  const { width, height } = box.getBoundingClientRect();
  const inset = width * 7 / 1600;
  box.querySelector("path").setAttribute("d", `M ${inset} ${inset} V ${height - inset} H ${width - inset} V ${inset} Z`);
}

export function animateQuote(box, item, frame) {
  const progress = quoteProgress(frame, item);
  for (const [part, value] of Object.entries(progress)) box.style.setProperty(`--ev24-${part}`, value);
  // A full dash still has butt ends at the top-left. A solid closed path joins that corner.
  box.style.setProperty("--ev24-border-dash", progress.border === 1 ? "none" : `${progress.border} 1`);
}
