// The host owns capability and exact geometry. This dialog only captures intent
// against a saved snapshot; it never invents handles or a replacement target.
const LEGACY = "resolve/native/simple/cross-dissolve";
const menuIds = (document) => document.scriptSettings?.transitionMenu ?? [LEGACY];
export function retainedTransition(document, effect) {
  const id = effect === "Cross Dissolve" ? LEGACY : effect === "Edge Wipe" ? "resolve/native/simple/13" : null;
  return id !== null && !menuIds(document).includes(id);
}
const name = (entry) => entry.descriptor?.effect ?? entry.id;
// Saved legacy intent may use exact rational seconds instead of frames.
const durationText = (settings) => settings.durationFrames !== undefined ? settings.durationFrames + " frames" :
  settings.durationSeconds ? Number((settings.durationSeconds.numerator / settings.durationSeconds.denominator).toFixed(3)) + " s" : "saved duration";
const HANDLE_REFUSAL = /handle|clip duration|source range/i;

export function createTransitionControls({ dialog, read, submit }) {
  const doc = dialog.ownerDocument;
  let opener, basis, projection, busy = false, generation = 0;
  let back = null;
  const heading = dialog.querySelector("h2");
  const content = dialog.querySelector("[data-transition-content]");
  const status = dialog.querySelector("[data-transition-status]");
  function node(tag, text, parent = content) {
    const item = doc.createElement(tag);
    if (text !== undefined) item.textContent = text;
    parent.append(item);
    return item;
  }
  function button(text, action, parent = content, disabled = false) {
    const item = node("button", text, parent);
    item.type = "button";
    item.disabled = disabled;
    item.addEventListener("click", action);
    return item;
  }
  function reset(title) {
    heading.textContent = title;
    content.replaceChildren();
    status.textContent = "";
  }
  let gapKey, editOpener;
  function close() {
    generation++;
    back = null;
    if (!dialog.open) return;
    dialog.close();
    if (opener?.isConnected) opener.focus();
    else if (gapKey) {
      const gap = [...doc.querySelectorAll("[data-row-gap]")].find(item => item.dataset.rowGap === gapKey);
      (gap?.querySelector(editOpener ? "[data-row-transition-edit]" : "[data-row-transition]") ??
        gap?.querySelector("[data-row-transition]") ?? gap?.querySelector("[data-row-add]"))?.focus();
    }
  }
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    if (busy) return;
    if (back) back(); else close();
  });
  dialog.querySelector("[data-transition-close]").addEventListener("click", () => {
    if (!busy) { if (back) back(); else close(); }
  });
  async function open(trigger, title, render, intent) {
    if (dialog.open || busy) return;
    opener = trigger;
    gapKey = trigger.closest("[data-row-gap]")?.dataset.rowGap;
    editOpener = trigger.matches("[data-row-transition-edit]");
    const current = ++generation;
    reset(title);
    status.textContent = "Reading saved transition menu…";
    dialog.showModal();
    try {
      const result = await read(intent);
      if (current !== generation || !dialog.open) return;
      basis = result.document;
      projection = result.projection;
      status.textContent = "";
      render();
    } catch (error) {
      if (current === generation && dialog.open) status.textContent = error.message;
    }
  }
  async function commit(command, label) {
    if (busy) return false;
    busy = true;
    const controls = [...dialog.querySelectorAll("button, input, select")].filter(item => !item.disabled);
    controls.forEach(item => { item.disabled = true; });
    status.textContent = "Saving…";
    try {
      const ok = await submit(basis, command, label);
      if (ok) { close(); return true; }
      status.textContent = "Change refused. Review the current saved script and try again.";
      return false;
    } catch (error) {
      status.textContent = error.message;
      return false;
    } finally {
      busy = false;
      controls.forEach(item => { item.disabled = false; });
    }
  }
  function menuCommand(menu, removals = []) {
    return { kind: "set_transition_menu", expectedMenu: [...menuIds(basis)], menu, removals };
  }
  function choices(entry, opening) {
    return entry.choices.filter(choice => choice.placement === (opening ? "opening" : "adjacent"));
  }
  function unavailable(entry, opening = false) {
    if (!entry.availability.available) return entry.availability.reason;
    const options = choices(entry, opening);
    if (!options.some(choice => choice.availability.available)) return options[0]?.availability.reason ?? "No qualified settings.";
    return "";
  }
  function renderMenu(focusId) {
    back = null;
    reset("Edit this project's menu…");
    const search = node("input");
    search.type = "search";
    search.placeholder = "Search verified transitions";
    search.setAttribute("aria-label", "Search verified transitions");
    const list = node("div");
    const editable = projection.transitionMenuEditable;
    if (!editable) status.textContent = projection.transitionMenuUnavailableReason;
    const { inMenu, outsideMenu } = projection.transitionMenu;
    const order = inMenu.map(entry => entry.id);
    function renderList() {
      list.replaceChildren();
      const matches = entry => name(entry).toLowerCase().includes(search.value.trim().toLowerCase());
      node("h3", "In this project's menu", list);
      if (!inMenu.length) node("p", "Cut only. Add a verified effect below.", list);
      for (const [index, entry] of inMenu.entries()) {
        if (!matches(entry)) continue;
        const row = node("div", undefined, list);
        row.className = "transition-menu-entry";
        row.dataset.transitionMenuId = entry.id;
        node("strong", name(entry), row);
        const reason = entry.availability.available ? "" : entry.availability.reason;
        if (reason) node("small", reason, row);
        const actions = node("div", undefined, row);
        for (const [delta, glyph, label] of [[-1, "↑", "Move up"], [1, "↓", "Move down"]]) {
          const target = index + delta;
          const move = button(glyph, () => {
            const next = [...order];
            [next[index], next[target]] = [next[target], next[index]];
            void commit(menuCommand(next), "Reorder transition menu");
          }, actions, !editable || target < 0 || target >= order.length);
          move.setAttribute("aria-label", label + " " + name(entry));
        }
        const remove = button("Remove", () => confirmRemoval(entry), actions, !editable);
        remove.setAttribute("aria-label", "Remove " + name(entry) + " from menu");
      }
      node("h3", "Verified, not in this menu", list);
      for (const entry of outsideMenu.filter(matches)) {
        const row = node("div", undefined, list);
        row.className = "transition-menu-entry";
        node("strong", name(entry), row);
        const reason = entry.availability.available ? "" : entry.availability.reason;
        if (reason) node("small", reason, row);
        const add = button("Add to menu", () => void commit(menuCommand([...order, entry.id]), "Add transition to menu"),
          row, !editable || Boolean(reason));
        add.setAttribute("aria-label", "Add " + name(entry) + " to menu");
      }
    }
    search.addEventListener("input", renderList);
    renderList();
    const restore = focusId && [...list.querySelectorAll("[data-transition-menu-id]")].find(item => item.dataset.transitionMenuId === focusId);
    (restore?.querySelector("button[aria-label^='Remove']") ?? search).focus();
  }
  function confirmRemoval(entry) {
    reset("Remove " + name(entry) + " from menu?");
    back = () => renderMenu(entry.id);
    const rows = [...basis.activeDraft.blocks, ...(basis.stash ?? []).flatMap(bundle => bundle.rows)];
    const find = id => rows.find(row => row.id === id);
    const label = id => find(id)?.text?.trim().slice(0, 80) || (id ? "Saved row " + id : "Black");
    const uses = (basis.rowTransitions ?? []).filter(intent => intent.effect === entry.descriptor?.effect).map(intent => ({
      intent: structuredClone(intent), fromVersion: find(intent.fromRowId)?.version ?? null,
      toVersion: find(intent.toRowId)?.version ?? null,
    }));
    const next = menuIds(basis).filter(id => id !== entry.id);
    node("p", uses.length ? "Keep existing uses, or explicitly change selected occurrences. Unselected uses keep their saved settings." : "No authored uses will change.");
    const selections = [];
    for (const { intent } of uses) {
      const row = node("label");
      row.className = "transition-menu-entry";
      node("span", label(intent.fromRowId) + " → " + label(intent.toRowId) + " · " + durationText(intent.settings), row);
      if (intent.state === "needs_review") node("small", "Needs review; replacement is unavailable.", row);
      const select = node("select", undefined, row);
      select.setAttribute("aria-label", "Action for " + label(intent.fromRowId) + " to " + label(intent.toRowId));
      select.dataset.transitionUse = intent.id;
      function option(value, text, disabled = false) {
        const item = node("option", text, select);
        item.value = value;
        item.disabled = disabled;
      }
      option("keep", "Keep existing");
      option("cut", "Change to Cut");
      for (const replacement of projection.transitionMenu.inMenu.filter(item => next.includes(item.id))) {
        const fixed = choices(replacement, !intent.fromRowId).find(choice => choice.settings.durationFrames === 24);
        const reason = fixed?.availability.available ? "" : fixed?.availability.reason ?? "No qualified replacement settings.";
        option(replacement.id, name(replacement) + " · 24 frames" +
          (replacement.descriptor?.effect === "Edge Wipe" ? " · Angle 180°" : "") + (reason ? " — " + reason : ""),
          Boolean(reason) || intent.state !== "active");
      }
      selections.push({ intent, select });
    }
    const actions = node("div");
    actions.className = "transition-menu-actions";
    const cancel = button("Cancel", back, actions);
    button("Keep existing and remove", () => void commit(menuCommand(next, [{ menuId: entry.id, expectedUses: uses, actions: [] }]),
      "Remove transition from menu"), actions);
    if (uses.length) {
      const change = button("Confirm selected changes", () => {
        const chosen = selections.filter(({ select }) => select.value !== "keep").map(({ intent, select }) => {
          if (select.value === "cut") return { transitionId: intent.id, kind: "cut" };
          const replacement = projection.transitionMenu.inMenu.find(item => item.id === select.value);
          return { transitionId: intent.id, kind: "replace", menuId: replacement.id, settings: choices(replacement, !intent.fromRowId).find(choice => choice.settings.durationFrames === 24 && choice.availability.available).settings };
        });
        void commit(menuCommand(next, [{ menuId: entry.id, expectedUses: uses, actions: chosen }]), "Remove transition from menu");
      }, actions, true);
      for (const { select } of selections) select.addEventListener("change", () => {
        change.disabled = !selections.some(item => item.select.value !== "keep");
      });
    }
    cancel.focus();
  }
  // Offer only host-validated exact alternatives no longer than the request.
  function offerRecoveries(recovery, entry, settings, retry, cutLabel, cut) {
    const offered = new Set();
    for (const alternative of entry?.recoveries ?? []) {
      if (alternative.durationFrames === settings.durationFrames && alternative.alignment === settings.alignment) continue;
      if (alternative.durationFrames > settings.durationFrames || offered.has(alternative.alignment)) continue;
      offered.add(alternative.alignment);
      const label = alternative.alignment === settings.alignment ? "Shorten to " + alternative.durationFrames + " frames" :
        "Align " + alternative.alignment + " · " + alternative.durationFrames + " frames";
      button(label, () => void retry(alternative), recovery);
    }
    button(cutLabel, cut, recovery);
  }
  function renderChooser(intent) {
    reset("Choose transition");
    const opening = !intent.fromRowId;
    const rows = basis.activeDraft.blocks;
    const to = rows.find(row => row.id === intent.toRowId);
    const from = rows.find(row => row.id === intent.fromRowId);
    if (!to || !opening && !from) { status.textContent = "The divider changed. Choose it again."; return; }
    const command = { ...intent, expectedToVersion: to.version, ...(from ? { expectedFromVersion: from.version } : {}) };
    button("Cut (no transition)", close);
    if (!projection.transitionMenuEditable) status.textContent = projection.transitionMenuUnavailableReason;
    if (projection.transitionMenuEditable && projection.legacyTransitionDefault) {
      node("p", "Current timing permits a logical Cross Dissolve, but the Build target is unverified.");
      button("Author Cross Dissolve intent (" + projection.legacyTransitionDefault.durationFrames + " frames)", () =>
        void commit(command, "Add transition"));
    }
    for (const entry of projection.transitionMenu.inMenu) {
      const row = node("div");
      row.className = "transition-menu-entry";
      const reason = unavailable(entry, opening);
      const options = choices(entry, opening);
      const supported = options.filter(choice => choice.availability.available);
      const duration = options.length > 1 && entry.descriptor?.effect !== "Edge Wipe" ? node("select", undefined, row) : null;
      if (duration) {
        duration.setAttribute("aria-label", name(entry) + " duration");
        for (const choice of options) {
          const option = node("option", choice.settings.durationFrames + " frames" +
            (choice.availability.available ? "" : " — " + choice.availability.reason), duration);
          option.value = String(choice.settings.durationFrames);
          option.disabled = !choice.availability.available;
        }
        // A logical default that is not qualified must not silently become
        // 24 frames. Require an explicit supported duration instead.
        if (!options[0]?.availability.available && supported.length) {
          const placeholder = node("option", "Choose duration…", duration);
          placeholder.value = "";
          duration.value = "";
        }
      }
      const selected = () => supported.find(choice => !duration || String(choice.settings.durationFrames) === duration.value);
      const recovery = node("div", undefined, row);
      const submitChoice = async settings => {
        recovery.replaceChildren();
        if (await commit({ ...command, choice: { menuId: entry.id, settings } }, "Add transition")) return;
        if (!dialog.open || !HANDLE_REFUSAL.test(status.textContent)) return;
        offerRecoveries(recovery, entry, settings, submitChoice, "Choose Cut instead", close);
      };
      const add = button(name(entry), () => {
        const choice = selected();
        if (choice) void submitChoice(choice.settings);
      }, row, !projection.transitionMenuEditable || Boolean(reason) || !selected());
      add.dataset.transitionChoice = entry.id;
      duration?.addEventListener("change", () => { add.disabled = !projection.transitionMenuEditable || !selected(); });
      if (!duration && supported.length) node("small", opening ? "24 frames · right" : "24 frames · centered · Angle 180°", row);
      if (reason) node("small", reason, row);
    }
    content.querySelector("button")?.focus();
  }
  function renderEdit(intent) {
    reset("Edit Cross Dissolve");
    const saved = basis.rowTransitions?.find(item => item.id === intent.transitionId);
    if (!saved || saved.effect !== "Cross Dissolve") { status.textContent = "The transition changed."; return; }
    node("p", "Edit the saved intent. Current timing and source handles are checked on Apply; Build still verifies delivery.");
    // The host resolves legacy rational durations from verified timing and
    // the placement's default alignment; never guess a frame rate here.
    const resolved = projection.transitionEditSettings;
    if (saved.settings.durationFrames === undefined) node("small", "Saved duration: " + durationText(saved.settings));
    const duration = node("input");
    duration.type = "number"; duration.min = "2"; duration.step = "2";
    duration.value = String(resolved?.durationFrames ?? saved.settings.durationFrames ?? "");
    duration.setAttribute("aria-label", "Duration in frames");
    const alignment = node("select");
    alignment.setAttribute("aria-label", "Alignment");
    for (const value of ["left", "center", "right"]) {
      const option = node("option", value, alignment);
      option.value = value;
    }
    alignment.value = resolved?.alignment ?? saved.settings.alignment ?? (intent.fromRowId ? "center" : "right");
    const entry = [...projection.transitionMenu.inMenu, ...projection.transitionMenu.outsideMenu]
      .find(item => item.descriptor?.effect === "Cross Dissolve");
    let recovery;
    const apply = async settings => {
      recovery.replaceChildren();
      if (await commit({ ...intent, settings }, "Edit transition")) return;
      if (!dialog.open || !HANDLE_REFUSAL.test(status.textContent)) return;
      offerRecoveries(recovery, entry, settings, apply, "Change to Cut",
        () => void commit({ ...intent, kind: "remove_row_transition" }, "Remove transition"));
    };
    button("Apply settings", () => void apply({ durationFrames: Number(duration.value), alignment: alignment.value }));
    recovery = node("div");
    duration.focus();
  }
  return {
    openMenu: trigger => open(trigger, "Edit this project's menu…", renderMenu),
    openChooser: (trigger, intent) => open(trigger, "Choose transition", () => renderChooser(intent), intent),
    openEdit: (trigger, intent) => open(trigger, "Edit Cross Dissolve", () => renderEdit(intent), intent),
    close,
  };
}
