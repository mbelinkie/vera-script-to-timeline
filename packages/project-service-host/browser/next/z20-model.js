const rowTypes = new Set(["narration", "direction", "note_draft", "visual_only"]);

export function z20Blocks(document) {
  const result = [];
  const seen = new Set();
  let sectionId = null;
  for (const block of document.activeDraft.blocks) {
    if (!block || (block.type !== "section" && !rowTypes.has(block.type))) continue;
    if (typeof block.id !== "string" || !block.id || seen.has(block.id)) {
      throw new Error("Invalid or duplicate active block identity");
    }
    seen.add(block.id);
    if (block.type === "section") {
      sectionId = block.id;
      result.push({ kind: "heading", id: block.id, title: block.title || "Untitled section" });
    } else {
      const fallback = block.type === "direction" ? "Empty direction" :
        block.type === "note_draft" ? "Empty draft note" : "Empty narration";
      const clean = typeof block.text === "string" ? block.text.trim().replace(/\s+/gu, " ") : "";
      const label = block.type === "visual_only" ? "Visual-only row" :
        clean.length > 96 ? clean.slice(0, 93) + "…" : clean || fallback;
      result.push({ kind: "row", id: block.id, type: block.type, sectionId, label });
    }
  }
  return result;
}
