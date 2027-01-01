// Exact, currently rendered identities only. A missing/ambiguous property is
// an offscreen/unavailable destination, not permission to tint the whole row.
import { contributionWordRange } from "./narration-region.js";

const unique = (root, selector, matches) => {
  const nodes = [...(root?.querySelectorAll(selector) ?? [])].filter(matches);
  return nodes.length === 1 ? nodes[0] : null;
};
const by = (root, attr, id) => unique(root, "[" + attr + "]", node => node.getAttribute(attr) === id);
const whole = part => ["entity", "location", "payload"].includes(part);

function card(root, id) {
  const markers = ["data-z32-occurrence", "data-z31-placement", "data-z30-comment-slot", "data-z33-card"];
  return unique(root, markers.map(marker => "[" + marker + "]").join(","),
    node => markers.some(marker => node.getAttribute(marker) === id));
}

export function locateContributionTarget(frame, kind, id, part) {
  if (!part || typeof id !== "string" || !id) return null;
  const script = frame.querySelector("#z20-script");
  const side = frame.querySelector("#next-side-panel");
  if (kind === "comment" && part.collection === "comment") {
    // Message IDs and thread IDs are disjoint destination types. Never
    // substitute the row/comment marker for a missing message.
    return ["create", "reply", "edit"].includes(part.part) ?
      by(side, "data-cmt-msg", id) : by(side, "data-cmt-panel", id);
  }
  if (kind === "stash") {
    if (!whole(part.part)) return null;
    if (part.collection === "row") return by(side, "data-sitem", id);
    if (part.collection === "research_item") return by(side, "data-z44-research-id", id);
    if (part.collection === "group") return by(side, "data-z44-group", id);
    return null;
  }
  if (kind !== "script") return null;
  if (part.collection === "row") {
    const row = by(script, "data-z20-block", id);
    if (!row) return null;
    if (part.interval && part.part.startsWith("word:")) {
      const prose = by(row, "data-prose", id);
      return prose ? contributionWordRange(prose, part.part.slice(5), part.interval) : null;
    }
    if (whole(part.part)) return row;
    if (part.part === "field:title") return by(row, "data-section", id);
    return null;
  }
  if (part.collection === "visual" || part.collection === "overlay") {
    const row = by(script, "data-z20-block", part.location?.parentId);
    const element = card(row, id);
    if (!element) return null;
    if (whole(part.part)) return element;
    if (part.part === "field:payload.displayName") return element.querySelector("[data-z51-renamed-title]");
    // A single selected framing control is exact; do not paint all controls.
    if (part.part === "field:payload.framing") return unique(element, "[data-frame][aria-pressed=true]", () => true);
  }
  return null;
}

export function scrollContributionTarget(target) {
  const node = target?.commonAncestorContainer ?? target;
  const element = node?.nodeType === 1 ? node : node?.parentElement;
  if (!element?.isConnected || !element.getClientRects().length) return false;
  element.scrollIntoView({ block: "center", inline: "nearest" });
  return true;
}
