import { takesElement } from "./presenter-takes-grid.js";

const categories = [
  { id: "all", title: "All issues", label: "To fix", includes: () => true },
  { id: "missing", group: "Missing readings", title: "Missing or unchosen readings", label: "Missing",
    includes: ({ kind }) => kind === "missing" || kind === "no_take_chosen" },
  { id: "jump_cut", group: "Review warnings", title: "Jump cuts", label: "Jump cuts",
    includes: ({ kind }) => kind === "jump_cut" },
  { id: "uncertain_timing", title: "Uncertain timing", label: "Timing",
    includes: ({ kind }) => kind === "uncertain_timing" },
];

export const issueName = ({ kind, sentence }) => ({
  missing: "Sentence " + sentence + " needs a take",
  no_take_chosen: "Sentence " + sentence + " has no take chosen",
  jump_cut: "Jump cut into sentence " + sentence,
  uncertain_timing: "Uncertain timing in sentence " + sentence,
})[kind];

const pickupStepId = item => JSON.stringify([item.id, item.rowId, item.sentence]);

/** Only suppress the saved projection's unchosen warnings in the row currently being edited. */
export function visibleIssues(edit, rowInHand) {
  return edit.toFix.filter(issue => issue.kind !== "no_take_chosen" || issue.rowId !== rowInHand);
}

export function rowWhileEditing(row, rowInHand) {
  if (row.rowId !== rowInHand || !row.noTakeChosen) return row;
  return { ...row, noTakeChosen: 0, mark: row.missing || row.jumpCuts ? "warning" : null,
    strip: row.strip.map(part => part.kind === "no_take_chosen" ? { ...part, kind: "undecided" } : part) };
}

export function takesReview(document, { go, numberOf, signal }) {
  const add = (tag, classes, label) => takesElement(document, tag, classes, label);
  const button = (classes, text, label, action) => {
    const node = add("button", classes, text);
    node.type = "button";
    if (label) node.setAttribute("aria-label", label);
    node.addEventListener("click", action);
    return node;
  };

  let issues = [], pickups = [], currentIssue, currentPickup, category = categories[0];
  const scoped = () => issues.filter(category.includes);
  const step = (isPickup, direction) => {
    const items = isPickup ? pickups : scoped();
    if (!items.length) return;
    const stepId = isPickup ? pickupStepId : item => item.id;
    const current = isPickup ? currentPickup : currentIssue;
    const at = items.findIndex(item => stepId(item) === current);
    const index = at < 0 ? (direction < 0 ? items.length - 1 : 0) : (at + direction + items.length) % items.length;
    const target = items[index];
    const id = stepId(target);
    if (isPickup) currentPickup = id;
    else currentIssue = id;
    go(target, () => {
      const list = isPickup ? pickups : scoped();
      return (isPickup ? "Pickup " : "Issue ") + (list.findIndex(item => stepId(item) === id) + 1) + " of " + list.length;
    });
  };
  function stepper(name, label, isPickup) {
    const group = add("div", "takes-stepper");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", name);
    const prev = button("", "‹", "Previous " + label, () => step(isPickup, -1));
    const next = button("", "›", "Next " + label, () => step(isPickup, 1));
    group.append(prev, next);
    return { group, prev, next };
  }
  const pickup = stepper("Pickups", "pickup", true);
  const pickupCount = add("span", "takes-stepper-label");
  pickup.next.before(pickupCount);
  const fix = stepper("Issues to fix", "issue", false);
  const toggle = button("takes-stepper-label", "", "", () => menu.hidden ? openMenu() : closeMenu(true));
  const count = add("span", "takes-stepper-count");
  const label = add("span");
  const caret = add("span", "", "▾");
  caret.setAttribute("aria-hidden", "true");
  toggle.append(label, count, caret);
  toggle.setAttribute("aria-haspopup", "menu");
  toggle.setAttribute("aria-expanded", "false");
  fix.next.before(toggle);

  const menu = add("div", "takes-fix-menu");
  menu.hidden = true;
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Step through issues");
  const title = add("strong"), position = add("div", "takes-fix-position");
  menu.append(title, position);
  const options = categories.map(item => {
    if (item.group) menu.append(add("div", "takes-fix-heading", item.group));
    const option = button("", "", "", () => {
      category = item;
      update();
      closeMenu(true);
    });
    option.setAttribute("role", "menuitemradio");
    const mark = add("span", "takes-fix-check"), number = add("span", "takes-stepper-count");
    mark.setAttribute("aria-hidden", "true");
    option.append(mark, add("span", "", item.title), number);
    menu.append(option);
    return { item, option, mark, number };
  });
  const footer = add("div", "takes-fix-footer");
  menu.append(footer);
  const holder = add("div", "takes-fix-holder");
  holder.append(fix.group, menu);
  holder.hidden = pickup.group.hidden = true;
  function update() {
    const list = scoped();
    label.textContent = category.label;
    count.textContent = String(list.length);
    toggle.setAttribute("aria-label", category.label + " " + list.length);
    fix.prev.disabled = fix.next.disabled = list.length === 0;
    pickup.group.hidden = pickups.length === 0;
    pickupCount.textContent = "Pickups " + pickups.length;
    for (const { item, option, mark, number } of options) {
      option.setAttribute("aria-checked", String(item === category));
      mark.textContent = item === category ? "✓" : "";
      number.textContent = String(issues.filter(item.includes).length);
    }
    const at = list.findIndex(item => item.id === currentIssue);
    title.textContent = at < 0 ? "Issues in the current edit" : "Row " + numberOf(list[at].rowId) + " · " + issueName(list[at]);
    position.textContent = (at < 0 ? list.length + (list.length === 1 ? " issue" : " issues") :
      "Issue " + (at + 1) + " of " + list.length) + " · " + category.title + ", in script order";
    footer.textContent = "Counts only the current edit. Pickups (" + pickups.length + ") are separate.";
  }
  function openMenu() {
    update();
    menu.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    options.find(({ item }) => item === category).option.focus();
  }
  function closeMenu(restore = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    if (restore) toggle.focus({ preventScroll: true });
  }
  toggle.addEventListener("keydown", event => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    openMenu();
  });
  menu.addEventListener("keydown", event => {
    const at = options.findIndex(({ option }) => option === document.activeElement);
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      closeMenu(true);
      return;
    }
    const offset = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const index = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 :
      offset ? (at + offset + options.length) % options.length : null;
    if (index === null) return;
    event.preventDefault();
    options[index].option.focus();
  });
  document.addEventListener("pointerdown", event => {
    if (!holder.contains(event.target)) closeMenu();
  }, { signal });
  return {
    pickups: pickup.group, issues: holder,
    render(edit, rowInHand, rows) {
      holder.hidden = !edit;
      if (!edit) {
        pickup.group.hidden = true;
        issues = []; pickups = []; currentIssue = currentPickup = null; category = categories[0];
        closeMenu();
        return;
      }
      issues = visibleIssues(edit, rowInHand).filter(issue => rows.has(issue.rowId));
      pickups = edit.pickups.filter(pickup => rows.has(pickup.rowId))
        .flatMap(pickup => pickup.sentences.map(sentence => ({ ...pickup, sentence })))
        .sort((a, b) => numberOf(a.rowId) - numberOf(b.rowId) || a.sentence - b.sentence);
      update();
    },
  };
}

export function pickupControls(document, pickup, { editable, toggle, draft, change, dock, composed }) {
  const add = (tag, classes, label) => takesElement(document, tag, classes, label);
  const controls = add("div", "takes-pickup-controls");
  if (editable) {
    const mark = add("button", "takes-action takes-pickup-toggle", dock || !pickup ? "Mark for pickup" : "✓ Marked for pickup");
    mark.type = "button";
    mark.setAttribute(dock ? "aria-checked" : "aria-pressed", String(!!pickup));
    if (dock) mark.setAttribute("role", "checkbox");
    mark.setAttribute("aria-keyshortcuts", "P");
    const key = add("kbd", "", "P");
    key.setAttribute("aria-hidden", "true");
    mark.append(key);
    mark.addEventListener("click", () => toggle(mark));
    controls.append(mark);
  }
  if (!pickup) return controls;
  if (!editable) {
    controls.append(add("strong", "", "Marked for pickup"));
    if (pickup.note) controls.append(add("div", "takes-pickup-note", pickup.note));
    return controls;
  }
  const label = add("label", "takes-pickup-note", "Pickup note");
  label.append(add("small", "", " · optional"));
  const field = add("textarea");
  field.rows = 2;
  field.placeholder = "What went wrong, or how to read it";
  field.value = draft ?? pickup.note;
  field.dataset.takesPickupNote = pickup.id;
  let accepted = field.value;
  let selection = [0, 0];
  field.addEventListener("beforeinput", () => {
    if (!field.hasAttribute("data-takes-composing")) selection = [field.selectionStart, field.selectionEnd];
  });
  function readNote() {
    if (Array.from(field.value).length > 500) {
      field.value = accepted;
      field.setSelectionRange(...selection);
    } else if (field.value !== accepted) {
      accepted = field.value;
      change(accepted);
    }
  }
  field.addEventListener("input", event => {
    if (!event.isComposing && !field.hasAttribute("data-takes-composing")) readNote();
  });
  field.addEventListener("compositionstart", () => {
    selection = [field.selectionStart, field.selectionEnd];
    field.dataset.takesComposing = "";
  });
  field.addEventListener("compositionend", () => {
    delete field.dataset.takesComposing;
    readNote();
    composed();
  });
  label.append(field);
  controls.append(label);
  return controls;
}

export function reviewDock(document, issue, row, sentence, pickup, controls, close) {
  if ((!issue || (issue.kind !== "missing" && issue.kind !== "no_take_chosen")) && !pickup) return;
  const add = (tag, classes, label) => takesElement(document, tag, classes, label);
  const dock = add("section", "takes-review-dock");
  const title = issue ? issueName(issue) : "Sentence " + sentence + " · Pickup";
  dock.setAttribute("aria-label", title);
  const heading = add("div", "takes-dock-heading");
  heading.append(add("strong", issue ? "takes-warning" : "", (issue ? "⚠ " : "") + title));
  const dismiss = add("button", "takes-action", "×");
  dismiss.type = "button";
  dismiss.setAttribute("aria-label", "Close sentence details");
  dismiss.addEventListener("click", close);
  heading.append(dismiss);
  dock.append(heading);
  if (issue?.kind === "missing") {
    dock.append(add("p", "", row.takes.length ? "None of the available takes can supply this entire sentence." :
      "There is no usable take for this sentence."));
  }
  if (issue?.kind === "no_take_chosen") {
    const count = row.sentences.find(line => line.sentence === sentence).readBy.filter(read => !read.cannotUse).length;
    const message = count === 1 ? "One take reads it. " : count > 1 ? count + " takes read it. " : "";
    dock.append(add("p", "", message + "Choose a take above, or mark it for pickup if none of them work."));
  }
  if (controls.childElementCount) dock.append(controls);
  return dock;
}
