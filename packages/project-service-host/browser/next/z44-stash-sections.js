// #2268, S03 r36 decision 109. These commands change organization, not material.
// The writer separately compares the entire captured Stash and owns persistence/Undo.
import { projectZ44 } from "./z44-stash-model.js";
import { sectionTitle } from "./z20-section-controls.js";

export function stashSection(model, id) {
  const section = projectZ44(model)?.sections.find(item => item.id === id && id !== null);
  if (!section) throw Error("The Stash section is no longer available.");
  return section;
}

export function stashSectionCommand(model, intent, makeId = () => crypto.randomUUID()) {
  if (intent.kind === "create") {
    const title = intent.title.trim();
    if (!title) return null;
    if (!projectZ44(model)) throw Error("The saved Stash is unavailable.");
    return { kind: "create_stash_section", sectionId: makeId(), title };
  }
  const section = stashSection(model, intent.sectionId);
  if (intent.kind === "rename") {
    const title = sectionTitle(intent.title, section.title);
    return title === null ? null : { kind: "rename_stash_section", sectionId: section.id, title };
  }
  if (intent.kind !== "delete") throw Error("Unknown Stash section action.");
  if (section.count > 0 && intent.confirmed !== true)
    throw Error("Confirm moving the section's contents to the top of Stash.");
  return { kind: "delete_stash_section", sectionId: section.id };
}
