// S18 r2: a single mount-owned transition surface using the shared dark shell.
// All executable choices are bound to a saved-head host projection.
import { createFloatingShell } from "./z70-floating-shell.js";
import { crossDissolve, transitionChoice } from "./z74-transition-model.js";

const alignments = [["left", "Ends at cut"], ["center", "Centered"], ["right", "Starts at cut"]];
const nameOf = entry => entry.descriptor?.effect ?? entry.id;
const settingsLabel = settings => settings ? settings.durationFrames + " frames · " +
  (alignments.find(([key]) => key === settings.alignment)?.[1] ?? settings.alignment) : "";

export function transitionPanel(root, edits, viewport) {
  const doc = root.ownerDocument;
  let active;
  const close = (restore = true) => {
    const old = active;
    if (!old) return;
    active = undefined;
    old.panel.remove();
    if (restore && old.opener.isConnected) old.opener.focus();
    void old.release();
  };
  const open = async (opener, capture, bound, names, mode = bound?.saved ? "settings" : "pick") => {
    close(false);
    const frame = doc.getElementById("next-frame");
    if (!frame || !edits.writable) return;
    const panel = createFloatingShell(doc, viewport(), "Transitions");
    panel.setAttribute("data-z74-transition-panel", "");
    const heading = panel.querySelector("[data-f=ftitle]");
    heading.id = "z74-transition-title";
    panel.setAttribute("aria-labelledby", heading.id);
    const closeButton = panel.querySelector("[data-f=fclose]");
    for (const attr of ["aria-disabled", "tabindex", "disabled"]) closeButton.removeAttribute(attr);
    const body = doc.createElement("div");
    body.className = "z74-body";
    panel.append(body);
    const token = { panel, opener, release: edits.holdBlurRefresh(), busy: false };
    active = token;
    const current = () => active === token && root.isConnected && edits.writable;
    const node = (tag, label, cls) => {
      const el = doc.createElement(tag);
      if (label !== undefined) el.textContent = label;
      if (cls) el.className = cls;
      return el;
    };
    const say = (label, cls = "z74-note") => body.append(node("p", label, cls));
    const group = () => { const el = node("div", undefined, "z74-group"); body.append(el); return el; };
    const button = (parent, label, action, disabled = false, cls = "") => {
      const el = node("button", label, cls);
      el.type = "button";
      el.disabled = disabled;
      el.addEventListener("click", () => { if (current() && !token.busy) void action(); });
      parent.append(el);
      return el;
    };
    const status = node("p", "Reading saved transition choices…", "z74-note");
    status.setAttribute("role", "status");
    body.append(status);
    closeButton.addEventListener("click", () => close());
    panel.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
    });
    frame.append(panel);
    const anchor = opener.getBoundingClientRect(), box = frame.getBoundingClientRect();
    panel.style.top = Math.max(72, Math.min(anchor.top - box.top, box.height - 220)) + "px";
    closeButton.focus();
    const review = await edits.transitionContext(capture, current);
    if (!current()) return;
    if (!review) { status.textContent = "The saved transition is unavailable. Close and reopen the divider."; return; }
    const projection = review.projection;
    const menu = projection.transitionMenu;
    const selected = bound?.saved;
    const view = mode;
    const where = bound ? names.get(bound.from.id) + " → " + names.get(bound.to.id) : "";
    const submit = async action => {
      token.busy = true;
      panel.setAttribute("aria-busy", "true");
      let result;
      try { result = await action(); }
      catch { result = { ok: false, message: "The transition change could not be saved." }; }
      if (!current()) return;
      token.busy = false;
      panel.removeAttribute("aria-busy");
      if (result?.ok || result?.committed) close();
      else { status.textContent = result?.message || "The transition change was refused."; body.append(status); }
    };
    const applyGap = (kind, options = {}) => submit(() => edits.gapAction(capture, kind, { review, current, ...options }));
    const render = () => {
      body.replaceChildren();
      heading.textContent = view === "menu" ? "Project transitions menu" : (selected ? "Transition · " : "Add transition · ") + where;
      status.textContent = "";
      if (view !== "menu" && bound) {
        say("Out · " + names.get(bound.from.id) + "\nIn · " + names.get(bound.to.id), "z74-route");
      }
      if (view === "pick") {
        button(body, "Cut", () => selected ? applyGap("remove_row_transition") : close(), false, "z74-choice");
        for (const entry of menu.inMenu) {
          const choice = transitionChoice(projection, entry);
          const label = nameOf(entry);
          const item = button(body, label, () => applyGap("add_row_transition", { menuId: entry.id }), !choice || !!selected, "z74-choice");
          item.setAttribute("data-z74-choice", entry.id);
          const reason = choice ? (choice.legacy ? settingsLabel(projection.legacyTransitionDefault) : settingsLabel(choice.settings)) :
            (entry.id === crossDissolve ? "Prepare current project timing and source evidence before choosing a transition." : entry.availability?.reason ?? "Not available at this divider.");
          say(reason);
        }
        if (projection.transitionPrefill) {
          const preferred = menu.inMenu.find(entry => entry.id === projection.transitionPrefill.id);
          if (preferred) say("Project default · " + nameOf(preferred) + " · " + projection.transitionPrefill.startingDurationFrames + " frames");
        }
        say("Only effects verified for this project appear in this menu. Cut is always available.");
      } else if (view === "settings" && selected) {
        say(selected.effect, "z74-effect");
        const saved = projection.transitionEditSettings;
        const entry = [...menu.inMenu, ...menu.outsideMenu].find(item => item.id === crossDissolve);
        if (!menu.inMenu.some(item => nameOf(item) === selected.effect)) say("No longer in this project’s menu. This use remains saved.");
        if (selected.effect === "Edge Wipe") {
          say(settingsLabel(selected.settings));
          say("Angle · " + selected.settings.angle + "° · fixed");
        } else if (saved) {
          const legal = entry?.recoveries ?? [];
          const apply = settings => applyGap("edit_row_transition", { settings });
          const step = delta => legal.find(item => item.durationFrames === saved.durationFrames + delta && item.alignment === saved.alignment);
          const row = group();
          button(row, "−", () => apply(step(-2)), !step(-2)).setAttribute("aria-label", "Decrease duration by 2 frames");
          row.append(node("span", saved.durationFrames + " frames"));
          button(row, "+", () => apply(step(2)), !step(2)).setAttribute("aria-label", "Increase duration by 2 frames");
          const alignment = group();
          for (const [key, label] of alignments) {
            const candidate = legal.find(item => item.durationFrames === saved.durationFrames && item.alignment === key);
            const choice = button(alignment, label, () => apply(candidate), !candidate);
            choice.setAttribute("aria-pressed", String(saved.alignment === key));
          }
          const recovery = legal.find(item => item.alignment === saved.alignment && item.durationFrames < saved.durationFrames);
          if (recovery) button(body, "Shorten to " + recovery.durationFrames + " frames", () => apply(recovery));
          say("Available changes are checked against the saved timing and target.");
        } else say("Current timing evidence is unavailable; saved values are unchanged.");

        button(body, "Remove transition", () => applyGap("remove_row_transition"));
        // The existing backend cannot replace an occurrence with a different
        // effect in a single command. Never simulate an atomic replacement.
      }
      if (view !== "menu") say("Manage the project transition list and defaults in Project settings.");
      button(body, "Done", () => close());
      body.append(status);
    };
    render();
  };
  return { open, close };
}
