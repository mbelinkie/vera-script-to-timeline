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
      marker: node.querySelector("[data-cmt-marker]"), create: null, ids: []}];
  });
  const makeButton = (entry, attribute) => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute(attribute, entry.anchor.cardId);
    button.setAttribute("data-z51-card-comment-chip", "");
    const before = entry.header.querySelector("[data-vmore]")?.previousElementSibling ?? entry.header.lastElementChild;
    entry.header.insertBefore(button, before);
    return button;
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
        const narratedSpacer = entry.node.hasAttribute("data-z31-footage") &&
          entry.node.getAttribute("data-z31-kind") !== "visual_only"
          ? entry.header.querySelector('[data-df-node="0.0.2"]') : null;
        entry.header.insertBefore(entry.newMarker, narratedSpacer ?? entry.header.querySelector("[data-vmore]")?.previousElementSibling ?? entry.header.lastElementChild);
      }
      if (entry.newMarker) entry.newMarker.toggleAttribute("data-z51-comment-hidden", !(active && open?.anchor));
      const count = entry.ids.length;
      if (count && !entry.marker) entry.marker = makeButton(entry, "data-cmt-marker");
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
      // Viewers and temporarily read-only editors get only a comment action,
      // not the mutation menu. A normal writable card already has its menu.
      const row = page.head.document.activeDraft.blocks.find(row => row.id === entry.anchor.blockId);
      const canCreate = current(entry) && row?.state !== "excluded" && page.commentAccount?.canComment === true &&
        !!page.openComment && !entry.node.querySelector("[data-vmore][aria-expanded]:not([aria-disabled=true])");
      if (canCreate && !entry.create) {
        entry.create = makeButton(entry, "data-z51-card-comment-create");
        entry.create.textContent = "Comment";
        entry.create.setAttribute("aria-label", "Comment on this visual");
      }
      entry.create?.toggleAttribute("data-z51-comment-hidden", !canCreate);
    }
  };
  const click = event => {
    const control = event.target.closest?.("[data-cmt-marker], [data-z51-card-comment-create]");
    const entry = entries.find(item => item.marker === control || item.create === control);
    if (!entry || !control || !current(entry) || control.hasAttribute("data-z51-comment-hidden")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    refresh();
    const page = saved();
    if (control === entry.marker && entry.ids.length && page.commentAccount?.active) {
      page.openCommentThread?.(entry.ids[0], {cardAnchor: entry.anchor});
    } else if (control === entry.create && page.commentAccount?.canComment && !control.hasAttribute("data-z51-comment-hidden")) {
      page.openComment?.(entry.anchor);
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
