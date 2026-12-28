import { checkedPrompterPair, createdAt, defaultPrompterOptions, missingCameraWarnings, passageName, prompterChanges, prompterRequest,
  prompterRows, samePrompterHead, savedPrompterHead } from "./z77-prompter-model.js";
import { entryRange } from "./z75-recording.js";
import { plural, recordingRangeKey } from "./z75-recording-model.js";
import { recordingRead } from "./recording-read.js";
import { openAddress } from "./sidebar-navigation.js";
import { canEditAuthoring } from "./authoring-role.js";
import { drawNothingLeft, drawPickups, nothingChosen, placeNodes } from "./z77-pickups.js";
import { checkedPickups, chosenCount, otherWarnings, passageCount, pickupRequest, readNoMore, readToo, recordingStatusKey,
  unlabeledPassages } from "./z77-pickups-model.js";

// The toolbar's Prompter button (#2010) opens the project's own address with
// float=prompter; this region owns the page itself.
const preferences = new WeakMap();
export function mountPrompter(ctx) {
  const { document, frame } = ctx, view = document.defaultView;
  const shortcut = view.history.state?.recordingPrompter;
  let initialEntries = shortcut?.entries && new Set(shortcut.entries);
  let saved = ctx.savedProject;
  const projectId = saved.project.projectId;
  const remembered = preferences.get(frame);
  const options = remembered?.projectId === projectId ? remembered.options : defaultPrompterOptions();
  preferences.set(frame, { projectId, options });
  const el = (tag, cls, content) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (content !== undefined) node.textContent = content;
    return node;
  };
  const button = (label, action, cls) => {
    const node = el("button", cls, label);
    node.type = "button";
    if (action) node.addEventListener("click", action);
    return node;
  };
  const root = el("section", "z77-page");
  root.dataset.dfFamily = "z77-prompter";
  root.dataset.z77Prompter = "loading";
  root.setAttribute("aria-label", "Prompter script");
  const span = (cls, ...content) => { const node = el("span", cls); node.append(...content); return node; };
  const hidden = node => { node.setAttribute("aria-hidden", "true"); return node; };
  const bar = el("div", "z77-bar");
  bar.append(button("← Back to script", () => void close(), "z77-back"));
  const scroller = el("div", "z77-scroll"), column = el("div", "z77-column");
  const intro = el("div", "z77-intro"), heading = el("h1", "", "Prompter script");
  heading.tabIndex = -1;
  const about = el("p");
  intro.append(heading, about);
  // #2012: the whole script, or only what still needs recording. What is left out or added lasts while this page is open.
  let mode = null, choices = {}, shownPickups = null, warned = "", counted = null, answered = false;
  const pickupsMode = () => mode === "pickups";
  const modes = el("div", "z77-switch"), fullButton = button("Full script", () => void setMode("full")),
    pickupsButton = button("Pickups only", () => void setMode("pickups")), modeCount = el("span", "z77-switch-count");
  modes.setAttribute("role", "group");
  modes.setAttribute("aria-label", "What to read");
  pickupsButton.append(modeCount);
  modes.append(fullButton, pickupsButton);
  const group = el("div", "z77-options");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Prompter options");
  const warnings = el("div", "z77-warnings");
  warnings.hidden = true;
  const paper = el("div", "z77-paper"), paperHead = el("div", "z77-paper-head"), text = el("div", "z77-text");
  const basisText = span(""), chooseAll = button("Choose all", () => {
    // What was added beside a passage stays; everything left out comes back.
    choices = Object.fromEntries(Object.entries(choices).map(([id, { before, after }]) => [id, { before, after }]));
    change("check:" + shownPickups?.passages[0]?.id);
  }, "z77-all");
  paperHead.append(span("z77-title", span("", saved.project.title)), span("z77-date", basisText));
  paper.append(paperHead, text);

  const footer = el("div", "z77-actions"), facts = el("div", "z77-facts"), row = el("div", "z77-action-row");
  facts.id = "z77-facts";
  const create = button("Create prompter script", () => {
    if (create.getAttribute("aria-disabled") !== "true") void prepare(true);
  }, "z77-create");
  const retryPreview = button("Retry preview", () => { create.focus(); void prepare(false); }, "z77-quiet");
  create.setAttribute("aria-describedby", "s04-create-note");
  const noteText = span("", "Use this text in your teleprompter. VERA keeps the companion data for matching recorded takes later.");
  const lastMade = span(""), note = span("z77-note-line", noteText, lastMade);
  note.id = "s04-create-note";
  const createdText = span(""), createdScope = span("z77-created-scope"),
    created = span("z77-created", span("z77-created-when", hidden(span("", "✓")), " ", createdText), createdScope);
  const spacer = span("z77-spacer");
  const download = button("Download prompter text", () => saveFile("text"), "z77-quiet");
  const copy = button("Copy prompter text", () => void copyText(), "z77-quiet");
  const caret = hidden(span("", "▸")), details = el("button", "z77-details");
  details.type = "button";
  details.setAttribute("aria-controls", facts.id);
  details.append(caret, "Technical details");
  details.addEventListener("click", () => showFacts(!facts.isConnected));
  const status = span("z77-status"), live = span("z77-sr");
  live.setAttribute("role", "status");
  row.append(create, note);
  footer.append(row);
  column.append(intro, modes, group, warnings, paper);
  scroller.append(column);
  root.append(bar, scroller, footer, live);
  const more = new view.ResizeObserver(() => paper.toggleAttribute("data-more", text.scrollHeight > text.clientHeight));
  more.observe(text);
  ctx.defer(() => more.disconnect());
  // The script under this page keeps the height it was read at, so it keeps its place too.
  const height = document.getElementById("next-body-row")?.offsetHeight;
  if (height) frame.style.setProperty("--z77-script-height", height + "px");
  frame.append(root);
  const ready = [created, spacer, download, copy, details];
  const setCreate = on => create.setAttribute("aria-disabled", String(!on));
  // As in S04, what only a created script has isn't on the page before then.
  function showFacts(open) {
    if (open) footer.prepend(facts); else facts.remove();
    details.setAttribute("aria-expanded", String(open));
    caret.textContent = open ? "▾" : "▸";
  }

  let waiting = 0, pending, generation = 0, disposed = false, prepared = null, basis = null;
  let creation = null;
  const head = () => savedPrompterHead(saved, ctx.edits);
  const currentPair = () => samePrompterHead(prepared, head()) ? prepared : null;
  const setStatus = (message, failed = false) => {
    live.textContent = status.textContent = message;
    status.toggleAttribute("data-failed", failed);
    if (message) row.append(status); else status.remove();
  };
  const clearReady = () => {
    prepared = null;
    retryPreview.remove();
    for (const node of ready) node.remove();
    create.after(note);
    facts.replaceChildren();
    showFacts(false);
    setStatus("");
  };
  const clearText = () => {
    text.replaceChildren();
    shownPickups = null;
    warned = "";
    chooseAll.remove();
    warnings.replaceChildren();
    warnings.hidden = true;
  };

  // Only one explanation is open at a time, as in S04.
  let explained = null;
  function option(key, name, label, explanation, isOn, toggle) {
    const holder = el("div", "z77-option"), id = "s04-desc-" + name;
    const mark = el("span"), choice = button("", toggle, "z77-pill");
    choice.setAttribute("role", "checkbox");
    choice.setAttribute("aria-describedby", id);
    choice.append(hidden(span("", mark)), " ", span("", label));
    const draw = () => {
      choice.setAttribute("aria-checked", String(isOn()));
      mark.textContent = isOn() ? "✓" : "";
    };
    const info = button("", () => explain(explained === hide ? null : show), "z77-info");
    info.append(hidden(span("", "i")));
    const description = span("z77-sr", span("", explanation));
    description.id = id;
    const popup = el("div", "z77-popup", explanation);
    popup.setAttribute("role", "note");
    const named = open => {
      info.setAttribute("aria-expanded", String(open));
      info.setAttribute("aria-label", (open ? "Hide" : "Show") + " what “" + label + "” does");
    };
    const hide = () => { popup.remove(); named(false); };
    const show = () => { holder.append(popup); named(true); return hide; };
    named(false);
    draw();
    holder.append(choice, info, description);
    group.append(holder);
    return { choice, draw, holder };
  }
  function explain(show) {
    explained?.();
    explained = show?.() ?? null;
  }
  root.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !explained) return;
    event.stopPropagation();
    explain(null);
  });
  function setting(key, name, label, explanation) {
    const { draw, holder } = option(key, name, label, explanation, () => options[key], () => {
      options[key] = !options[key];
      draw();
      void prepare(false);
    });
    return holder;
  }
  setting("includeNonSpokenAnnotations", "ann", "Non-spoken annotations",
    "Controls bracketed non-spoken items such as [PAUSE] and [SAY: …]. Spoken wording is identical either way.");
  setting("includeSectionNavigation", "sec", "Section labels",
    "Controls optional bracketed section labels such as [SECTION: Why the Signal Changes]. Spoken wording is identical either way.");
  // Nothing simplifies camera changes yet, so this is S04's own "off" and says so.
  const simplify = option("", "simp", "Simplify brief camera changes",
    "Changes only the displayed and exported [OC] and [VO] markers. Narration is never rewritten or deleted and camera assignments in the script do not change. A brief change is an island of five spoken words or fewer that begins and ends inside one sentence and is surrounded by the same camera state; both markers are then omitted and the sentence reads under the surrounding state. Sentence and paragraph boundaries, one-way changes, longer islands, and unassigned states are never simplified.",
    () => false, undefined);
  simplify.choice.setAttribute("aria-disabled", "true");
  // In its place on Pickups only, so there are still three options.
  const context = setting("includeContext", "ctx", "Lines before and after",
    "Shows and copies the sentence before and after each passage, so the presenter knows what comes around it. In the copied text they are marked [B: …] and [A: …]. They aren’t read.");

  function showText(pair) {
    text.replaceChildren(...prompterRows(pair.text, missingCameraWarnings(pair)).map(parts => {
      const line = el("p", "z77-row");
      line.append(...parts.map(part => {
        if (part.kind === "spoken") return part.text;
        const cue = part.text.slice(1, -1), node = el("span", "z77-cue", cue);
        node.dataset.z77Cue = part.unresolved ? "unresolved" : part.kind;
        if (part.kind === "camera") node.setAttribute("aria-label", cue === "OC" ? "On camera" : "Voiceover");
        return node;
      }));
      return line;
    }));
  }

  function showCount() {
    // Two reasons to record one sentence are one passage, which only the list itself can tell.
    const list = recordingStatusKey(recording()?.status?.entries);
    if (shownPickups) counted = { head: basis, list, count: shownPickups.passages.length };
    const count = counted && counted.list === list && samePrompterHead(counted.head, head()) ? counted.count : recording()?.count ?? null;
    modeCount.textContent = count === null ? "" : String(count);
    pickupsButton.setAttribute("aria-label", "Pickups only" + (count === null ? "" : ", " + plural(count, "passage")));
  }
  /** Everything that depends on which script this is, before its words arrive. */
  function setMode(next) {
    if (mode === next) return;
    mode = next;
    explain(null);
    root.toggleAttribute("data-pickups", pickupsMode());
    fullButton.setAttribute("aria-pressed", String(!pickupsMode()));
    pickupsButton.setAttribute("aria-pressed", String(pickupsMode()));
    simplify.holder.remove();
    context.remove();
    group.append(pickupsMode() ? context : simplify.holder);
    group.hidden = false;
    create.textContent = pickupsMode() ? "Create pickup script" : "Create prompter script";
    basisText.textContent = pickupsMode() ? "Pickups" : "Based on the current script";
    describe();
    clearText();
    showCount();
    opened(prepare(false));
  }
  function describe() {
    const empty = shownPickups?.passages.length === 0;
    about.textContent = !pickupsMode() ? "Spoken wording in document order; anything not meant to be spoken appears in square brackets on export." :
      "Only what still needs recording, in script order." + (empty || !options.includeContext ? "" : " Grey lines are for context and aren’t read.");
    const last = pickupsMode() ? shownPickups?.lastPrompter : null;
    note.toggleAttribute("data-last-prompter", !!last);
    const actionNote = empty ? "Nothing to record." : pickupsMode() && shownPickups && nothingChosen(shownPickups) ?
      "Choose at least one passage to read." :
      "Use this text in your teleprompter. VERA keeps the companion data for matching recorded takes later.";
    noteText.textContent = !last || empty || nothingChosen(shownPickups) ? actionNote : "";
    lastMade.textContent = last ? (noteText.textContent ? " " : "") +
      "The last one was made " + createdAt(new Date(last.createdAt)) + "." +
      (last.count ? " " + prompterChanges(last.count) + " since then." : "") : "";
  }

  /** The control to focus once a choice has been drawn: its own successor, or the next best. */
  let focusNext = null;
  function change(...keys) {
    focusNext = keys;
    void prepare(false);
  }
  const act = {
    choose(id, on) { choices = { ...choices, [id]: { ...choices[id], excluded: !on } }; change("check:" + id); },
    add(passage, side) {
      choices = { ...choices, [passage.id]: { ...choices[passage.id], ...readToo(passage, side) } };
      change("drop:" + passage[side].id, "check:" + passage.id);
    },
    drop(passage, id) {
      choices = { ...choices, [passage.id]: { ...choices[passage.id], ...readNoMore(passage, id) } };
      change("add:" + id, "check:" + passage.id);
    },
  };

  function showPickups(script) {
    const held = root.contains(document.activeElement) ? document.activeElement : null;
    const keys = focusNext ?? (held?.dataset.z77Key ? [held.dataset.z77Key] : []), chose = focusNext !== null;
    // A choice made with the pointer must not leave a keyboard-only button showing.
    const ringed = !!held?.matches(":focus-visible");
    focusNext = null;
    const top = text.scrollTop, none = script.passages.length === 0;
    shownPickups = script;
    group.hidden = none;
    basisText.textContent = "Pickups · " + passageCount(script);
    if (!none && chosenCount(script) < script.passages.length) paperHead.append(chooseAll); else chooseAll.remove();
    placeNodes(text, none ? drawNothingLeft(el, script) : drawPickups(el, script, text.children, { showContext: options.includeContext, act }));
    text.scrollTop = top;
    showPickupWarnings(script);
    describe();
    showCount();
    if (chose) live.textContent = passageCount(script) + " chosen";
    // Only when the control that was used is gone: someone who has already moved on stays where they are.
    if (keys.length && !root.contains(document.activeElement)) {
      const next = keys.map(key => root.querySelector('[data-z77-key="' + CSS.escape(key) + '"]')).find(Boolean) ?? heading;
      next.focus({ preventScroll: !ringed, focusVisible: ringed });
    }
  }

  function showPickupWarnings(script) {
    const missing = unlabeledPassages(script), others = otherWarnings(script);
    root.dataset.z77Prompter = missing.length ? "pickups-missing-camera" : "pickups";
    // An alert is read out each time it is drawn, so the same one stays.
    const now = JSON.stringify([missing.map(({ passage, name }) => [passage.id, name]), others]);
    if (now === warned) return;
    warned = now;
    warnings.replaceChildren();
    if (missing.length) {
      const warning = el("div", "z77-warning");
      warning.setAttribute("role", "alert");
      warning.append(el("strong", "", missing.length === 1 ? "1 passage has no OC or VO yet" : missing.length + " passages have no OC or VO yet"));
      for (const { passage, name, item } of missing) {
        const buttons = el("div", "z77-warning-actions"), leave = button("Leave it out", () => act.choose(passage.id, false), "z77-goto");
        leave.setAttribute("aria-label", "Leave it out: “" + name + "”");
        buttons.append(button("Go to this passage in the script", () => void close(item), "z77-goto"), leave);
        warning.append(el("p", "", "If you include “" + name + "”, it’ll be labeled OC (on camera) for safety."), buttons);
      }
      warnings.append(warning);
    }
    for (const message of others) {
      const other = el("p", "z77-warning", message);
      other.setAttribute("role", "status");
      warnings.append(other);
    }
    warnings.hidden = !warnings.childElementCount;
  }

  function showWarnings(pair) {
    warnings.replaceChildren();
    const missing = missingCameraWarnings(pair);
    root.dataset.z77Prompter = missing.length ? "missing-camera" : "base";
    if (missing.length) {
      const warning = el("div", "z77-warning");
      warning.setAttribute("role", "alert");
      warning.append(el("strong", "", missing.length === 1 ? "1 passage has no OC or VO yet" : missing.length + " passages have no OC or VO yet"));
      for (const item of missing) {
        warning.append(el("p", "", (item.passage?.text ? "“" + passageName(item.passage.text) + "” " : "This passage ") +
          "will be labeled OC (on camera) for safety."));
        warning.append(button("Go to this passage in the script", () => void close(item), "z77-goto"));
      }
      warnings.append(warning);
    }
    for (const item of pair.warnings.filter(w => !missing.includes(w))) {
      const note = el("p", "z77-warning", item.message);
      note.setAttribute("role", "status");
      warnings.append(note);
    }
    warnings.hidden = !warnings.childElementCount;
  }

  // The page keeps the last text while it reads again, so nothing jumps, but a
  // prepared file is never offered for an older script or older options.
  function invalidate() {
    generation++;
    pending?.abort();
    pending = null;
    clearReady();
    root.dataset.z77Prompter = "loading";
    setCreate(false);
  }

  async function prepare(make) {
    view.clearTimeout(waiting);
    if (!mode) return;
    const pickups = pickupsMode();
    invalidate();
    const at = head();
    basis = at;
    if (!at || disposed) { clearText(); setStatus("Save your script before exporting."); awaitSaved(); return; }
    const own = ++generation, controller = new AbortController();
    answered = false;
    pending = controller;
    if (make) live.textContent = pickups ? "Creating pickup script…" : "Creating prompter script…";
    const shared = make && canEditAuthoring(saved.headerContext?.role) && !saved.headerContext?.archived;
    const request = pickups ? pickupRequest(at, options, choices) : prompterRequest(at, options);
    if (shared) {
      const key = JSON.stringify(request);
      if (creation?.key !== key) creation = { key, id: view.crypto.randomUUID() };
      Object.assign(request, { make: true, creationId: creation.id });
    }
    const isCurrent = () => !disposed && own === generation && samePrompterHead(at, head());
    try {
      const response = await view.fetch("/authoring/projects/" + encodeURIComponent(projectId) + "/prompter-export", {
        method: "POST", headers: { ...saved.requestHeaders, "Content-Type": "application/json" },
        credentials: "same-origin", redirect: "error", cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
        body: JSON.stringify(request),
      });
      if (!isCurrent()) return;
      if (!response.ok) throw Object.assign(Error("Prompter unavailable"), { status: response.status });
      const answer = await response.json(), pair = pickups ? checkedPickups(answer, at) : checkedPrompterPair(answer, at);
      if (!isCurrent()) return;
      if (pickups && initialEntries) {
        const visible = initialEntries;
        initialEntries = null;
        choices = Object.fromEntries(pair.passages
          .filter(passage => !passage.entries.some(entry => visible.has(recordingRangeKey(entry))))
          .map(({ id }) => [id, { excluded: true }]));
        // Preview the choices before offering Create, so excluded passages never flash selected.
        if (Object.keys(choices).length) return await prepare(false);
      }
      const made = make && (!pickups || pair.canCreate);
      if (made && shared && (typeof pair.createdAt !== "string" || !Number.isFinite(Date.parse(pair.createdAt)))) {
        throw Error("Prompter export has no saved date");
      }
      if (make) creation = null;
      setStatus("");
      if (pickups) showPickups(pair);
      else {
        showText(pair);
        showWarnings(pair);
      }
      setCreate(!pickups || pair.canCreate);
      create.toggleAttribute("data-off", pickups && !pair.canCreate);
      if (made) {
        prepared = pair;
        note.replaceWith(...ready);
        createdText.textContent = shared ? "Created " + createdAt(new Date(pair.createdAt)) : "Ready to copy or download";
        if (shared) void recording()?.refresh();
        const fact = (name, value) => span("z77-fact", span("", name), span("", value));
        createdScope.textContent = pickups ? "Pickups · " + plural(chosenCount(pair), "passage") : "Current script";
        const pickupFacts = () => [fact("Passages", passageCount(pair)), fact("Text identity", pair.textSha256)];
        facts.replaceChildren(fact("Source", "Current script · saved revision " + at.revision), fact("Script identity", at.digest),
          fact("Options", "annotations " + (options.includeNonSpokenAnnotations ? "on" : "off") +
            " · sections " + (options.includeSectionNavigation ? "on" : "off") +
            (pickups ? " · lines before and after " + (options.includeContext ? "on" : "off") : "")),
          // Takes are matched to the saved script itself, so a pickup script has no companion file.
          ...(pickups ? pickupFacts() : [fact("Text identity", pair.textSha256), fact("Sidecar identity", pair.sidecarSha256),
            button("Download companion data", () => saveFile("sidecar"), "z77-quiet")]));
        // The bar already shows it was created; this is for screen readers.
        live.textContent = pickups ? "Pickup script ready." : "Prompter script ready.";
      }
    } catch (error) {
      if (!isCurrent()) return;
      root.dataset.z77Prompter = "unavailable";
      // The script has only moved on: the page stays where it is until the newer one is read. Nothing older can be copied.
      if (make && error.status !== 409) setCreate(true);
      else {
        if (error.status !== 409) clearText();
        if (pickups) shownPickups = null;
        create.removeAttribute("data-off");
        create.after(retryPreview);
      }
      note.remove();
      setStatus(error.status === 409 ? "The saved script changed. Finish saving and try again." :
        "Could not read the saved script. Check your access and try again.", true);
    } finally {
      if (own === generation) {
        pending = null;
        // The script moved on while this was read, so read it again once it is saved.
        if (!disposed && root.dataset.z77Prompter === "loading") awaitSaved();
        else if (answered) catchUp();
      }
    }
  }

  // A hand-off between rows can hold the script as unsaved for a moment and says nothing when it ends.
  function awaitSaved() {
    view.clearTimeout(waiting);
    waiting = disposed ? 0 : view.setTimeout(() => { if (head()) void prepare(false); else awaitSaved(); }, 500);
  }
  function refresh() {
    const at = head();
    if (samePrompterHead(at, basis)) return;
    if (!at && !basis) return;
    void prepare(false);
  }
  function saveFile(kind) {
    const pair = currentPair();
    if (!pair) return;
    const url = view.URL.createObjectURL(new view.Blob([kind === "text" ? pair.text : pair.sidecarJson], {
      type: kind === "text" ? "text/plain;charset=utf-8" : "application/json;charset=utf-8",
    }));
    const link = el("a");
    link.href = url;
    link.download = (pickupsMode() ? "vera-pickups-r" : "vera-prompter-r") + pair.revision + (kind === "text" ? ".txt" : ".beats.json");
    link.click();
    view.setTimeout(() => view.URL.revokeObjectURL(url), 1000);
  }
  async function copyText() {
    const pair = currentPair();
    if (!pair) return;
    try { await view.navigator.clipboard.writeText(pair.text); if (!disposed) setStatus("Copied prompter text."); }
    catch { if (!disposed) setStatus("Could not copy. Download the prompter text instead."); }
  }
  async function close(item) {
    const url = new URL(view.location.href);
    url.searchParams.delete("float");
    // History, open over the script before, opens again. Going to a passage is going to the script.
    if (!item && view.history.state?.under) url.searchParams.set("float", view.history.state.under);
    const at = head();
    const state = !item && shortcut ? { recordingFilters: shortcut.filters } : undefined;
    if (!saved.openView) { openAddress(saved, view, url.href, state); return; }
    const shown = await saved.openView(url.href, { state });
    if (shown && !item && shortcut) frame.querySelector(".z75-prompter")?.focus({ preventScroll: true });
    if (!shown || !item || !samePrompterHead(at, head())) return;
    const entry = item.passage && entryRange(document, ctx.edits?.state?.()?.document ?? saved.head.document, {
      rowId: item.blockId, startTokenId: item.passage.startTokenId, endTokenId: item.passage.endTokenId,
    });
    const prose = entry?.prose ?? document.querySelector('[data-prose="' + CSS.escape(item.blockId) + '"]');
    prose?.focus({ preventScroll: true });
    if (entry) {
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(entry.range);
    }
    prose?.scrollIntoView({ block: "center" });
  }

  clearReady();
  ctx.onScriptRedraw?.(() => { saved = ctx.savedProject; follow(); refresh(); });
  ctx.defer(() => { disposed = true; view.clearTimeout(waiting); invalidate(); clearText(); root.remove(); });
  if (ctx.edits?.subscribe) ctx.defer(ctx.edits.subscribe(refresh));
  // It opens on Pickups only once anything has been recorded, and on the full script before that, or when nothing can say.
  const recording = () => recordingRead(saved);
  const opensOn = () => { const read = recording(); return read?.status ? read.status.nothingRecorded ? "full" : "pickups" : !read || read.failed ? "full" : null; };
  let opened = () => {};
  const initial = new Promise(resolve => { opened = resolve; });
  const start = () => {
    const first = shortcut?.mode ?? opensOn();
    if (!mode && first) setMode(first);
  };
  let stopReading = () => {};
  // A new shoot changes what is left to record without changing the script. What is shown is compared with the answer
  // itself: a shoot can follow a colleague's edit so closely that one answer brings both, after the edit was drawn alone.
  function catchUp() {
    // A read that failed is no answer: it still holds the one before.
    if (disposed || !pickupsMode() || !shownPickups || recording()?.failed) return;
    const current = recording()?.status;
    if (shownPickups.revision !== current?.script.revision) return;
    if (recordingStatusKey(shownPickups.needed) !== recordingStatusKey(current.entries)) void prepare(false);
    else if (recordingStatusKey(shownPickups.lastPrompter) !== recordingStatusKey(current.lastPrompter)) {
      showPickups({ ...shownPickups, lastPrompter: current.lastPrompter });
    }
  }
  const follow = () => {
    stopReading();
    stopReading = recording()?.subscribe(() => {
      start();
      showCount();
      // What is being read now may be from before this answer or after it, so it is compared once it is here.
      if (pending) answered = true; else catchUp();
    }) ?? (() => {});
  };
  // Until it is known what this opens on, it says so; either script can be chosen at once.
  setCreate(false);
  group.hidden = true;
  setStatus("Loading…");
  follow();
  ctx.defer(() => { stopReading(); opened(); });
  start();
  ctx.readyAfter?.(initial);
  heading.focus({ preventScroll: true });
}
