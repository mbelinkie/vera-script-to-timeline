import { audioChoice } from "./z71-audio-placement.js";
import { readSelection } from "./z51-selection-toolbar.js";
import { ownedLibraryCard } from "./z41-library-footage.js";

const labels = { effects: "Sound effect", music: "Music", ambience: "Ambience", dialogue: "Speech" };

export function mountAudioActions(ctx) {
  if (!ctx.edits?.writable) return;
  const { document, frame, edits, savedProject } = ctx;
  const root = ctx.requireSlot("z20Root");
  const list = ctx.slots.get("libraryFootage");
  const abort = new AbortController(), options = { signal: abort.signal };
  const buttons = new Map();
  const status = document.createElement("div");
  status.setAttribute("role", "status");
  status.setAttribute("data-z71-placement-status", "");
  let section, pending = false;
  const current = () => !abort.signal.aborted && edits.writable;
  const remember = () => {
    const raw = readSelection(root, document.getSelection(), { caret: true })?.target;
    if (!raw) return null;
    if (raw.selection.start !== raw.selection.end) return raw;
    const row = edits.state()?.document.activeDraft.blocks.find(b => b.id === raw.rowId);
    const token = row?.tokens?.find(t => t.spoken !== false && t.startOffset <= raw.selection.start && t.endOffset > raw.selection.start);
    return token && { ...raw, selection: { start: token.startOffset, end: token.endOffset }, point: true };
  };
  function button(parent, text, source) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.setAttribute("data-z71-place-audio", "");
    let captured = null;
    b.addEventListener("pointerdown", e => {
      if (e.button !== 0) return;
      captured = remember();
      e.preventDefault();
      e.stopPropagation();
    }, options);
    b.addEventListener("click", async e => {
      e.preventDefault(); e.stopPropagation();
      const raw = captured ?? remember();
      captured = null;
      if (!current() || pending) return;
      const choice = source();
      const role = choice?.role ?? choice?.item?.role ?? "dialogue";
      if (!choice || !raw || raw.point && ["ambience", "dialogue"].includes(role)) {
        status.textContent = "Select current spoken words in the script first.";
        parent.after(status);
        return;
      }
      const snapshot = await edits.captureSelection(raw);
      if (!current() || !snapshot || pending) return;
      const clip = choice.kind === "clip" || !!choice.item?.source?.researchClipAudio;
      const confirmed = (clip || role === "dialogue") ? document.defaultView.confirm(clip
        ? "Use the logged clip as audio only, overlapping narration? I have permission to use this audio."
        : "Place speech over the selected narration?") : false;
      if ((clip || role === "dialogue") && !confirmed) return;
      pending = true;
      b.disabled = true;
      status.textContent = "Preparing audio…";
      parent.after(status);
      try {
        const result = await edits.placeAudio(choice, snapshot, confirmed);
        if (current()) status.textContent = result.ok ? "Audio placed." : result.message || "Audio placement refused.";
      } finally {
        pending = false;
        if (current()) b.disabled = false;
      }
    }, options);
    parent.append(b);
    buttons.set(parent, b);
  }
  function refresh() {
    if (!current()) return;
    for (const node of frame.querySelectorAll("[data-z41-card]")) {
      const card = ownedLibraryCard(node);
      if (buttons.has(node) || !card || card.startMs === null) continue;
      button(node, "Place audio only", () => ({ kind: "clip", researchProjectId: card.projectId,
        clipId: card.clipId, clipVersion: card.clipVersion }));
    }
    for (const node of frame.querySelectorAll('[data-z44-research-kind="audio"]')) {
      if (buttons.has(node)) continue;
      button(node, "Place audio", () => {
        const item = edits.state()?.document.stashResearchItems?.find(i => i.id === node.getAttribute("data-z44-research-id"));
        return item && { kind: "stash", item };
      });
    }
    for (const [node] of buttons) if (!node.isConnected) buttons.delete(node);
  }
  const observer = new MutationObserver(refresh);
  observer.observe(frame, { childList: true, subtree: true });
  refresh();

  // Audio verification is independent of footage readiness. Never delay the
  // editor mount while a Research media catalog is being read.
  if (list && savedProject.libraryFootage?.status === "available") {
    const projectId = savedProject.libraryFootage.projectId;
    const base = "/authoring/research/" + savedProject.project.projectId + "/projects/" + projectId + "/audio";
    void (async () => {
      try {
        let offset = 0;
        const seen = new Set();
        while (offset !== null && current() && !seen.has(offset)) {
          seen.add(offset);
          const response = await fetch(base + "?offset=" + offset, { credentials: "same-origin", cache: "no-store",
            redirect: "error", headers: savedProject.requestHeaders, signal: abort.signal });
          if (!response.ok || !current()) return;
          const page = await response.json();
          if (!current() || !Array.isArray(page.audio)) return;
          for (const entry of page.audio) {
            const choice = audioChoice(entry, projectId);
            if (!choice) continue;
            if (!section) {
              section = document.createElement("section");
              section.setAttribute("data-z71-library-audio", "");
              const title = document.createElement("h3");
              title.textContent = "Audio";
              section.append(title);
              list.before(section);
            }
            const item = document.createElement("div");
            const title = document.createElement("span");
            title.textContent = (choice.title || "Audio") + " · " + (choice.unassigned ? "Unassigned" : labels[choice.role]);
            item.append(title);
            button(item, "Place " + (choice.title || "audio"), () => choice);
            section.append(item);
          }
          offset = Number.isSafeInteger(page.nextOffset) && page.nextOffset > offset ? page.nextOffset : null;
        }
      } catch { /* No actionable item from an unavailable catalog. */ }
    })();
  }
  ctx.defer(() => {
    abort.abort(); observer.disconnect();
    for (const b of buttons.values()) b.remove();
    section?.remove(); status.remove();
  });
}
