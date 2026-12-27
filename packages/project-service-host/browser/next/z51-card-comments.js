import { cardPayloadIdentity, cardAnchorFor, cardAnchorPayload, cardCommentEvidence, cardCommentThreads } from "./z45-comments-model.js";

export function renderedCardAnchor(document, node) {
  const rowId = node.closest("[data-rowid]")?.getAttribute("data-rowid");
  const occurrence = node.getAttribute("data-z31-placement") ?? node.getAttribute("data-z32-occurrence") ?? node.getAttribute("data-z33-card") ?? node.getAttribute("data-z30-comment-slot");
  const payload = node.getAttribute("data-z31-payload") ?? node.getAttribute("data-z32-payload") ?? node.getAttribute("data-z33-payload") ?? node.getAttribute("data-z30-comment-payload");
  const anchor = cardAnchorFor(document, rowId, occurrence, payload);
  if (!anchor || node.hasAttribute("data-card-comment-id") && node.getAttribute("data-card-comment-id") !== anchor.cardId) return null;
  return anchor;
}

export function mountCardComments({root, frame, saved}) {
  if (!saved().commentAccount?.active) return () => {};
  const document = root.ownerDocument;
  const entries = [...root.querySelectorAll("[data-card-comment-id], [data-z33-card]")].flatMap(node => {
    const anchor = renderedCardAnchor(saved().head.document, node);
    if (!anchor) return [];
    const header = node.querySelector('[data-df-node="0.0"]') ?? (node.hasAttribute("data-z73-row") ? node.firstElementChild : null);
    if (!header) return [];
    return [{node, header, anchor, payloadId: cardPayloadIdentity(cardAnchorPayload(saved().head.document, anchor)),
      marker: node.querySelector("[data-cmt-marker]"), ids: []}];
  });
  // A card's header ends in an empty spacer and, for a writer, the ⋯. A chip goes before
  // the spacer, and before the approximate-times note, which sits in the spacer's own room.
  const insertChip = ({header}, chip) => {
    const spacer = header.querySelector("[data-vmore]")?.previousElementSibling ?? header.lastElementChild;
    const note = spacer?.previousElementSibling;
    header.insertBefore(chip, note?.hasAttribute("data-approximate-times") ? note : spacer);
    return chip;
  };
  const makeMarker = entry => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-cmt-marker", entry.anchor.cardId);
    button.setAttribute("data-z51-card-comment-chip", "");
    return insertChip(entry, button);
  };
  const current = entry => root.contains(entry.node) &&
    cardPayloadIdentity(cardAnchorPayload(saved().head.document, entry.anchor)) === entry.payloadId;
  const refresh = () => {
    const page = saved();
    const latest = cardCommentEvidence(page.commentDiscussions?.view, page.head);
    const initial = page.cardCommentEvidence;
    const evidence = latest && (!initial || latest.commentRevision >= initial.commentRevision) ? latest : initial;
    for (const entry of entries) {
      entry.ids = current(entry) ? cardCommentThreads(evidence, page.head, entry.anchor) : [];
      const open = page.commentOpen;
      const view = page.commentDiscussions?.view;
      const thread = view?.documentRevision === page.head.revision ? view.threads?.find(item => item.id === open?.threadId) : null;
      const anchor = open?.anchor ?? (thread?.attachment?.status === "attached" ? thread.attachment.anchor : null);
      const active = current(entry) && anchor?.kind === "card" &&
        anchor.blockId === entry.anchor.blockId && anchor.cardId === entry.anchor.cardId;
      entry.node.toggleAttribute("data-z51-comment-open", active);
      if (active && open?.anchor && !entry.newMarker) {
        entry.newMarker = document.createElement("span");
        entry.newMarker.setAttribute("data-z51-card-comment-chip", "");
        entry.newMarker.setAttribute("data-z51-new-comment", "");
        entry.newMarker.textContent = "❝ New ✎";
        insertChip(entry, entry.newMarker);
      }
      if (entry.newMarker) entry.newMarker.toggleAttribute("data-z51-comment-hidden", !(active && open?.anchor));
      const count = entry.ids.length;
      if (count && !entry.marker) entry.marker = makeMarker(entry);
      if (entry.marker) {
        entry.marker.toggleAttribute("data-z51-comment-hidden", !count);
        if (count) {
          entry.marker.removeAttribute("data-z31-unwired");
          entry.marker.removeAttribute("data-z32-unwired");
          entry.marker.setAttribute("data-cmt-marker", entry.anchor.cardId);
          const title = cardAnchorPayload(page.head.document, entry.anchor)?.displayName?.trim();
          const suffix = ". " + count + (count === 1 ? " comment." : " comments.") + " Opens in the Comments sidebar.";
          if (!entry.marker.getAttribute("aria-label")?.endsWith(suffix))
            entry.marker.setAttribute("aria-label", "Visual" + (title ? " · " + title : "") + suffix);
          const label = "❝ " + count;
          if (entry.marker.textContent.trim() !== label) entry.marker.textContent = label;
        }
      }
    }
  };
  const click = event => {
    const control = event.target.closest?.("[data-cmt-marker]");
    const entry = entries.find(item => item.marker === control);
    if (!entry || !control || !current(entry) || control.hasAttribute("data-z51-comment-hidden")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    refresh();
    const page = saved();
    if (entry.ids.length && page.commentAccount?.active) {
      page.openCommentThread?.(entry.ids[0], {cardAnchor: entry.anchor});
    }
  };
  root.addEventListener("click", click, true);
  frame.addEventListener("vera-comments-changed", refresh);
  frame.addEventListener("vera-comment-opened", refresh);
  refresh();
  return () => {
    root.removeEventListener("click", click, true);
    frame.removeEventListener("vera-comments-changed", refresh);
    frame.removeEventListener("vera-comment-opened", refresh);
  };
}
