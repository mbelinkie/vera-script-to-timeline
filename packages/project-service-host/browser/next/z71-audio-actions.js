import { bindResearchCapture } from "./z44-research-capture.js";
import { audioChoice, audioPlacementTarget } from "./z71-audio-placement.js";
import { readSelection } from "./z51-selection-toolbar.js";
import { ownedLibraryCard } from "./z41-library-footage.js";
import { appendImportMark, audioMarks } from "./library-import-mark.js";
import { importMark } from "./library-import-provenance.js";

// S17 r11's Library item: "Audio file · Research · 1 min 0 s".
function lengthText(ms) {
  const seconds = Math.round(ms / 1000);
  return !(ms > 0) ? null : seconds >= 60 ? Math.floor(seconds / 60) + " min " + (seconds % 60) + " s" : seconds + " s";
}

// Someone who can't edit still sees the project's sounds, without a way to place them.
export function mountAudioActions(ctx) {
  const reader = !ctx.edits?.writable;
  const { document, frame, edits, savedProject } = ctx;
  const root = reader ? null : ctx.requireSlot("z20Root");
  const list = ctx.slots.get("libraryFootage");
  const abort = new AbortController(), options = { signal: abort.signal };
  const buttons = new Map(), stashButtons = new Set();
  const status = document.createElement("div");
  status.setAttribute("role", "status");
  status.setAttribute("data-z71-placement-status", "");
  let section, pending = false;
  const current = () => !abort.signal.aborted && (reader || edits.writable);
  const remember = () => {
    const raw = readSelection(root, document.getSelection(), { caret: true })?.target;
    return audioPlacementTarget(edits.state()?.document, raw);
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
      if (!choice || !raw) {
        status.textContent = "Select words in the script first.";
        parent.after(status);
        return;
      }
      const snapshot = await edits.captureSelection(raw);
      if (!current() || pending) return;
      if (!snapshot) {
        if (choice.kind === "clip") {
          status.textContent = "The selected words changed. Choose the words again.";
          parent.after(status);
        }
        return;
      }
      const clip = choice.kind === "clip" || !!choice.item?.source?.researchClipAudio;
      // Only a logged clip asks, and only about the right to use it. A sound over narration is the writer's call.
      const confirmed = clip && document.defaultView.confirm("Use this logged clip’s sound only? Confirm you have the rights to use it. Picture and narration don’t change.");
      if (clip && !confirmed) return;
      pending = true;
      b.disabled = true;
      status.textContent = "Preparing audio…";
      parent.after(status);
      try {
        const result = await edits.placeAudio(choice, snapshot, confirmed);
        if (current()) {
          if (result?.superseded) status.remove();
          else status.textContent = result?.ok === true ? "Audio placed." : result?.message || "Audio placement refused.";
        }
      } finally {
        pending = false;
        if (current()) b.disabled = false;
      }
    }, options);
    parent.append(b);
    buttons.set(parent, b);
    return b;
  }
  function stashButton(parent, label, source) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.setAttribute("data-z44-capture-audio", "");
    bindResearchCapture(b, edits, source, current);
    parent.append(b);
    stashButtons.add(b);
  }
  function stashVisualButton(node, itemId) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = "Place on selected words";
    b.setAttribute("data-z44-place-research", "");
    let captured = null;
    b.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      captured = readSelection(root, document.getSelection())?.target;
      event.preventDefault(); event.stopPropagation();
    }, options);
    b.addEventListener("pointercancel", () => { captured = null; }, options);
    b.addEventListener("blur", () => { captured = null; }, options);
    b.addEventListener("click", async event => {
      event.preventDefault(); event.stopPropagation();
      // A keyboard activation must never reuse a selection left by an
      // abandoned pointer gesture. A new pointer press captures afresh.
      const raw = (event.detail === 0 ? null : captured) ?? readSelection(root, document.getSelection())?.target;
      captured = null;
      if (b.disabled || !b.isConnected || !current()) return;
      const item = edits.state()?.document.stashResearchItems?.find(entry => entry.id === itemId);
      if (!item || !["quote", "still"].includes(item.kind) || !raw) {
        status.textContent = "Select words in the script first."; node.after(status); return;
      }
      b.disabled = true;
      try {
        const target = await edits.captureSelection(raw);
        if (!target || !b.isConnected || !current()) return;
        await edits.placeStashedResearch(item, target, { current: () => b.isConnected && current() });
      } finally { if (b.isConnected && current()) b.disabled = false; }
    }, options);
    node.append(b); buttons.set(node, b);
  }
  function refresh() {
    if (!current()) return;
    for (const node of frame.querySelectorAll("[data-z41-card]")) {
      const card = ownedLibraryCard(node);
      if (buttons.has(node) || !card || card.form || card.startMs === null) continue;
      button(node, "Place audio only", () => ({ kind: "clip", researchProjectId: card.projectId,
        clipId: card.clipId, clipVersion: card.clipVersion }));
      stashButton(node, "Add audio only to Stash", () => ownedLibraryCard(node) === card
        ? { kind: "clip", researchProjectId: card.projectId, clipId: card.clipId, clipVersion: card.clipVersion } : null);
    }
    for (const node of frame.querySelectorAll('[data-z44-research-kind="audio"]')) {
      if (buttons.has(node)) continue;
      button(node, "Place on selected words", () => {
        const item = edits.state()?.document.stashResearchItems?.find(i => i.id === node.getAttribute("data-z44-research-id"));
        return item && { kind: "stash", item };
      });
    }
    for (const node of frame.querySelectorAll('[data-z44-research-kind="quote"], [data-z44-research-kind="still"]')) {
      if (!buttons.has(node)) stashVisualButton(node, node.getAttribute("data-z44-research-id"));
    }
    for (const [node] of buttons) if (!node.isConnected) buttons.delete(node);
    for (const b of stashButtons) if (!b.isConnected) stashButtons.delete(b);
  }
  const observer = reader ? null : new MutationObserver(refresh);
  observer?.observe(frame, { childList: true, subtree: true });
  if (!reader) refresh();

  // Audio verification is independent of footage readiness. Never delay the
  // editor mount while a Research media catalog is being read.
  if (list && savedProject.libraryFootage?.status === "available") {
    const projectId = savedProject.libraryFootage.projectId;
    const base = "/authoring/research/" + savedProject.project.projectId + "/projects/" + projectId + "/audio";
    void (async () => {
      try {
        let offset = 0;
        const note = document.createElement("p");
        note.textContent = reader ? "Audio files." : "Audio files. Place on selected words adds a ♪ cue; timing is set in Trim and timing.";
        const seen = new Set();
        while (offset !== null && current() && !seen.has(offset)) {
          seen.add(offset);
          const response = await fetch(base + "?offset=" + offset, { credentials: "same-origin", cache: "no-store",
            redirect: "error", headers: savedProject.requestHeaders, signal: abort.signal });
          // An unread refusal holds one of the browser's few connections open.
          if (!response.ok || !current()) { await response.body?.cancel(); return; }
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
            item.setAttribute("data-z71-audio-item", choice.title || "Audio");
            const mark = importMark(entry.importProvenance, entry.importedByName, projectId, choice.itemId);
            audioMarks.set(item, mark);
            const title = document.createElement("span");
            title.textContent = choice.title || "Audio";
            const about = document.createElement("span");
            about.textContent = ["Audio file", mark ? null : "Research", lengthText(entry.selection.endMs - entry.selection.startMs)].filter(Boolean).join(" · ");
            item.append(title, about);
            if (mark) appendImportMark(document, item, mark);
            if (!reader) {
              button(item, "Place on selected words", () => choice)
                .setAttribute("aria-label", "Place " + (choice.title || "audio") + " on selected words");
              stashButton(item, "Add audio to Stash", () => choice);
            }
            section.append(item, note);
          }
          // The Library filters these with everything else.
          section?.dispatchEvent(new CustomEvent("vera:library-audio", { bubbles: true }));
          offset = Number.isSafeInteger(page.nextOffset) && page.nextOffset > offset ? page.nextOffset : null;
        }
      } catch { /* No actionable item from an unavailable catalog. */ }
    })();
  }
  ctx.defer(() => {
    abort.abort(); observer?.disconnect();
    for (const b of buttons.values()) b.remove();
    for (const b of stashButtons) b.remove();
    section?.remove(); status.remove();
  });
}
