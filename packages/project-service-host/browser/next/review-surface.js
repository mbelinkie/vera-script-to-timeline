// The Resolve review screen: a left panel, change marks and a footer around the live
// script rows. The rows are the script page's own regions, mounted read-only and
// unmodified. For #138 (inbound) and #128 (outbound); the app does not link here yet, and
// nothing here writes: buttons that would act only announce it (`vera-review-submit`, `vera-review-action`).
import { regions } from "./regions-index.js";
import { createRegionRuntime, loadStyles } from "./region-runtime.js";
import { instantiate as page } from "./dfz-page-shell.generated.js";
import { instantiate as body } from "./dfz-doc-body-shell.generated.js";
import { mountMarks, mountOverlayMarks, reviewSides } from "./review-marks.js";
import { addBadge, createReviewRows, reviewWindow } from "./review-rows.js";

// The parts of the script page that draw rows. No header, Library, menus or editing.
export const ROW_REGIONS = ["z20-rows", "z21-narration", "z22-annotations", "z23-music-brackets", "z30-on-camera",
  "z32-cards", "z31-footage", "z33-graphics", "z34-connectors", "z35-visual-chrome"];

export const DIRECTIONS = {
  inbound: { surfaces: ["RESOLVE", "SCRIPT"], caption: "Choose outcome", noun: "Change",
    missing: "No equivalent row in the current script.",
    note: "Current Resolve is not changed by this review.", viewing: "Viewing never changes your chosen outcome." },
  outbound: { surfaces: ["SCRIPT", "RESOLVE"], caption: "Include in timeline v", noun: "Update", note: "",
    missing: "No equivalent row in current Resolve.",
    viewing: "Viewing never changes your selection." },
};
const CHOICES = ["Accept Resolve", "Keep current script", "Defer"];
// Choosing an outcome shows the side that matches it.
const SHOWS = { "Accept Resolve": "RESOLVE", "Keep current script": "SCRIPT", "Combine both changes": "RESULT" };
const VERSION = 3;
// What happened to one update once an attempt has run (O09).
const RESULTS = {
  "Verified in v4": ["✓", "good"], "Skipped": ["–", "quiet", "Resolve keeps current. Difference stays outstanding."],
  "Attempted — not verified": ["△", "defer", "VERA applied this update to v4 but could not verify the result. Retry resumes here."],
  "Not attempted": ["○", "quiet", "Not reached in this attempt. Retry applies it to the same v4."],
  "Blocked · not submitted": ["⊘", "blocked", "Resolve stays unchanged — blocked. Difference stays outstanding."],
};

// What one change's panel says. Pure, so the wording is testable without a browser.
export function reviewStatus(direction, answer, text) {
  if (text.result) {
    const [glyph, tone, after] = RESULTS[text.result] ?? [];
    if (!glyph) throw new Error("Unknown update result: " + text.result);
    return { glyph, tone, status: text.result, reason: text.result.startsWith("Blocked") ? text.blocked?.reason ?? "" : "", after: after ? [after] : [], kind: "result" };
  }
  if (text.blocked) return { glyph: "⊘", tone: "blocked", status: "Blocked", reason: text.blocked.reason, after: text.blocked.after ? [text.blocked.after] : [], kind: "blocked" };
  if (direction === "inbound") {
    const decided = (text.choices ?? CHOICES).includes(answer), kind = !decided ? "open" : answer === "Defer" ? "deferred" : "decided";
    return {
      glyph: { open: "○", deferred: "◐", decided: "✓" }[kind], tone: { open: "open", deferred: "defer", decided: "good" }[kind], reason: "", kind,
      status: { open: "Undecided", deferred: "No change this review. This difference remains unresolved.",
        decided: text.outcomes?.[answer] ?? (answer === "Accept Resolve" && text.accept ? text.accept : answer) }[kind],
      after: text.always ? [text.always] : [],
    };
  }
  return { glyph: answer ? "✓" : "–", tone: answer ? "good" : "quiet", status: answer ? "Selected" : "Skipped", reason: "", kind: answer ? "selected" : "skipped",
    after: answer ? [text.plan ?? `Planned for v${(text.version ?? VERSION) + 1} · verification required.`]
      : [...(text.skipped ? [text.skipped] : []), "Resolve keeps current. Difference stays outstanding."] };
}

// What the footer says for all the changes together.
export function reviewTotals(direction, states, { version = VERSION } = {}) {
  const count = kind => states.filter(state => state.kind === kind).length;
  const some = (number, words) => number ? number + " " + words : "";
  const list = parts => parts.filter(Boolean).join(" · ");
  if (direction === "inbound") {
    return { count: count("open") + " to decide", sub: list([some(count("deferred"), "deferred"), some(count("blocked"), "blocked")]),
      primary: "Reconcile script", ready: !count("open") && count("blocked") < states.length };
  }
  const results = states.filter(state => state.kind === "result").map(state => state.status);
  if (results.length) {
    const had = status => results.filter(result => result === status).length;
    const verified = had("Verified in v4"), missed = had("Attempted — not verified"), left = had("Not attempted");
    return missed || left
      ? { count: `v4 incomplete · ${missed} not verified · ${left} not attempted`, sub: "v3 is still current · baseline not advanced", primary: "Retry failed update", ready: true }
      : { count: `v4 verified · ${verified} ${verified === 1 ? "update" : "updates"}`, sub: "v4 is now current · baseline advanced to v4", primary: "Timeline v4 verified", ready: false };
  }
  const selected = count("selected"), skipped = count("skipped"), blocked = count("blocked");
  return { count: selected && !skipped ? list([selected + " selected", some(blocked, "blocked")]) : `${selected} selected · ${skipped} skipped · ${blocked} blocked`,
    sub: `Creates v${version + 1} · v${version} is not changed`, primary: "Update timeline", ready: selected > 0 };
}

const elements = document => (tag, name, text, attributes = {}) => {
  const node = document.createElement(tag);
  if (name) node.className = "review-" + name;
  if (text) node.textContent = text;
  if (tag === "button") node.type = "button";
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
};

// One change: its panel and its rows. With several on one screen each keeps its rows in its own
// shadow root, because the script page's code draws one script per page.
async function createChange({ document, host, direction, change, index, count, el, afterRows, onAnswer, onAction }) {
  const rules = DIRECTIONS[direction], newer = rules.surfaces[0], sealed = count > 1, suffix = sealed ? "-" + index : "";
  const version = change.version ?? VERSION, frozen = !!(change.blocked || change.result);
  const { sides, focus } = reviewSides(change, direction);
  const state = { surface: newer, answer: direction === "outbound" ? !frozen : null, before: false, after: false };

  const section = el("section", "change", "", { "aria-label": `${rules.noun} ${index + 1}: ${change.summary ?? change.name}` });
  const rail = el("div", "rail");
  const panel = el("div", sealed ? "stage-host" : "stage", "", { id: "review-stage" + suffix, role: "tabpanel" });
  if (change.plain) { section.setAttribute("data-review-plain", ""); section.append(panel); panel.removeAttribute("role"); }
  else section.append(rail, panel);
  const shadow = sealed ? panel.attachShadow({ mode: "open" }) : null;
  const stage = sealed ? el("div", "stage", "", { id: "review-stage" }) : panel;
  shadow?.append(stage);

  // Panel
  const tabs = el("div", "tabs", "", { role: "tablist", "aria-label": "Viewing surface for this change. " + rules.viewing });
  const tabFor = new Map(rules.surfaces.map(surface => {
    const tab = el("button", "tab", surface, { role: "tab", id: "review-tab-" + surface + suffix, "aria-controls": panel.id });
    tab.addEventListener("click", () => show(surface));
    tab.addEventListener("keydown", event => {
      const at = rules.surfaces.indexOf(surface), last = rules.surfaces.length - 1;
      const next = { ArrowRight: at === last ? 0 : at + 1, ArrowDown: at === last ? 0 : at + 1,
        ArrowLeft: at ? at - 1 : last, ArrowUp: at ? at - 1 : last, Home: 0, End: last }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      show(rules.surfaces[next]);
      tabFor.get(rules.surfaces[next]).focus();
    });
    return [surface, tab];
  }));
  tabs.append(...tabFor.values());
  const viewing = el("div", "viewing");
  viewing.append(el("span", "viewing-label", "Viewing"), tabs);
  const source = el("span", "source");
  const decision = el("div", "decision");
  const status = el("p", "status", "", { role: "status" });
  const glyph = el("span", "glyph", "", { "aria-hidden": "true" }), words = el("span");
  status.append(glyph, words);
  const consequence = el("span", "after", "", { id: "review-after" + suffix });
  const answers = new Map();
  let include;
  const answer = (value, follow = true) => {
    if (frozen) return;
    state.answer = value;
    paint();
    onAnswer();
    const surface = !follow ? null : direction === "outbound" ? value ? "SCRIPT" : "RESOLVE" : SHOWS[value];
    if (surface && sides[surface]) show(surface);
  };
  const action = name => {
    const button = el("button", "action", name);
    button.addEventListener("click", () => onAction(name));
    return button;
  };
  const caption = change.result ? "In timeline v" + (version + 1) : direction === "outbound" ? rules.caption + (version + 1) : frozen ? "" : rules.caption;
  if (caption) decision.append(el("span", "caption", caption, { "aria-hidden": "true" }));
  if (direction === "inbound" && !frozen) {
    const group = el("div", "choices", "", { role: "group", "aria-label": "Choose outcome: " + (change.summary ?? change.name) });
    for (const choice of change.choices ?? CHOICES) {
      const button = el("button", "choice", choice);
      if (choice === "Defer") button.setAttribute("data-defer", "");
      button.addEventListener("click", () => answer(choice));
      answers.set(choice, button);
      group.append(button);
    }
    decision.append(group);
  } else if (direction === "outbound" && !change.result) {
    const label = el("label", "include");
    include = el("input", "", "", { type: "checkbox", "aria-describedby": consequence.id });
    if (frozen) { include.disabled = true; label.setAttribute("data-review-blocked", ""); }
    include.addEventListener("change", () => answer(include.checked));
    label.append(include, el("span", "", frozen ? "Can’t include" : "Include this update"));
    decision.append(label);
  }
  if (change.blocked?.route && !change.result) decision.append(action(change.blocked.route));
  for (const name of change.actions ?? []) decision.append(action(name));
  decision.append(status, consequence);
  const lines = [...[change.relation, ...(change.lines ?? []), direction === "outbound" && change.edits].filter(Boolean).map(text => el("span", "line", text)),
    ...(change.warnings ?? []).map(text => el("span", "warning", text))];
  const named = change.summary && change.summary !== change.name;
  rail.append(...(named ? [el("span", "name", change.name)] : []), el("span", "summary", change.summary ?? change.name),
    ...(change.railBadges ?? []).map(text => el("span", "rail-badge", text)), viewing, source, ...lines, decision);

  const read = () => reviewStatus(direction, state.answer, { ...change, version });
  function paint() {
    const now = read();
    glyph.textContent = now.glyph;
    status.dataset.tone = now.tone;
    words.textContent = now.status;
    consequence.replaceChildren(...(now.reason ? [el("span", "reason", now.reason)] : []), ...now.after.map(text => el("span", "", text)));
    for (const [choice, button] of answers) button.setAttribute("aria-pressed", String(choice === state.answer));
    if (include) include.checked = state.answer;
  }

  // Rows. One extra region gives the script page's regions somewhere to mount.
  const structure = Object.values(sides).find(side => side.structure)?.structure ?? null;
  const music = focus.some(mark => mark.kind === "music");
  const range = { structure, documents: [change.older, change.newer].filter(Boolean), neighbors: music || change.crossing ? 1 : 0, all: change.rows === "all",
    rowIds: Array.isArray(change.rows) ? change.rows : focus.flatMap(mark => mark.rowIds ?? [mark.rowId]) };
  const view = surface => reviewWindow(sides[surface].document, range, state);
  const stageRegion = {
    id: "review-stage", styleOrder: 1,
    styles: ["dfz-page-shell.generated.css", "dfz-doc-body-shell.generated.css"],
    mount(ctx) {
      // The same style sheets the script page uses, shared with this change's shadow root.
      if (shadow) shadow.adoptedStyleSheets = [...document.adoptedStyleSheets];
      const sheet = page(ctx.document, ctx.viewport(), {}), rows = body(ctx.document, ctx.viewport(), {});
      sheet.id = "next-narration";
      sheet.classList.add("review-sheet");
      rows.id = "next-doc-body";
      const context = (side, text) => {
        const button = el("button", "context", (state[side] ? "Hide row" : text), { "data-review-context": side });
        button.addEventListener("click", async () => {
          state[side] = !state[side];
          await show(state.surface, true);
          stage.querySelector(`[data-review-context="${side}"]`)?.focus({ preventScroll: true });
        });
        return button;
      };
      const column = el("div", "column");
      // A change in the order of rows, in music or across a heading always shows its neighbors, so it needs no "show row" bars.
      if (structure || music || change.crossing || change.plain) column.append(rows);
      else column.append(context("before", "↑ Show row before"), rows, context("after", "↓ Show row after"));
      sheet.append(column);
      stage.append(sheet);
      ctx.slots.set("rowMount", rows);
      ctx.onResize(() => { for (const node of [sheet, rows]) node.setAttribute("data-df-variant", ctx.viewport()); });
      ctx.defer(() => { ctx.slots.delete("rowMount"); sheet.remove(); });
    },
  };
  // Runs once every row region has drawn, except connectors.
  const marksRegion = {
    id: "review-marks", styleOrder: 1000, styles: ["review.css"],
    mount(ctx) {
      const root = ctx.requireSlot("z20Root"), side = sides[state.surface], shown = view(state.surface);
      ctx.defer(shown.collapse(root));
      for (const badge of change.badges ?? []) {
        const undo = [];
        const target = badge.musicId ? root.querySelector(`[data-z23-face="${badge.musicId}"]`) : root.querySelector(`[data-next-card-slot="${badge.slotId}"][data-slot]`);
        // The older side may not have it yet; the marked side always does.
        if (!target && side.older) throw new Error("Review mark target missing or repeated: " + badge.text);
        if (!target) continue;
        addBadge(el, target, badge, undo);
        ctx.defer(() => { while (undo.length) undo.pop()(); });
      }
      ctx.defer(mountMarks(root, side.marks));
      const mounted = extras.get(state.surface).mount(root, shown);
      ctx.defer(mounted.dispose);
      return mounted.ready;
    },
  };
  const lateRegion = {
    id: "review-overlay-marks", styleOrder: 1001, styles: ["review-marks.css"],
    mount(ctx) { ctx.defer(mountOverlayMarks(ctx.requireSlot("z20Root"), sides[state.surface].marks)); },
  };
  const chosen = ROW_REGIONS.map(id => {
    const region = regions.find(item => item.id === id);
    if (!region) throw new Error("The script page no longer has the region " + id);
    return region;
  });
  const connectors = chosen.findIndex(region => region.id === "z34-connectors");
  // Brackets added by the marks can move a line of words, so connectors measure after them.
  const rowRegions = [...chosen.filter((_, at) => at !== connectors), chosen[connectors]];
  const ordered = [stageRegion, ...rowRegions.slice(0, -1), marksRegion, rowRegions.at(-1), lateRegion];
  const compact = document.defaultView.matchMedia("(max-width: 1024px)");
  const runtime = createRegionRuntime({ document, frame: host, status: null, compact,
    params: new URLSearchParams(), edits: undefined }, ordered);
  await loadStyles(document, runtime.prepare());
  const missing = rules.missing;
  const extras = new Map(Object.entries(sides).filter(([, side]) => side.document)
    .map(([surface, side]) => [surface, createReviewRows({ document, compact, regions: rowRegions, el, side, change, missing })]));

  const project = { projectId: (sides[newer].document ?? change.older)?.projectId };
  const headerContext = { mode: "local", role: "viewer", memberCount: null };
  const receipt = () => ({ project, headerContext, head: { projectId: project.projectId, revision: 1, digest: "",
    document: view(state.surface).document } });
  const drawn = () => { for (const root of [stage, ...[...extras.values()].flatMap(extra => extra.roots())]) afterRows(root); };
  let turn = Promise.resolve();
  function show(surface, force = false) {
    if (surface === state.surface && !force) return turn;
    state.surface = surface;
    paintTabs();
    turn = turn.then(async () => {
      const scroller = section.parentElement, top = scroller.scrollTop;
      await runtime.remount(receipt());
      drawn();
      scroller.scrollTop = top;
    });
    return turn;
  }
  function paintTabs() {
    for (const [surface, tab] of tabFor) {
      tab.setAttribute("aria-selected", String(surface === state.surface));
      // The combined result has no tab of its own, so the first tab stays in reach.
      tab.tabIndex = surface === state.surface || (state.surface === "RESULT" && surface === newer) ? 0 : -1;
    }
    source.textContent = { SCRIPT: "Current script", RESULT: "Script after reconciling",
      RESOLVE: change.resolveLabel ?? "Current Resolve · v" + version }[state.surface];
    if (!change.plain) panel.setAttribute("aria-labelledby", "review-tab-" + (state.surface === "RESULT" ? newer : state.surface) + suffix);
  }
  paint();
  paintTabs();
  return {
    section, change, answer, status: read, extras, sides,
    summary: change.summary ?? change.name,
    async open() {
      await runtime.loadStateStyles(receipt());
      for (const extra of extras.values()) await extra.load(project, headerContext);
      await runtime.mount(receipt());
      drawn();
    },
    focus: () => tabFor.get(state.surface === "RESULT" ? newer : state.surface).focus({ preventScroll: true }),
    settled: () => turn,
    close: () => { runtime.close(); for (const extra of extras.values()) extra.close(); },
  };
}

// A message above the rows: what state the whole review is in, and what can be done about it.
function statePanel(el, items, onAction) {
  const box = el("div", "state", "", { "data-review-state": "", role: "group", "aria-label": "Review status" });
  for (const item of items) {
    if (item.type === "action") {
      const button = el("button", "state-action", item.text);
      button.addEventListener("click", () => onAction(item.text));
      box.append(button);
    } else if (item.type === "progress") {
      const bar = el("div", "progress", "", { role: "img", "aria-label": "Progress: " + item.stages.map(stage => stage.name + " " + stage.state).join(", ") });
      for (const stage of item.stages) {
        const part = el("div", "progress-stage"), steps = el("div", "progress-steps");
        part.style.flexGrow = String(stage.steps.length);
        for (const step of stage.steps) steps.append(el("span", "progress-step", step.name, { "data-tone": step.state }));
        part.append(el("span", "progress-name", stage.name + " · " + stage.state), steps);
        bar.append(part);
      }
      box.append(bar);
    } else box.append(el("span", item.type === "count" ? "state-count" : "state-text", item.text, item.tone ? { "data-tone": item.tone } : {}));
  }
  return box;
}

// `change` is one change, or `changes` several on one screen. `panel` is an optional message above them.
export async function mountReview({ document, host, direction, change, changes = change ? [change] : [], panel = null, note = null, extra = null, afterRows = () => {} }) {
  const rules = DIRECTIONS[direction];
  if (!rules) throw new Error("Unknown review direction: " + direction);
  const el = elements(document);
  const announce = (name, detail) => host.dispatchEvent(new document.defaultView.CustomEvent(name, { bubbles: true, detail: { direction, ...detail } }));
  const scroller = el("div", "scroller", "", { "data-scroller": "1" });
  const footer = el("div", "footer", "", { "data-review-footer": "" });
  if (panel) scroller.append(statePanel(el, panel, action => announce("vera-review-action", { action })));
  host.append(scroller, footer);
  const items = [];
  const open = (one, index) => createChange({ document, host, direction, change: one, index, count: changes.length, el, afterRows, onAnswer: () => paint(),
    onAction: action => one.update?.action === action ? replace(index, { ...one, ...one.update.change, update: null }) : announce("vera-review-action", { action, change: one.id }) });
  // The row shown was changed again in the script: draw the change afresh from the newer script.
  async function replace(index, next) {
    const item = await open(next, index), old = items[index];
    await old.settled();
    old.close();
    old.section.replaceWith(item.section);
    items[index] = item;
    await item.open();
    paint();
    item.focus();
  }

  // Footer. The main button is inert: nothing is written anywhere.
  const decided = () => items.filter(item => !item.change.plain);
  const several = changes.filter(one => !one.plain).length > 1;
  const count = el("strong"), sub = el("span");
  const totals = el("p", "totals", "", { role: "status", id: "review-totals" });
  totals.append(count, sub);
  const primary = el("button", "primary", "", { "aria-describedby": "review-totals" });
  primary.addEventListener("click", () => {
    if (primary.getAttribute("aria-disabled") === "false") announce("vera-review-submit", { answers: decided().map(item => ({ id: item.change.id, ...item.status() })) });
  });
  const bulk = el("div", "bulk");
  if (direction === "outbound" && changes.some(one => !one.plain && !one.result && !one.blocked)) {
    bulk.setAttribute("role", "group");
    bulk.setAttribute("aria-label", "Bulk selection");
    for (const [text, value] of [["Select all safe", true], ["Clear all", false]]) {
      const button = el("button", "bulk-button", text);
      button.addEventListener("click", () => { for (const item of decided()) item.answer(value, false); });
      bulk.append(button);
    }
  }
  const middle = el("div", "place"), notes = [note, rules.note].filter(Boolean).map(text => el("span", "note", text));
  let at = 0;
  const steps = el("div", "steps"), list = el("div", "all", "", { role: "menu", "aria-label": `All ${rules.noun.toLowerCase()}s`, hidden: "" });
  const where = el("button", "where", "", { "aria-haspopup": "menu", "aria-expanded": "false" });
  const now = el("span", "now", "", { role: "status" });
  const arrows = [["‹ Previous", -1], ["Next ›", 1]].map(([text, step]) => {
    const button = el("button", "step", text);
    button.addEventListener("click", () => { if (items[at + step]) go(at + step); });
    return button;
  });
  const go = index => {
    at = index;
    const section = items[index].section;
    scroller.scrollTop += section.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    items[index].focus();
    paint();
  };
  const listing = opened => { list.hidden = !opened; where.setAttribute("aria-expanded", String(opened)); if (opened) list.querySelector("button")?.focus(); };
  if (several) {
    steps.append(...arrows);
    where.addEventListener("click", () => listing(list.hidden));
    middle.addEventListener("keydown", event => { if (event.key === "Escape" && !list.hidden) { listing(false); where.focus(); } });
    middle.append(where, list, now);
    scroller.addEventListener("focusin", event => {
      const index = items.findIndex(item => item.section.contains(event.target));
      if (index >= 0 && index !== at) { at = index; paint(); }
    });
  }
  middle.append(...notes);
  const buttons = el("div", "buttons");
  if (extra) {
    const button = el("button", "extra", extra);
    button.addEventListener("click", () => announce("vera-review-action", { action: extra }));
    buttons.append(button);
  }
  buttons.append(primary);
  footer.append(steps, middle, bulk, totals, buttons);

  const short = state => `${state.glyph} ${{ open: "Undecided", deferred: "Deferred", decided: "Decided" }[state.kind] ?? state.status}`;
  function paint() {
    const shown = decided();
    totals.hidden = primary.hidden = !shown.length;
    if (!shown.length) return;
    const states = shown.map(item => item.status());
    const text = reviewTotals(direction, states, { version: changes[0].version });
    count.textContent = text.count;
    sub.textContent = text.sub;
    primary.textContent = text.primary;
    primary.setAttribute("aria-disabled", String(!text.ready));
    if (!several) return;
    where.textContent = `${rules.noun} ${at + 1} of ${shown.length} · All ${rules.noun.toLowerCase()}s ▾`;
    now.replaceChildren(el("strong", "", shown[at].summary), el("span", "", short(states[at])));
    arrows[0].setAttribute("aria-disabled", String(!at));
    arrows[1].setAttribute("aria-disabled", String(at === shown.length - 1));
    list.replaceChildren(...shown.map((item, index) => {
      const button = el("button", "all-item", "", { role: "menuitem", ...(index === at ? { "aria-current": "true" } : {}) });
      button.append(el("span", "", String(index + 1)), el("strong", "", item.summary), el("span", "", short(states[index])));
      button.addEventListener("click", () => { listing(false); go(index); });
      return button;
    }));
  }

  if (!changes.length) await loadStyles(document, ["review.css", "review-marks.css"]); // A message with no rows.
  for (const [index, one] of changes.entries()) {
    const item = await open(one, index);
    items.push(item);
    scroller.append(item.section);
  }
  paint();
  for (const item of items) await item.open();
  host.dataset.state = "ready";
  return { items, settled: () => Promise.all(items.map(item => item.settled())), close: () => { for (const item of items) item.close(); } };
}
