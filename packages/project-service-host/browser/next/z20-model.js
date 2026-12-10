const rowTypes = new Set(["narration", "direction", "note_draft", "visual_only"]);

// r36 names a row by its words, never by its number (cmOpening, cmUniqueName in
// S03 Integrated Authoring r36). Bracketed directions are not words.
const words = text => String(text ?? "").replace(/\[[^\]]*\]/gu, " ").replace(/\s+/gu, " ").trim()
  .split(" ").filter(Boolean);
const trimEnd = text => text.replace(/[.,;:]+$/u, "");

function opening(tokens) {
  if (!tokens.length) return "New empty row";
  return trimEnd(tokens.slice(0, 5).join(" ")) + (tokens.length > 5 ? "…" : "");
}

// Rows that share five or more opening words are named by where they first differ.
// `others` are the word lists of every other saved row, active or stashed.
export function z20RowName(text, others) {
  const own = words(text);
  if (!own.length) return opening(own);
  let shared = 0;
  for (const other of others) {
    let index = 0;
    while (index < own.length && index < other.length && other[index] === own[index]) index++;
    if (index > shared) shared = index;
  }
  if (shared < 5 || shared >= own.length) return opening(own);
  return trimEnd(own.slice(0, 3).join(" ")) + "… " + trimEnd(own.slice(shared, shared + 5).join(" ")) +
    (own.length > shared + 5 ? "…" : "");
}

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
      result.push({ kind: "heading", id: block.id, title: block.title || "Untitled section",
        menuTitle: block.title || "untitled section" });
    } else {
      const fallback = block.type === "direction" ? "Empty direction" :
        block.type === "note_draft" ? "Empty draft note" : "Empty narration";
      const clean = typeof block.text === "string" ? block.text.trim().replace(/\s+/gu, " ") : "";
      const label = block.type === "visual_only" ? "Visual-only row" :
        clean.length > 96 ? clean.slice(0, 93) + "…" : clean || fallback;
      result.push({ kind: "row", id: block.id, type: block.type, sectionId, label, text: block.text });
    }
  }
  const stashed = (Array.isArray(document.stash) ? document.stash : [])
    .flatMap(bundle => Array.isArray(bundle?.rows) ? bundle.rows : []);
  const pool = [...result.filter(item => item.kind === "row"), ...stashed]
    .map(row => ({ id: row?.id, words: words(row?.text) }));
  for (const item of result) {
    if (item.kind !== "row") continue;
    item.name = z20RowName(item.text, pool.filter(other => other.id !== item.id).map(other => other.words));
    delete item.text;
  }
  return result;
}
