import { cancelVisualPicker } from "./z51-library-picker.js";
// #1982: Library, Stash, Comments, History and Sort rows open in place. The next view is read and
// styled while this one stays in use, and is then shown by one redraw of the page (app.js), so the
// script, its writer, the live connection and presence are never started again.
// Whatever cannot be shown safely in place is loaded, as every view was before.
import { canSort } from "./z56-sort-bar-model.js";
import { requestSortExit, sortingRequested } from "./z56-sorting.js";
import { addressParams, rememberViewState, row2Markers, row2Selected, row2Tab, row2TabMarkers, showsPrompter, sidebarPanel, takeViewState } from "./sidebar-navigation.js";

const viewKeys = ["panel", "stash-view", "z56-state", "float"];
const attempts = 5, askAgainMs = 40;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** What differs between two addresses: "panel", "float" and "sorting", or null if more than the view does. */
export function changedViews(project, from, to) {
  const rest = params => JSON.stringify([...params].filter(([key]) => !viewKeys.includes(key)).sort());
  if (rest(from) !== rest(to)) return null;
  const panel = params => row2Tab(row2Selected(project.headerContext?.role, sidebarPanel(params))) + " " + params.get("stash-view");
  const sorting = params => canSort(project) && sortingRequested(params);
  return new Set([["panel", panel], ["float", params => params.get("float")], ["sorting", sorting]]
    .filter(([, value]) => value(from) !== value(to)).map(([name]) => name));
}

/**
 * `page` is what app.js owns: project(), receipt(), trial(), sorting(open), redraw() and get().
 * redraw() ends in remount(), which takes the waiting view here and shows it.
 */
export function createViewSwitch({ view, frame, params, runtime, edits, page }) {
  const { document, history, location } = view;
  let turn = null, waiting = null, returning = null;
  let index = history.state?.veraView ?? 0;
  // The writer's place in the script while the Sorting list or the Prompter page stands in for it, also after a reload.
  let scriptTop = history.state?.scriptTop ?? 0;
  // The floating panel the Prompter page took the place of, for the way back.
  let under = history.state?.under ?? null;
  const note = () => history.replaceState({ ...history.state, veraView: index, scriptTop, under }, "");
  const arrived = takeViewState(view);
  if (arrived) history.replaceState({ ...history.state, ...arrived }, "");
  note();

  const locked = () => !!edits.state()?.restoreLocked;
  function load(destination, { replace, traverse, state }) {
    rememberViewState(view, destination, state);
    if (traverse) location.reload();
    else if (replace) location.replace(destination);
    else location.assign(destination);
    return false;
  }

  async function prepare(project, next, changed) {
    if (!changed.has("panel")) {
      await runtime.prepareView(project, next);
      return null;
    }
    // As a page load reads it, but for the script this page already has.
    const at = edits.state(), fresh = { project: project.project, headerContext: project.headerContext, scriptLocked: project.scriptLocked,
      localFiles: project.localFiles,
      head: at ? { ...project.head, document: at.document, revision: at.revision, digest: at.digest } : project.head };
    await runtime.prepareView(fresh, next, page.get());
    return fresh;
  }

  async function show(destination, options, own) {
    const next = addressParams(destination);
    if (sidebarPanel(next) !== "library" || sortingRequested(next)) cancelVisualPicker(edits, document);
    const project = page.project(), changed = project && changedViews(project, params, next);
    if (!changed || locked() || page.trial()?.read().abandoned) return load(destination, options);
    const sorting = canSort(project) && sortingRequested(next);
    // Without a writer nothing can be sorted, nor edited after Sorting: only a page load may bring one.
    if ((sorting || changed.has("sorting")) && !edits.state()) return load(destination, options);
    for (let attempt = 0; attempt < attempts; attempt++) {
      // An answer on its way to a comment still needs the panel that asked.
      while (page.receipt()?.commentsBusy?.()) await pause(askAgainMs);
      // Sorting starts from a saved script.
      if (sorting) await edits.settled();
      const project = await prepare(page.project(), next, changed);
      if (turn !== own) return false;
      const opening = waiting = { destination, options, next, changed, project, sorting };
      const shown = new Promise(resolve => { opening.shown = () => resolve(true); });
      // Any redraw takes the waiting view, so one already under way counts too.
      while (waiting === opening && !await page.redraw()) await pause(askAgainMs);
      if (opening.taken) return shown;
      if (turn !== own) return false;
      await pause(askAgainMs);
    }
    return load(destination, options);
  }

  /** Show `destination` in place, or load it. Resolves true once it is shown here; the latest request wins. */
  function open(destination, options = {}) {
    if (turn?.destination === destination) return turn.done;
    const own = turn = { destination };
    waiting = null;
    // "loading" lasts until everything the view reads has arrived (app.js finishLoad).
    frame.dataset.state = "loading";
    own.done = show(destination, options, own).catch(() => turn === own && load(destination, options))
      .finally(() => { if (turn === own) turn = null; });
    return own.done;
  }

  /** For remount(): the view this redraw opens, with its address and Sorting trial already in place. */
  function take() {
    const opening = waiting;
    waiting = null;
    if (!opening) return undefined;
    // A comment sent while this view was being read still needs the panel that asked, and a script that is
    // not saved yet cannot be sorted: the redraw is an ordinary one, and is asked for again.
    if (page.receipt()?.commentsBusy?.() || !page.sorting(opening.sorting)) return undefined;
    opening.taken = true;
    turn = null;
    const { destination, options, next, changed } = opening;
    const scroller = document.getElementById("next-page-scroller");
    const top = scroller?.scrollTop ?? 0;
    const prompting = showsPrompter(params);
    if (changed.has("sorting") ? opening.sorting : showsPrompter(next) && !prompting) scriptTop = top;
    if (showsPrompter(next) && !prompting) under = params.get("float") === "history" ? "history" : null;
    opening.scrollTop = !changed.has("sorting") ? top : opening.sorting ? 0 : scriptTop;
    // The Prompter page keeps the script as it was under it; only a reload there starts the script at its top.
    if (prompting && !showsPrompter(next) && top === 0) opening.scrollTop = scriptTop;
    const pressed = document.activeElement;
    opening.hadFocus = !!pressed && pressed !== document.body;
    opening.marker = pressed?.closest?.("#next-z11-row2") && row2Markers.find(marker => pressed.hasAttribute(marker));
    if (!opening.marker && prompting && !showsPrompter(next)) opening.marker = "data-prompter-btn";
    for (const key of [...params.keys()]) params.delete(key);
    for (const [key, value] of next) params.append(key, value);
    if (options.traverse) index = history.state?.veraView ?? index;
    else if (options.replace) history.replaceState({ ...history.state, ...options.state }, "", destination);
    else history.pushState({ ...options.state, veraView: ++index }, "", destination);
    note();
    return opening;
  }

  /** Focus lost with the view that had it goes to the control that now stands for it. */
  function focus({ hadFocus, marker, sorting }) {
    const active = document.activeElement;
    if (!hadFocus || active && active !== document.body) return;
    const find = name => name && document.querySelector(`#next-z11-row2 [${name}]`);
    const tab = row2Tab(row2Selected(page.project()?.headerContext?.role, sidebarPanel(params)));
    (find(marker) ?? find(sorting ? "data-oback" : row2TabMarkers[tab]))?.focus({ preventScroll: true });
  }

  // Back and Forward. The address has already changed; a question about pending work is asked
  // with the address of the view it is about.
  view.addEventListener("popstate", event => {
    const to = event.state?.veraView;
    if (returning) {
      const then = returning;
      returning = null;
      index = to ?? index;
      then();
      return;
    }
    const destination = location.href, project = page.project();
    if (project && changedViews(project, params, addressParams(destination))?.size === 0) {
      index = to ?? index;
      if (turn) { turn = null; waiting = null; page.ready(); }
      return;
    }
    const trial = page.trial()?.read(), delta = Number.isInteger(to) ? to - index : 0;
    const asks = !!trial && !trial.abandoned && (trial.pending || trial.busy || trial.stale);
    if (delta && (asks || locked())) {
      returning = asks ? () => requestSortExit(view, page.receipt(), () => history.go(delta)) : () => location.assign(destination);
      history.go(-delta);
      return;
    }
    void open(destination, { traverse: true });
  });

  return { open, take, focus, opening: () => !!turn };
}
