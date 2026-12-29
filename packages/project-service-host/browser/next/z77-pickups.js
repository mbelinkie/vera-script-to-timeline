import { chosenCount, contextParts, firstWords, passageReasons, readBlocks } from "./z77-pickups-model.js";
import { dayName } from "./z75-recording-model.js";

// #2012: the passages of Pickups only (r3 pictures 4 to 6), drawn again on every answer.
// `held` is what is on the page now. `act` is what the page does: choose(id, on), add(passage, side) and drop(passage, lineId).
const cameras = { on_camera: ["OC", "On camera"], voiceover: ["VO", "Voiceover"], unresolved: ["OC", "No OC or VO yet"] };

export function drawPickups(el, script, held, { showContext, act }) {
  const button = (label, name, key, action) => {
    const node = el("button", "z77-small", label);
    node.type = "button";
    node.dataset.z77Key = key;
    node.setAttribute("aria-label", name);
    node.addEventListener("click", action);
    return node;
  };
  const badge = (camera, grey) => {
    const [short, long] = cameras[camera] ?? cameras.unresolved, node = el("span", "z77-cue" + (grey ? " z77-grey" : ""), short);
    node.dataset.z77Cue = camera === "unresolved" ? "unresolved" : "camera";
    node.setAttribute("aria-label", long);
    node.setAttribute("role", "img");
    return node;
  };
  const cue = text => {
    const node = el("span", "z77-cue", text.slice(1, -1));
    node.dataset.z77Cue = "direction";
    return node;
  };

  function contextLine(passage, side) {
    const line = passage[side], node = el("div", "z77-context"), words = el("span", "z77-context-words");
    node.dataset.z77Side = side;
    words.append(...contextParts(line).map(part => part.camera ? badge(part.camera, true) : part.text));
    node.append(el("span", "z77-cue", side === "before" ? "BEFORE" : "AFTER"), words,
      button("+ Read this too", "+ Read this too: " + line.text, "add:" + line.id, () => act.add(passage, side)));
    return node;
  }

  function readText(passage) {
    const holder = el("div", "z77-read"), text = el("div", "z77-read-text");
    for (const block of readBlocks(passage)) {
      if (block.kind === "note") { text.append(el("div", "z77-note-row")); text.lastChild.append(cue(block.text)); continue; }
      const row = el("p", "z77-row");
      row.append(...block.parts.map(part => {
        if (part.kind === "camera") return badge(part.unresolved ? "unresolved" : part.text === "[VO]" ? "voiceover" : "on_camera");
        if (part.kind !== "spoken" && part.kind !== "space") return cue(part.text);
        const { id } = passage.lines[part.line];
        if (part.kind === "space" || !passage.addedLineIds.includes(id)) return part.text;
        const words = el("span", "z77-added", part.text);
        words.dataset.z77Line = id;
        return words;
      }));
      text.append(row);
    }
    holder.append(text);
    if (!passage.addedLineIds.length) return holder;
    const undo = el("div", "z77-undo");
    for (const { id, text: words } of passage.lines.filter(line => passage.addedLineIds.includes(line.id))) {
      const node = button("Don’t read this", "Don’t read this: " + words, "drop:" + id, () => act.drop(passage, id));
      node.dataset.z77Undo = id;
      undo.append(node);
    }
    holder.append(undo);
    const point = id => {
      for (const node of holder.querySelectorAll("[data-z77-line], [data-z77-undo]")) {
        node.toggleAttribute("data-on", (node.dataset.z77Line ?? node.dataset.z77Undo) === id);
      }
    };
    // Showing the button wraps the words again, so the sentence stays pointed at until the pointer leaves the passage's text.
    holder.addEventListener("pointerover", event => {
      const id = event.target.closest?.("[data-z77-line]")?.dataset.z77Line;
      if (id) point(id);
    });
    holder.addEventListener("pointerleave", () => point(undo.querySelector(":focus-visible")?.dataset.z77Undo));
    undo.addEventListener("focusin", event => { if (event.target.matches(":focus-visible")) point(event.target.dataset.z77Undo); });
    undo.addEventListener("focusout", () => point());
    return holder;
  }

  const drawn = new Map([...held].map(node => [node.z77Drawn, node]));
  const last = script.lastPrompter, missing = new Set(last?.passageIdsNotInLastExport);
  const date = last && dayName(last.createdAt);
  return script.passages.map(passage => {
    // One that says the same keeps its place in the page, so a quick second click or the keyboard's focus is not lost.
    const label = missing.has(passage.id) ? "Not in the " + date + " script" : null;
    const now = JSON.stringify([passage, showContext, script.lastShotOn, label]);
    if (drawn.has(now)) return drawn.get(now);
    const node = el("div", "z77-passage"), name = firstWords(passage), reasons = passageReasons(passage, script.lastShotOn);
    node.setAttribute("role", "group");
    node.setAttribute("aria-label", reasons.map(reason => reason.name).join(", ") + ": " + name);
    node.toggleAttribute("data-out", !passage.included);
    const check = el("input", "z77-check"), body = el("div", "z77-passage-body"), head = el("div", "z77-passage-head");
    check.type = "checkbox";
    check.checked = passage.included;
    check.dataset.z77Key = "check:" + passage.id;
    check.setAttribute("aria-label", "Read " + name);
    check.addEventListener("change", () => act.choose(passage.id, check.checked));
    for (const reason of reasons) {
      const kind = el("span", "z77-kind", reason.name);
      kind.dataset.z77Kind = reason.kind;
      head.append(kind, el("span", "z77-passage-facts", reason.facts));
    }
    if (label) head.append(el("span", "z77-last-label", label));
    body.append(head);
    if (!passage.included) body.append(el("p", "z77-first-words", name));
    else {
      if (passage.lines.some(({ readCamera }) => readCamera === "unresolved")) head.append(el("span", "z77-safety", "Labeled OC for safety"));
      if (passage.section) {
        const section = el("span", "z77-cue", passage.section.slice(1, -1));
        section.dataset.z77Cue = "section";
        body.append(section);
      }
      if (showContext && passage.before) body.append(contextLine(passage, "before"));
      body.append(readText(passage));
      if (showContext && passage.after) body.append(contextLine(passage, "after"));
    }
    node.append(check, body);
    node.z77Drawn = now;
    return node;
  });
}

/** Put these in the page, moving none that is already in its place. */
export function placeNodes(parent, nodes) {
  const kept = new Set(nodes);
  for (const node of [...parent.children]) if (!kept.has(node)) node.remove();
  nodes.forEach((node, index) => { if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] ?? null); });
}

/** What the paper says when there is nothing to list (picture 10). */
export function drawNothingLeft(el, { hasWords, unlisted }) {
  const node = el("div", "z77-nothing");
  // With a row that can't be listed, the warning above says which, and nothing here says all is done.
  node.append(el("strong", "", unlisted ? "No other passages to record" : hasWords ? "Everything is recorded" : "Nothing to record yet"));
  if (hasWords) node.append(el("p", "", "To read a line again, mark it for pickup in Presenter takes."));
  return [node];
}
export const nothingChosen = script => script.passages.length > 0 && chosenCount(script) === 0;
