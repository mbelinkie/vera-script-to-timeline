// S18 r2: the transition popover an author opens from one divider.
// Every executable choice comes from a saved-head host projection.
import { alignmentText, crossDissolve, swish, transitionChoice, transitionFit } from "./z74-transition-model.js";

const alignments = [["left", "Ends at cut"], ["center", "Centered"], ["right", "Starts at cut"]]
  .map(([key, label]) => [key, label, alignmentText[key]]);
const alignText = key => alignmentText[key] ?? key;
const nameOf = entry => entry.descriptor?.effect ?? entry.id;
const settingsLabel = settings => settings.durationFrames + " frames · " + alignText(settings.alignment);
const before = ({ durationFrames, alignment }) => alignment === "left" ? durationFrames : alignment === "center" ? durationFrames / 2 : 0;
const splitText = settings => {
  const first = before(settings);
  return first + " frame" + (first === 1 ? "" : "s") + " before · " + (settings.durationFrames - first) + " after";
};

export function transitionPanel(root, edits, openMenu) {
  const doc = root.ownerDocument;
  let active;
  const close = (restore = true) => {
    const old = active;
    if (!old) return;
    active = undefined;
    old.unlisten?.();
    old.panel.remove();
    if (restore && old.opener.isConnected) old.opener.focus();
    void old.release();
  };
  const el = (tag, cls, attrs = {}, ...children) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    for (const [key, value] of Object.entries(attrs)) if (value !== undefined) node.setAttribute(key, String(value));
    node.append(...children.filter(child => child !== null && child !== undefined));
    return node;
  };
  const open = async (opener, capture, bound, names) => {
    close(false);
    const frame = doc.getElementById("next-frame");
    if (!frame || !bound || !edits.writable) return;
    const heading = el("h3", "z74-title", { id: "z74-transition-title", tabindex: "-1" });
    const closeButton = el("button", "z74-close", { type: "button", "aria-label": "Close" }, "✕");
    const status = el("span", "z74-note z74-status", { role: "status" }, "Reading saved transition choices…");
    const panel = el("div", "z74-panel", { role: "dialog", "data-f": "float", "data-z74-transition-panel": "", "aria-labelledby": heading.id },
      el("div", "z74-head", {}, heading, closeButton), status);
    // A typed length waits in token.typed until the author acts, so the next click can't lose it.
    const token = { panel, opener, release: edits.holdBlurRefresh(), busy: false, typed: null, text: null, drawing: false };
    active = token;
    const current = () => active === token && root.isConnected && edits.writable;
    const button = (cls, label, action, attrs = {}) => {
      const node = el("button", cls, { type: "button", ...attrs }, ...(Array.isArray(label) ? label : [label]));
      node.addEventListener("click", () => {
        if (current() && !token.busy && node.getAttribute("aria-disabled") !== "true") void action();
      });
      return node;
    };
    const place = () => {
      const anchor = opener.getBoundingClientRect(), box = frame.getBoundingClientRect();
      const lowest = box.height - panel.offsetHeight - 64; // Clear of the footer.
      panel.style.top = Math.max(72, Math.min(anchor.bottom - box.top + 8, lowest)) + "px";
    };
    // Leaving saves a length that was typed; Escape is the way to leave it unsaved.
    const finish = () => {
      if (token.busy) return;
      const typed = token.typed?.();
      if (typed?.settings) void submit("edit_row_transition", { settings: typed.settings });
      // A length that can't be saved keeps its reason on screen; ✕ and Escape still leave.
      else if (!typed?.problem || !panel.querySelector(".z74-frames")) close();
    };
    closeButton.addEventListener("click", () => { if (token.typed?.()?.problem) close(); else finish(); });
    panel.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
    });
    // Clicking a button that can't take focus reports no next element, so remember where the press began.
    let pressed = false;
    panel.addEventListener("pointerdown", () => { pressed = true; });
    const unpress = () => { pressed = false; };
    doc.addEventListener("pointerup", unpress);
    doc.addEventListener("pointercancel", unpress);
    token.unlisten = () => { doc.removeEventListener("pointerup", unpress); doc.removeEventListener("pointercancel", unpress); };
    panel.addEventListener("focusout", event => {
      if (pressed || token.drawing || !current() || token.busy || !token.typed || panel.contains(event.relatedTarget) || !doc.hasFocus()) return;
      const typed = token.typed();
      if (typed?.settings) void submit("edit_row_transition", { settings: typed.settings });
    });
    const saved = bound.saved;
    heading.textContent = saved ? "Transition" : "Add transition";
    frame.append(panel);
    place();
    heading.focus({ preventScroll: true });
    const review = await edits.transitionContext(capture, current);
    if (!current()) return;
    if (!review) { status.textContent = "The saved transition is unavailable. Close and reopen the divider."; return; }
    const { projection } = review, menu = projection.transitionMenu;
    const submit = async (kind, options = {}) => {
      token.busy = true;
      panel.setAttribute("aria-busy", "true");
      status.textContent = "";
      let result;
      try { result = await edits.gapAction(capture, kind, { review, current, ...options }); }
      catch { result = { ok: false, message: "The transition change could not be saved." }; }
      if (!current()) return;
      token.busy = false;
      panel.removeAttribute("aria-busy");
      if (result?.ok || result?.committed) close();
      else status.textContent = result?.message || "The transition change was refused.";
    };
    const route = () => el("div", "z74-route", {},
      el("span", "z74-side", {}, "Out"), el("span", "z74-shot", {}, names.get(bound.from.id)),
      el("span", "z74-arrow", { "aria-hidden": "true" }, "↓"), el("span", "z74-where", {}, "The cut between these rows"),
      el("span", "z74-side", {}, "In"), el("span", "z74-shot", {}, names.get(bound.to.id)));
    const draw = (title, ...content) => {
      heading.textContent = title;
      status.textContent = "";
      // The header stays in place, so whoever is on it keeps the keyboard.
      token.drawing = true;
      while (panel.lastChild !== panel.firstChild) panel.lastChild.remove();
      token.drawing = false;
      panel.append(route(), ...content.filter(Boolean), status);
      place();
    };

    const item = (number, name, sub, on, disabled, action, attrs = {}) => button("z74-choice", [
      el("span", "z74-choice-line", {}, el("span", "z74-number", {}, number), el("span", "z74-choice-name", {}, name),
        el("span", "z74-mark", {}, on ? "✓" : "")),
      el("span", "z74-choice-sub", {}, sub),
    ], action, { "aria-pressed": on, "aria-disabled": disabled, ...attrs });
    const byTiming = entry => entry.id === crossDissolve || entry.id === swish;
    // Why the host says one of these doesn't fit at this divider, when the project has its own list.
    const refusal = entry => projection.transitionMenuEditable ? undefined : entry.choices?.find(choice =>
      choice.placement === "adjacent" && choice.availability?.available === false)?.availability.reason;
    const pick = () => {
      const items = menu.inMenu.map((entry, index) => {
        const mine = saved?.effect === nameOf(entry), choice = saved ? null : transitionChoice(projection, entry);
        const preferred = projection.transitionPrefill?.id === entry.id ? "Project default · " : "";
        const sub = mine ? "On this cut now" : saved ? "Choose Cut first, then add " + nameOf(entry) + "." :
          choice ? preferred + settingsLabel(choice.legacy ? projection.legacyTransitionDefault : choice.settings) :
            projection.transitionFullSoundReason ?? (byTiming(entry) && refusal(entry) ? refusal(entry) :
            entry.availability?.available === false && projection.transitionMenuEditable !== true ? entry.availability.reason :
              byTiming(entry) ? "Prepare current project timing and source evidence before choosing a transition." :
                entry.availability?.reason ?? "Not available at this divider.");
        return item(String(index + 1), nameOf(entry), sub, mine, !mine && !choice,
          () => mine ? settings() : submit("add_row_transition", { menuId: entry.id }), { "data-z74-choice": entry.id });
      });
      draw(saved ? "Change transition" : "Add transition",
        el("div", "z74-choices", { role: "group", "aria-label": "Transition effect" },
          item("", "Cut", "No transition.", !saved, false, () => saved ? submit("remove_row_transition") : close(), { "data-z74-choice": "cut" }), ...items),
        el("span", "z74-help", {}, "Only effects verified for this project are offered, in the project’s order. Each use keeps its own values. Other installed effects aren’t listed."),
        el("div", "z74-foot", {},
          openMenu ? button("z74-link", "Edit this project’s menu…", () => { close(); openMenu(); }) : el("span"),
          button("z74-button", "Done", finish)));
    };

    const duration = (values, legal) => {
      const frames = () => Number(input.value.trim());
      const at = delta => legal.find(choice => choice.durationFrames === frames() + delta && choice.alignment === values.alignment);
      const apply = choice => submit("edit_row_transition", { settings: choice });
      const step = (label, name, delta) => button("z74-step", label,
        () => { const choice = at(delta); if (choice) return apply(choice); }, { "aria-label": name });
      const longest = Math.max(0, ...legal.filter(choice => choice.alignment === values.alignment).map(choice => choice.durationFrames),
        transitionFit(projection).fits ? values.durationFrames : 0);
      const input = el("input", "z74-frames", { type: "text", inputmode: "numeric", value: token.text ?? values.durationFrames,
        "aria-label": "Duration in frames, even numbers" + (longest ? ", up to " + longest + " here" : ""), "aria-describedby": "s18-fit" });
      const error = el("span", "z74-error", { role: "alert" });
      error.hidden = true;
      const steps = [step("−", "Two frames shorter", -2), step("+", "Two frames longer", 2)];
      const allowSteps = () => { steps[0].disabled = !at(-2); steps[1].disabled = !at(2); };
      allowSteps();
      // The typed length with one alignment: nothing typed, settings to save, or why not.
      token.typed = (alignment = values.alignment) => {
        if (frames() === values.durationFrames) { error.hidden = true; error.textContent = ""; return null; }
        const settings = legal.find(value => value.durationFrames === frames() && value.alignment === alignment);
        error.hidden = !!settings;
        error.textContent = settings ? "" : frames() % 2 ? "Use an even number of frames." : "That length isn’t available at this cut.";
        return settings ? { settings } : { problem: error.textContent };
      };
      input.addEventListener("input", () => { token.text = input.value; allowSteps(); token.typing?.(frames()); });
      input.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.isComposing || !current() || token.busy) return;
        event.preventDefault();
        const typed = token.typed();
        if (typed?.settings) void apply(typed.settings);
      });
      return el("div", "z74-field", {},
        el("div", "z74-line", {}, el("span", "z74-label", { id: "s18-dur" }, "Duration"),
          el("div", "z74-stepper", { role: "group", "aria-labelledby": "s18-dur" },
            steps[0], input, steps[1], el("span", "z74-unit", {}, "frames"))),
        el("span", "z74-fit", { id: "s18-fit" }, longest ? saved.effect + " " + alignText(values.alignment) + ": up to " + longest + " frames available here." :
          "No other length is available " + alignText(values.alignment) + " here."), error);
    };
    const alignment = (values, legal) => {
      const left = before(values) / values.durationFrames;
      const bar = el("span", "z74-bar-fill");
      bar.style.left = 50 - left * 50 + "%";
      const fits = (frames, key) => legal.find(value => value.durationFrames === frames && value.alignment === key);
      const segments = alignments.map(([key, label]) => {
        const on = values.alignment === key;
        const node = button("z74-segment", el("span", "", {}, label), () => {
          // Both changes made in one visit are saved together.
          const typed = token.typed?.(key);
          if (typed?.settings) return submit("edit_row_transition", { settings: typed.settings });
          if (!typed && !on) return submit("edit_row_transition", { settings: fits(values.durationFrames, key) });
        }, { "aria-pressed": on, "aria-disabled": on || fits(values.durationFrames, key) ? undefined : true });
        return [key, node];
      });
      // Which alignments are possible follows the length being typed.
      token.typing = frames => {
        // A length no alignment can take stays clickable, so the click says why.
        const possible = frames === values.durationFrames || segments.some(([key]) => fits(frames, key));
        for (const [key, node] of segments) {
          if (!possible || key === values.alignment || fits(frames, key)) node.removeAttribute("aria-disabled");
          else node.setAttribute("aria-disabled", "true");
        }
      };
      if (token.text !== null) token.typing(Number(token.text.trim()));
      return el("div", "z74-field z74-align", {},
        el("div", "z74-line", {}, el("span", "z74-label", { id: "s18-al" }, "Alignment"),
          el("div", "z74-segments", { role: "group", "aria-labelledby": "s18-al", "aria-describedby": "s18-split" },
            ...segments.map(([, node]) => node))),
        el("div", "z74-split", {}, el("div", "z74-bar", { "aria-hidden": "true" }, bar, el("span", "z74-bar-cut")),
          el("span", "z74-split-text", { id: "s18-split", "aria-live": "polite" }, el("span", "", {}, splitText(values)))));
    };
    const warning = (values, legal, problem) => {
      const shorter = legal.find(choice => choice.alignment === values.alignment && choice.durationFrames < values.durationFrames);
      const fix = (label, action) => button("z74-fix", label, action);
      return el("div", "z74-warning", { role: "alert" },
        el("span", "z74-warning-head", {}, "⚠ " + values.durationFrames + " frames don’t fit at this cut"),
        el("span", "z74-warning-text", {}, problem),
        el("div", "z74-actions", {},
          shorter ? fix("Shorten to " + shorter.durationFrames + " frames", () => submit("edit_row_transition", { settings: shorter })) : null,
          ...alignments.filter(([key]) => key !== values.alignment).map(([key, , text]) => {
            const choice = legal.find(value => value.durationFrames === values.durationFrames && value.alignment === key);
            return choice ? fix("Keep " + values.durationFrames + " frames, " + text, () => submit("edit_row_transition", { settings: choice })) : null;
          }),
          fix("Change to Cut", () => submit("remove_row_transition"))),
        el("span", "z74-warning-note", {}, "Narration doesn’t move with any fix."));
    };
    const settings = () => {
      const all = [...menu.inMenu, ...menu.outsideMenu], entry = all.find(value => nameOf(value) === saved.effect);
      const wipe = saved.effect === "Edge Wipe", swishing = saved.effect === "Swish", values = wipe ? saved.settings : projection.transitionEditSettings;
      const legal = wipe ? [] : entry?.recoveries ?? [], fit = transitionFit(projection);
      draw("Transition",
        el("div", "z74-effect", {}, el("div", "z74-effect-line", {}, el("span", "z74-effect-name", {}, saved.effect),
          entry?.availability?.available ? el("span", "z74-tag", {}, "In builds") : null),
        el("span", "z74-kind", {}, entry?.descriptor ? "Native · " + entry.descriptor.category : "Unknown effect")),
        menu.inMenu.some(value => nameOf(value) === saved.effect) ? null :
          el("span", "z74-off-menu", {}, "No longer in this project’s menu. This use stays exactly as set; you can still " +
            (wipe ? "" : "change its values or ") + "remove it."),
        !wipe && values ? duration(values, legal) : null,
        wipe && values.durationFrames ? el("div", "z74-line", {}, el("span", "z74-label", {}, "Duration"),
          el("span", "z74-value", {}, settingsLabel(values))) : null,
        !wipe && !swishing && values ? alignment(values, legal) : null,
        wipe && values.angle !== undefined ? el("div", "z74-line z74-angle", {}, el("span", "z74-label", {}, "Angle"),
          el("span", "z74-angle-value", {}, el("span", "z74-value", {}, values.angle + "°"),
            el("span", "z74-angle-note", {}, "The one verified setting. Other angles aren’t offered."))) : null,
        !values ? el("span", "z74-note", {}, "Current timing evidence is unavailable; saved values are unchanged.") : null,
        !wipe && values && fit.problem ? fit.short && !swishing ? warning(values, legal, fit.problem) : el("span", "z74-note", {}, fit.problem) : null,
        el("div", "z74-actions", {}, button("z74-button", "Change effect", () => { pick(); heading.focus({ preventScroll: true }); }),
          button("z74-button", "Remove transition", () => submit("remove_row_transition"))),
        el("div", "z74-end", {}, el("span", "z74-note", {}, "Picture only. Narration, clip sound, music and cue anchors are unchanged."),
          button("z74-done", "Done", finish)));
    };
    if (saved) settings(); else pick();
  };
  return { open, close };
}
