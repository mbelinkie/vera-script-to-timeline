import { narrationRuns, savedNarrationRows } from "./narration-data.js";
import * as defaultTemplate from "./z21-prose-default.generated.js";
import * as smallTemplate from "./z21-prose-text-small.generated.js";
import * as thumbsOffTemplate from "./z21-prose-thumbs-off.generated.js";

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

export function renderNarration(mount, savedDocument, viewport, template = defaultTemplate) {
  const document = mount.ownerDocument;
  const fragment = document.createDocumentFragment();
  for (const row of savedNarrationRows(savedDocument)) {
    const paragraph = template.instantiate(document, viewport, {
      "0:aria-multiline": "true",
      "0:aria-label": row.type === "direction" || row.plainDirection ? "Stage direction" : "Narration",
      "0:data-prose": row.id,
    }, { shallow: true });
    paragraph.setAttribute("aria-readonly", "true");
    let previousKind, wrapper;
    for (const run of narrationRuns(row)) {
      const [chunkPath, wrapperPath, wordPath] = paths[run.kind];
      if (run.kind !== previousKind) {
        const chunk = template.instantiate(document, viewport, {}, { path: chunkPath, shallow: true });
        wrapper = template.instantiate(document, viewport, {}, { path: wrapperPath, shallow: true });
        chunk.append(wrapper);
        paragraph.append(chunk);
        previousKind = run.kind;
      }
      if (run.tokenId) {
        wrapper.append(template.instantiate(document, viewport, {
          [wordPath + ":data-w"]: run.tokenId,
          [wordPath + ".0.0:text"]: run.text,
        }, { path: wordPath }));
      } else {
        // Gaps and tokenless directions are literal text, not invented words.
        const leaf = template.instantiate(document, viewport, {}, { path: wordPath + ".0", shallow: true });
        leaf.append(document.createTextNode(run.text));
        wrapper.append(leaf);
      }
    }
    fragment.append(paragraph);
  }
  mount.replaceChildren(fragment);
}
