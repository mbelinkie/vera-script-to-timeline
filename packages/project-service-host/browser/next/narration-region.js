import { narrationRuns } from "./narration-data.js";
import * as defaultTemplate from "./z21-prose-default.generated.js";
import * as smallTemplate from "./z21-prose-text-small.generated.js";
import * as thumbsOffTemplate from "./z21-prose-thumbs-off.generated.js";

// Lifted template paths: [chunk, word wrapper, word]. The word's text span is word + ".0".
const paths = {
  direction: ["0.0", "0.0.0", "0.0.0.0"],
  "on-camera": ["0.0", "0.0.1", "0.0.1.0"],
  narration: ["0.1", "0.1.1", "0.1.1.0"],
};

export function narrationTemplate(query) {
  if (query.get("text") === "small") return smallTemplate;
  if (query.get("thumbs") === "0") return thumbsOffTemplate;
  return defaultTemplate;
}

/**
 * r36 builds the prose as chunks (one per visual segment), each holding words, and
 * every word carries its trailing space in its own style. Here: a word is a saved
 * token plus the gap after it; a plain gap takes its word's style, while bracket
 * text stays a direction. A chunk changes only when camera coverage changes, so a
 * direction stays inside its chunk. Text before the first word opens the first word.
 * Every token keeps its own `[data-w]`, which annotations and connectors look up.
 */
function narrationWords(runs) {
  const words = [];
  let lead = [];
  for (const run of runs) {
    if (run.tokenId) {
      words.push({ kind: run.kind, token: run, parts: [...lead.map(gap => ({ ...gap, style: gap.kind === "direction" ? "direction" : run.kind })), run] });
      lead = [];
    } else if (words.length) {
      const word = words.at(-1);
      word.parts.push({ ...run, style: run.kind === "direction" ? "direction" : word.kind });
    } else {
      lead.push(run);
    }
  }
  if (lead.length) words.push({ kind: lead[0].kind, parts: lead.map(gap => ({ ...gap, style: gap.kind })) });
  return words;
}

export function createNarrationRow(document, row, viewport, template = defaultTemplate, options = {}) {
  const direction = row.type === "direction" || row.plainDirection;
  // DF-50: a writable session types into active ordinary narration rows (r36 proseAria
  // "…, editable: "); edit_narration_text refuses plain-direction and inactive rows.
  const editable = !!options.editable && !options.viewer && row.type === "narration" &&
    row.state === "active" && row.plainDirection !== true;
  const kind = (direction ? "Stage direction" : "Narration") + (editable ? ", editable" : "");
  const paragraph = template.instantiate(document, viewport, {
    "0:aria-multiline": "true",
    "0:aria-label": options.name ? kind + ": " + options.name : kind,
    "0:data-prose": row.id,
  }, { shallow: true });
  if (options.viewer) {
    // r36's Viewer prose is a plain paragraph: no textbox role or label.
    for (const attribute of ["role", "aria-label", "aria-multiline"]) paragraph.removeAttribute(attribute);
  } else if (editable) {
    paragraph.setAttribute("contenteditable", "true");
  } else {
    paragraph.setAttribute("aria-readonly", "true");
  }
  const part = (path, values) => template.instantiate(document, viewport, values, { path, shallow: true });
  let chunk, chunkKind;
  for (const word of narrationWords(options.runs ?? narrationRuns(row))) {
    const segment = word.kind === "direction" ? chunkKind ?? "direction" : word.kind;
    if (!chunk || segment !== chunkKind) {
      chunk = part(paths[segment][0], {});
      paragraph.append(chunk);
      chunkKind = segment;
    }
    const wrapper = part(paths[word.kind][1], {});
    chunk.append(wrapper);
    for (const run of word.parts) {
      if (run === word.token) {
        const wordPath = paths[run.kind][2];
        wrapper.append(template.instantiate(document, viewport, {
          [wordPath + ":data-w"]: run.tokenId,
          [wordPath + ".0.0:text"]: run.text,
        }, { path: wordPath }));
      } else {
        // Gaps and tokenless directions are literal saved text, not invented words.
        const leaf = part(paths[run.style][2] + ".0", {});
        leaf.append(document.createTextNode(run.text));
        wrapper.append(leaf);
      }
    }
  }
  return paragraph;
}
