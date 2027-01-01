import { canEditAuthoring } from "./authoring-role.js";
import { takesElement } from "./presenter-takes-grid.js";
import { syncPresenterTakesToolbar } from "./z11-row2.js";
import { attentionCount, importSummary, renderRecordingsList, rowCount, unavailable } from "./z82-recordings-list.js";

const POLL_MS = 1000;
const READ_ERROR = "Couldn’t read the import status.";
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

export function mountRecordings(ctx, { bar, body, done, before = done, back, reloadTakes, refreshRows, showImports }) {
  if (!canEditAuthoring(ctx.savedProject.headerContext?.role)) return;
  const { document, frame, savedProject: saved } = ctx;
  const view = document.defaultView;
  const add = (tag, cls, text) => takesElement(document, tag, cls, text);
  const makeButton = (label, handler) => {
    const control = add("button", "", label);
    control.type = "button";
    control.addEventListener("click", handler);
    return control;
  };
  const life = new AbortController();
  const path = "/authoring/projects/" + saved.project.projectId + "/presenter-import";
  const drafts = new Map();
  const hiddenRows = [];
  const gaps = [];
  const screen = add("div", "z82-import-screen");
  screen.setAttribute("data-preserve-on-resize", "");
  const toolbar = add("div", "z82-recordings");
  const announcement = add("span", "z82-takes-ready");
  announcement.setAttribute("role", "status");
  bar.querySelector("strong").after(announcement);

  const menu = add("div", "z82-recordings-menu");
  menu.id = "z82-recordings-menu";
  menu.hidden = true;
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Recordings");
  const toggle = makeButton("Recordings", () => menu.hidden ? openMenu() : closeMenu());
  toggle.setAttribute("aria-haspopup", "menu");
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", menu.id);
  const attention = makeButton("", openList);
  attention.className = "z82-recordings-warning";
  toolbar.append(toggle, attention, menu);
  bar.insertBefore(toolbar, before);

  const scope = add("div", "z82-recordings-scope");
  const scopeText = add("span", "");
  scopeText.setAttribute("role", "status");
  scope.append(scopeText, makeButton("Show all shoot days ✕", () => selectDay(null)));

  let snapshot, pending, reading, timer, message = "", selectedDay = null, showing = false, hasTakes = false;
  let choosing = false, statusError = "", readFailures = 0, actionVersion = 0, uncertain = false, newTakes = false;
  let days = new Map(), allRows = 0;
  let takesAttention = 0;
  const summary = () => importSummary(snapshot?.files ?? [], snapshot?.remainingMs);
  const dayName = day => {
    const label = date.format(new Date(day + "T00:00:00Z"));
    return [...days.keys()].some(other => other !== day && other.slice(5) === day.slice(5)) ? label + " " + day.slice(0, 4) : label;
  };

  function syncToolbar() {
    const { active, warnings, eta } = summary();
    const needsAttention = Math.max(warnings, takesAttention);
    const readyLabel = newTakes && !active.length && !needsAttention ? "✓ Takes ready" : "";
    const badge = active.length ? (eta ? eta.replace(/^About /u, "").replace(/ left$/u, "") : "Importing") : readyLabel;
    frame.dataset.takesImportBadge = badge;
    frame.dataset.takesImportTitle = active.length ? ["Importing recordings", eta].filter(Boolean).join(" · ") : "";
    syncPresenterTakesToolbar(frame);
    announcement.textContent = showing ? "" : readyLabel;
    attention.hidden = showing || needsAttention === 0;
    attention.textContent = needsAttention ? "⚠ " + needsAttention : "";
    attention.setAttribute("aria-label", "Recordings, " + attentionCount(needsAttention));
    toolbar.hidden = showing;
    done.textContent = showing ? "← Back to script" : "Done";
    const label = selectedDay ? "Recordings · " + dayName(selectedDay) : "Recordings";
    toggle.textContent = label + " ▾";
    toggle.setAttribute("aria-label", label);
    toggle.toggleAttribute("data-filtered", !!selectedDay);
  }

  function closeMenu(restoreFocus = true) {
    if (menu.hidden) return;
    menu.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    if (restoreFocus) toggle.focus();
  }
  function menuItem(label, handler, checked) {
    const item = makeButton(label, handler);
    item.setAttribute("role", checked === undefined ? "menuitem" : "menuitemradio");
    if (checked !== undefined) item.setAttribute("aria-checked", String(checked));
    item.tabIndex = -1;
    return item;
  }
  function openMenu(last = false) {
    menu.replaceChildren();
    if (days.size) {
      menu.append(add("div", "z82-menu-label", "Show rows with takes from"));
      const entry = (label, day, count) => {
        const item = menuItem(label, () => selectDay(day), day === selectedDay);
        item.append(add("span", "", rowCount(count)));
        menu.append(item);
      };
      entry("All shoot days", null, allRows);
      for (const [day, rows] of [...days].sort(([left], [right]) => left.localeCompare(right))) entry(dayName(day), day, rows.size);
      menu.append(add("p", "", "A matching row shows all its takes, from every day."));
    }
    if (snapshot?.files.length) menu.append(menuItem("Review recordings and sync…", openList));
    menu.append(menuItem("Add recordings…", openList));
    menu.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    const items = menu.querySelectorAll("button");
    items[last ? items.length - 1 : 0].focus();
  }
  toggle.addEventListener("keydown", event => {
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    openMenu(event.key === "ArrowUp");
  });
  toolbar.addEventListener("keydown", event => {
    if (menu.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu();
    } else if (event.key === "Tab") {
      closeMenu();
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && menu.contains(event.target)) {
      event.preventDefault();
      const items = [...menu.querySelectorAll("button")];
      const index = items.indexOf(document.activeElement);
      const next = { Home: 0, End: items.length - 1, ArrowDown: (index + 1) % items.length,
        ArrowUp: (index + items.length - 1) % items.length }[event.key];
      items[next].focus();
    }
  });
  document.addEventListener("pointerdown", event => {
    if (!toolbar.contains(event.target)) closeMenu(false);
  }, { signal: life.signal });

  // Keep the control the user is pressing connected until its click can fire.
  const presses = new Set();
  let renderAfterPress = false;
  function release(press) {
    presses.delete(press);
    if (renderAfterPress && !presses.size) view.setTimeout(() => {
      if (renderAfterPress && !presses.size && !life.signal.aborted) render();
    }, 0);
  }
  screen.addEventListener("pointerdown", event => {
    if (event.target.closest("button")) presses.add(event.pointerId);
  });
  screen.addEventListener("keydown", event => {
    if (event.target.closest("button") && (event.key === " " || event.key === "Enter")) presses.add(event.key);
  });
  const events = { signal: life.signal, capture: true };
  for (const type of ["pointerup", "pointercancel"]) document.addEventListener(type, event => release(event.pointerId), events);
  document.addEventListener("keyup", event => release(event.key), events);
  view.addEventListener("blur", () => { presses.clear(); release(); }, events);

  function selectDay(day) {
    selectedDay = day;
    closeMenu();
    refreshRows();
    toggle.focus({ preventScroll: true });
  }

  function clearRows() {
    for (const row of hiddenRows.splice(0)) delete row.dataset.z82Hidden;
    for (const gap of gaps.splice(0)) gap.remove();
    scope.remove();
  }
  function resetRows() {
    selectedDay = null;
    hasTakes = false;
    days = new Map();
    syncToolbar();
  }
  function filterRows(result, nodes) {
    const recordingDays = new Map(result.recordings.map(recording => [recording.recordingId, recording.shotOn]));
    days = new Map();
    hasTakes = false;
    for (const row of result.edit.rows) {
      if (row.takes.length) hasTakes = true;
      for (const { recordingId } of row.takes) {
        const day = recordingDays.get(recordingId);
        if (!day) continue;
        if (!days.has(day)) days.set(day, new Set());
        days.get(day).add(row.rowId);
      }
    }
    allRows = nodes.length;
    if (!days.has(selectedDay)) selectedDay = null;
    syncToolbar();
    const matching = days.get(selectedDay);
    if (!matching) return null;

    const day = dayName(selectedDay);
    scopeText.textContent = "Showing " + rowCount(matching.size) + " with takes from " + day;
    bar.after(scope);
    let count = 0, last;
    const endGap = () => {
      if (!count) return;
      const gap = add("div", "z82-recordings-gap", "⋯ " + rowCount(count) + " without takes from " + day);
      last.after(gap);
      gaps.push(gap);
      count = 0;
    };
    for (const node of nodes) {
      if (matching.has(node.dataset.rowband)) endGap();
      else {
        node.dataset.z82Hidden = "";
        hiddenRows.push(node);
        last = node;
        count++;
      }
    }
    endGap();
    return matching;
  }

  function render() {
    renderAfterPress = false;
    syncToolbar();
    if (!showing) return;
    const focus = screen.contains(document.activeElement) ? document.activeElement : null;
    const key = focus?.dataset.z82Action;
    const scroll = screen.scrollTop;
    renderRecordingsList(screen, { add, action, drafts, snapshot, message, statusError, choosing, pending, back, review, hasTakes,
      showSync(file) {
        drafts.set(file.fileId, file.sync?.nudgeFrames ?? 0);
        render();
        const target = [...screen.querySelectorAll("[data-z82-action]")].find(node =>
          node.dataset.z82Action.startsWith(file.fileId + "/") && !node.disabled && node.closest(".z82-sync"));
        target?.focus();
      } });
    screen.scrollTop = scroll;
    if (focus) focusAction(key);
  }
  function focusAction(key) {
    const next = [...screen.querySelectorAll("[data-z82-action]")].find(node => node.dataset.z82Action === key);
    (next && !next.disabled ? next : screen.querySelector("h2"))?.focus({ preventScroll: true });
  }
  function openList() {
    closeMenu(false);
    showing = true;
    showImports(true);
    body().append(screen);
    frame.dataset.takesImportOpen = "";
    render();
    focusAction();
    if (!summary().active.length) void read();
  }
  function hideList() {
    showing = false;
    screen.remove();
    delete frame.dataset.takesImportOpen;
    drafts.clear();
    presses.clear();
    render();
    showImports(false);
  }
  function review() {
    newTakes = false;
    takesAttention = 0;
    hideList();
    toggle.focus({ preventScroll: true });
    reloadTakes();
  }

  function schedule() {
    view.clearTimeout(timer);
    const retryUnknown = (!snapshot || uncertain) && statusError === READ_ERROR && readFailures <= 2;
    if (!life.signal.aborted && (snapshot?.busy || summary().active.length || retryUnknown)) {
      timer = view.setTimeout(read, readFailures ? 3 * POLL_MS : POLL_MS);
    }
  }
  async function request(suffix, method, data) {
    const response = await view.fetch(path + suffix, { method, credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { ...saved.requestHeaders, ...(data && { "content-type": "application/json" }) },
      ...(data && { body: JSON.stringify(data) }),
      signal: suffix.endsWith("/choose") ? life.signal : AbortSignal.any([life.signal, AbortSignal.timeout(12_000)]) });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(answer.error);
      error.status = response.status;
      throw error;
    }
    if (answer.schemaVersion !== "presenter-import-view/v1") throw new Error("Unexpected import response");
    return answer;
  }
  function accept(answer) {
    const before = new Map(snapshot?.files.map(file => [file.fileId, file]));
    const changed = answer.files.some(file => file.published && before.get(file.fileId)?.published?.analysisId !== file.published.analysisId);
    if (snapshot && answer.files.some(file => file.status === "done" && file.published && !before.get(file.fileId)?.published)) newTakes = true;
    snapshot = answer;
    const current = new Map(answer.files.map(file => [file.fileId, file]));
    for (const id of drafts.keys()) {
      const file = current.get(id);
      if (file?.status !== "done" && file?.status !== "check_sync") drafts.delete(id);
      else if (file.sync?.version !== before.get(id)?.sync?.version) drafts.set(id, file.sync?.nudgeFrames ?? 0);
    }
    if (changed && !showing) reloadTakes();
  }

  function read() {
    if (reading || life.signal.aborted) return reading;
    view.clearTimeout(timer);
    const version = actionVersion;
    reading = request("", "GET").then(answer => {
      if (life.signal.aborted || version !== actionVersion) return;
      statusError = "";
      readFailures = 0;
      uncertain = false;
      accept(answer);
    }).catch(error => {
      if (life.signal.aborted || version !== actionVersion) return;
      if ([401, 403, 404].includes(error.status) ||
          error.message === "presenter_import_unavailable" || error.message === "import_list_unreadable") {
        snapshot = undefined;
        statusError = unavailable;
      } else {
        statusError = READ_ERROR;
        readFailures++;
      }
    }).finally(() => {
      reading = null;
      if (life.signal.aborted) return;
      if (presses.size) renderAfterPress = true;
      else render();
      schedule();
    });
    return reading;
  }
  async function action(op, file, data) {
    const isChooser = op === "choose";
    if (life.signal.aborted || (isChooser ? choosing : pending)) return;
    if (isChooser) choosing = true;
    else pending = op;
    const focused = screen.contains(document.activeElement) ? document.activeElement.dataset.z82Action : null;
    message = "";
    render();
    try {
      const suffix = file ? "/files/" + file.fileId + "/" + op : "/" + op;
      const answer = await request(suffix, "POST", data);
      if (life.signal.aborted) return;
      if (isChooser && !file && answer.chosen?.added === 0 && answer.chosen.alreadyListed.length) {
        message = "Those files are already in Recordings.";
      }
      if (op === "sync" || op === "pair") drafts.delete(file.fileId);
      actionVersion++;
      uncertain = false;
      readFailures = 0;
      statusError = "";
      accept(answer);
      render();
    } catch (error) {
      if (life.signal.aborted) return;
      actionVersion++;
      uncertain = error.status === undefined || error.status >= 500 || error.status === 409;
      readFailures = 0;
      message = {
        presenter_import_unavailable: unavailable,
        file_chooser_unavailable: "This computer couldn’t open the file chooser.",
        file_chooser_open: "The file chooser is already open on this Mac.",
        choose_one_sound: "Choose one separate sound file for this clip.",
        not_separate_sound: "Choose a separate sound file for this clip.",
        sync_changed: "Someone changed this sync. Review the current sound and adjust it again if needed.",
        nudge_out_of_range: "That adjustment would move speech outside the recording. Try fewer frames.",
      }[error.message] ?? "VERA couldn’t make that change. Check the file’s status and try again.";
    } finally {
      // A read already in flight may predate the action. Read again after it settles.
      await reading;
      await read();
      if (isChooser) choosing = false;
      else pending = null;
      if (!life.signal.aborted) {
        const restore = document.activeElement === screen.querySelector("h2");
        render();
        if (restore && focused) focusAction(focused);
      }
    }
  }

  void read();
  ctx.defer(() => {
    life.abort();
    view.clearTimeout(timer);
    delete frame.dataset.takesImportBadge;
    delete frame.dataset.takesImportTitle;
    syncPresenterTakesToolbar(frame);
  });
  return {
    clearRows, filterRows, resetRows,
    setTakesAttention(count) {
      takesAttention = count ?? 0;
      syncToolbar();
    },
    openIfRunning() {
      if (summary().active.length) openList();
      else {
        newTakes = false;
        syncToolbar();
      }
    },
    close() {
      closeMenu(false);
      takesAttention = 0;
      hideList();
      resetRows();
    },
  };
}
