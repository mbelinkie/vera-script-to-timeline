import { insertCard } from "./z20-card-order.js";
import { z32Rows } from "./z32-card-model.js";
import { createZ32Card, paintStillPicture } from "./z32-card-renderer.js";
import { stillPicturePath } from "./clip-pictures.js";
import { pagePayload, mountPageCapture } from "./z32-page-capture.js";
import { mountReselectHover } from "./z51-reselect-hover.js";

export function mountZ32Cards(root, savedDocument, viewport, role, writable = role === "producer" || role === "editor", edits, frame, pictures) {
  const rows = z32Rows(savedDocument);
  const expected = new Map(rows.map(row => [row.id, row]));
  if (root.id !== "z20-script" || root.querySelector("[data-z32-occurrence]")) {
    throw Error("Invalid or already populated Z32 root");
  }
  const seen = new Set(), joined = new Map();
  for (const block of root.children) {
    const id = block.getAttribute("data-z20-block");
    if (!id || seen.has(id)) throw Error("Invalid or duplicate Z20 block identity");
    seen.add(id);
    const type = block.getAttribute("data-z20-row-kind");
    const eligible = block.getAttribute("data-z20-kind") === "row" &&
      ["narration", "visual_only"].includes(type);
    if (!eligible && !expected.has(id)) continue;
    const row = expected.get(id);
    const cells = side => [...block.children].filter(node => node.getAttribute("data-z20-mount") === side);
    const lefts = cells("left"), rights = cells("right");
    if (!eligible || !row || row.type !== type || block.getAttribute("data-rowband") !== id ||
        lefts.length !== 1 || lefts[0].getAttribute("data-leftcell") !== id ||
        rights.length !== 1 || rights[0].getAttribute("data-rowid") !== id) {
      throw Error("Invalid Z32 row slot: " + id);
    }
    const right = rights[0];
    const strips = [...right.children].filter(node => node.hasAttribute("data-rowstrip"));
    if (strips.length !== 1 || strips[0].getAttribute("data-rowstrip") !== id) {
      throw Error("Invalid Z32 row strip: " + id);
    }
    joined.set(id, right);
  }
  if (joined.size !== expected.size) throw Error("Missing Z32 row slot");

  // Construct every root off-DOM first, then publish only our owned children.
  const mounts = rows.flatMap(row => row.cards.map(card => {
    const element = createZ32Card(root.ownerDocument, card, viewport, role, writable ? edits : null, savedDocument);
    return { right: joined.get(row.id), card, element, credit: element.querySelector(".z32-still-credit") };
  }));
  const hover = mountReselectHover(root, savedDocument, mounts.map(({ element, card }) => ({
    element, rowId: card.rowId, slotId: card.occurrenceId, kind: "still image",
  })), viewport, writable && (role === "producer" || role === "editor"));
  const pageDisposers = [];
  const dispose = () => {
    for (const disposePage of pageDisposers) disposePage();
    hover.dispose();
    for (const { element, credit } of mounts) {
      credit?.remove();
      element.remove();
    }
  };
  try {
    for (const { right, card, element, credit } of mounts) {
      insertCard(right, savedDocument, "z32", card.occurrenceId, element);
      if (credit) {
        // Keep the editing control beside its own still, out of the card's layout and drag ghost.
        const anchor = "--z32-still-credit-" + card.occurrenceId;
        element.style.setProperty("anchor-name", anchor);
        credit.style.setProperty("position-anchor", anchor);
        credit.remove();
        right.insertBefore(credit, element.nextElementSibling);
      }
      if (card.quotePictureRevision && pictures?.loadQuotePicture) {
        const path = `/authoring/research/${savedDocument.projectId}/quote-pictures/${card.payloadId}?revision=${card.quotePictureRevision}`;
        void pictures.loadQuotePicture(path).then(async url => {
          // A live redraw can precede materialization of the exact revision.
          // The picture route only exposes the revision from the saved head.
          if (!url && element.isConnected && (!edits?.live || await edits.settledHead())) {
            if (element.isConnected) url = await pictures.loadQuotePicture(path);
          }
          const tile = element.querySelector("[data-view-thumbnail]");
          if (!url || !element.isConnected || !tile) return;
          const image = element.ownerDocument.createElement("img");
          image.alt = "";
          image.src = url;
          image.className = "z32-quote-picture";
          tile.replaceChildren(image);
          tile.setAttribute("data-view-thumbnail", "frame");
          element.setAttribute("data-z32-media", "ready");
        });
      }
      const stillPath = card.stillPin && stillPicturePath(savedDocument.projectId, card.stillPin);
      if (stillPath && pictures?.loadStillPicture) {
        void pictures.loadStillPicture(stillPath).then(url => paintStillPicture(element, url));
      }
      const payload = pagePayload(savedDocument, card);
      if (payload && (payload.source.kind !== "unresolved_visual" || writable))
        pageDisposers.push(mountPageCapture(element, payload, writable ? edits ?? null : null, card, frame));
    }
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    dispose,
    resize(next) {
      if (!["1280x800", "1024x768"].includes(next)) throw Error("Unsupported Z32 viewport");
      // Captured tree and binding schemas are identical across both sizes.
      for (const { element } of mounts) element.setAttribute("data-df-variant", next);
      hover.resize(next);
    },
  };
}
