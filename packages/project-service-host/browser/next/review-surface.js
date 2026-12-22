// The Resolve review screen: a left panel, change marks and a footer around the live
// script rows. The rows are the script page's own regions, mounted read-only and
// unmodified. Pilot for #138 (inbound) and #128 (outbound); the app does not link here yet.
import { regions } from "./regions-index.js";
import { createRegionRuntime, loadStyles } from "./region-runtime.js";
import { instantiate as page } from "./dfz-page-shell.generated.js";
import { instantiate as body } from "./dfz-doc-body-shell.generated.js";
import { mountMarks } from "./review-marks.js";
import { createOldPlace, reviewWindow } from "./review-rows.js";

// The parts of the script page that draw rows. No header, Library, menus or editing.
export const ROW_REGIONS = ["z20-rows", "z21-narration", "z22-annotations", "z23-music-brackets", "z30-on-camera",
  "z32-cards", "z31-footage", "z33-graphics", "z34-connectors", "z35-visual-chrome"];

export const DIRECTIONS = {
  inbound: { surfaces: ["RESOLVE", "SCRIPT"], caption: "Choose outcome",
    note: "Current Resolve is not changed by this review.", viewing: "Viewing never changes your chosen outcome." },
  outbound: { surfaces: ["SCRIPT", "RESOLVE"], caption: "Include in timeline v4", note: "",
    viewing: "Viewing never changes your selection." },
};
const CHOICES = ["Accept Resolve", "Keep current script", "Defer"];
const SOURCE = { SCRIPT: "Current script", RESOLVE: "Current Resolve · v3" };

// What the panel and footer say. Pure, so the wording is testable without a browser.
export function reviewStatus(direction, answer, text) {
  if (direction === "inbound") {
    const decided = CHOICES.includes(answer);
    return {
      glyph: !decided ? "○" : answer === "Defer" ? "◐" : "✓",
      tone: !decided ? "open" : answer === "Defer" ? "defer" : "good",
      status: !decided ? "Undecided" : answer === "Defer" ? "No change this review. This difference remains unresolved."
        : answer === "Accept Resolve" ? text.accept ?? answer : answer,
      after: [], count: (decided ? 0 : 1) + " to decide", sub: answer === "Defer" ? "1 deferred" : "",
      primary: "Reconcile script", ready: decided,
    };
  }
  return {
    glyph: answer ? "✓" : "–", tone: answer ? "good" : "quiet", status: answer ? "Selected" : "Skipped",
    after: answer ? [text.plan] : [...(text.skipped ? [text.skipped] : []), "Resolve keeps current. Difference stays outstanding."],
    count: answer ? "1 selected" : "0 selected · 1 skipped · 0 blocked", sub: "Creates v4 · v3 is not changed",
    primary: "Update timeline", ready: answer,
  };
}

export async function mountReview({ document, host, direction, change, afterRows = () => {} }) {
  const rules = DIRECTIONS[direction];
  if (!rules) throw new Error("Unknown review direction: " + direction);
  const newer = rules.surfaces[0];
  const el = (tag, name, text, attributes = {}) => {
    const node = document.createElement(tag);
    if (name) node.className = "review-" + name;
    if (text) node.textContent = text;
    if (tag === "button") node.type = "button";
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };
  const state = { surface: newer, answer: direction === "outbound" ? true : null, before: false, after: false };

  const scroller = el("div", "scroller", "", { "data-scroller": "1" });
  const section = el("section", "change", "", { "aria-label": "Change 1: " + change.summary });
  const rail = el("div", "rail");
  const stage = el("div", "stage", "", { id: "review-stage", role: "tabpanel" });
  const footer = el("div", "footer", "", { "data-review-footer": "" });
  section.append(rail, stage);
  scroller.append(section);
  host.append(scroller, footer);

  // Panel
  const tabs = el("div", "tabs", "", { role: "tablist", "aria-label": "Viewing surface for this change. " + rules.viewing });
  const tabFor = new Map(rules.surfaces.map(surface => {
    const tab = el("button", "tab", surface, { role: "tab", id: "review-tab-" + surface, "aria-controls": "review-stage" });
    tab.addEventListener("click", () => show(surface));
    tab.addEventListener("keydown", event => {
      const index = rules.surfaces.indexOf(surface), last = rules.surfaces.length - 1;
      const next = { ArrowRight: index === last ? 0 : index + 1, ArrowDown: index === last ? 0 : index + 1,
        ArrowLeft: index ? index - 1 : last, ArrowUp: index ? index - 1 : last, Home: 0, End: last }[event.key];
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
  const consequence = el("span", "after", "", { id: "review-after" });
  decision.append(el("span", "caption", rules.caption, { "aria-hidden": "true" }));
  const answers = new Map();
  let include;
  const answer = (value, surface) => { state.answer = value; paint(); if (surface) show(surface); };
  if (direction === "inbound") {
    const group = el("div", "choices", "", { role: "group", "aria-label": "Choose outcome: " + change.summary });
    for (const choice of CHOICES) {
      const button = el("button", "choice", choice);
      if (choice === "Defer") button.setAttribute("data-defer", "");
      button.addEventListener("click", () => answer(choice,
        { "Accept Resolve": "RESOLVE", "Keep current script": "SCRIPT" }[choice]));
      answers.set(choice, button);
      group.append(button);
    }
    decision.append(group);
  } else {
    const label = el("label", "include");
    include = el("input", "", "", { type: "checkbox", "aria-describedby": "review-after" });
    include.addEventListener("change", () => answer(include.checked, include.checked ? "SCRIPT" : "RESOLVE"));
    label.append(include, el("span", "", "Include this update"));
    decision.append(label);
  }
  decision.append(status, consequence);
  const lines = [change.relation, direction === "outbound" && change.edits].filter(Boolean).map(text => el("span", "line", text));
  rail.append(el("span", "name", change.name), el("span", "summary", change.summary), viewing, source, ...lines, decision);

  // Footer. The main button is inert in the pilot: nothing is written anywhere.
  const count = el("strong"), sub = el("span");
  const totals = el("p", "totals", "", { role: "status", id: "review-totals" });
  totals.append(count, sub);
  const primary = el("button", "primary", "", { "aria-describedby": "review-totals" });
  primary.addEventListener("click", () => {
    if (primary.getAttribute("aria-disabled") === "false") host.dispatchEvent(new document.defaultView.CustomEvent("vera-review-submit", {
      bubbles: true, detail: { direction, answer: state.answer } }));
  });
  const bulk = el("div", "bulk");
  if (direction === "outbound") {
    bulk.setAttribute("role", "group");
    bulk.setAttribute("aria-label", "Bulk selection");
    for (const [text, value] of [["Select all safe", true], ["Clear all", false]]) {
      const button = el("button", "bulk-button", text);
      button.addEventListener("click", () => answer(value));
      bulk.append(button);
    }
  }
  footer.append(el("span", "note", rules.note), bulk, totals, primary);

  function paint() {
    const now = reviewStatus(direction, state.answer, change);
    glyph.textContent = now.glyph;
    status.dataset.tone = now.tone;
    words.textContent = now.status;
    consequence.replaceChildren(...now.after.map(text => el("span", "", text)));
    for (const [choice, button] of answers) button.setAttribute("aria-pressed", String(choice === state.answer));
    if (include) include.checked = state.answer;
    count.textContent = now.count;
    sub.textContent = now.sub;
    primary.textContent = now.primary;
    primary.setAttribute("aria-disabled", String(!now.ready));
  }

  // Rows. One extra region gives the script page's regions somewhere to mount.
  const stageRegion = {
    id: "review-stage", styleOrder: 1,
    styles: ["dfz-page-shell.generated.css", "dfz-doc-body-shell.generated.css"],
    mount(ctx) {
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
      // A moved or removed row always shows its neighbors, so it needs no "show row" bars.
      if (change.structure) column.append(rows);
      else column.append(context("before", "↑ Show row before"), rows, context("after", "↓ Show row after"));
      sheet.append(column);
      stage.append(sheet);
      ctx.slots.set("rowMount", rows);
      ctx.onResize(() => { for (const node of [sheet, rows]) node.setAttribute("data-df-variant", ctx.viewport()); });
      ctx.defer(() => { ctx.slots.delete("rowMount"); sheet.remove(); });
    },
  };
  // Runs last, once every row region has drawn.
  const marksRegion = {
    id: "review-marks", styleOrder: 1000, styles: ["review.css"],
    mount(ctx) {
      const root = ctx.requireSlot("z20Root");
      ctx.defer(view(state.surface).collapse(root));
      if (state.surface !== newer) return undefined;
      ctx.defer(mountMarks(root, change.marks));
      if (!oldPlace) return undefined;
      const mounted = oldPlace.mount(root);
      ctx.defer(mounted.dispose);
      return mounted.ready;
    },
  };
  const chosen = ROW_REGIONS.map(id => {
    const region = regions.find(item => item.id === id);
    if (!region) throw new Error("The script page no longer has the region " + id);
    return region;
  });
  const connectors = chosen.findIndex(region => region.id === "z34-connectors");
  // Brackets added by the marks can move a line of words, so connectors measure after them.
  const ordered = [stageRegion, ...chosen.filter((_, index) => index !== connectors), marksRegion, chosen[connectors]];
  const compact = document.defaultView.matchMedia("(max-width: 1024px)");
  const runtime = createRegionRuntime({ document, frame: host, status: null, compact,
    params: new URLSearchParams(), edits: undefined }, ordered);
  await loadStyles(document, runtime.prepare());
  const oldPlace = change.structure ? createOldPlace({ document, compact, change, el,
    regions: [...chosen.filter((_, index) => index !== connectors), chosen[connectors]] }) : null;

  const project = { projectId: change.newer.projectId };
  const headerContext = { mode: "local", role: "viewer", memberCount: null };
  const view = surface => reviewWindow(surface === newer ? change.newer : change.older, change, state);
  const receipt = () => ({ project, headerContext, head: { projectId: project.projectId, revision: 1, digest: "",
    document: view(state.surface).document } });
  const drawn = () => { for (const root of [stage, ...(oldPlace?.roots() ?? [])]) afterRows(root); };
  let turn = Promise.resolve();
  function show(surface, force = false) {
    if (surface === state.surface && !force) return turn;
    state.surface = surface;
    paintTabs();
    turn = turn.then(async () => {
      const top = scroller.scrollTop;
      await runtime.remount(receipt());
      drawn();
      scroller.scrollTop = top;
    });
    return turn;
  }
  function paintTabs() {
    for (const [surface, tab] of tabFor) {
      tab.setAttribute("aria-selected", String(surface === state.surface));
      tab.tabIndex = surface === state.surface ? 0 : -1;
    }
    source.textContent = SOURCE[state.surface];
    stage.setAttribute("aria-labelledby", "review-tab-" + state.surface);
  }
  paint();
  paintTabs();
  await runtime.loadStateStyles(receipt());
  await oldPlace?.load(project, headerContext);
  await runtime.mount(receipt());
  drawn();
  host.dataset.state = "ready";
  return { settled: () => turn, close: () => { runtime.close(); oldPlace?.close(); } };
}
