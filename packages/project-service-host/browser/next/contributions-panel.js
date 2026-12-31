// #779: presentation only. The adapter owns evidence, authorization, filtering
// and durable review. This module never derives a cutoff from visible rows.
const ranges = [
  ["rev", "Since last reviewed"], ["visit", "Since last visit"],
  ["d1", "Past 24 hours"], ["d7", "Past 7 days"],
  ["all", "All time"], ["custom", "Custom range"],
];
const defaultRemoved = range => ["rev", "visit", "d1"].includes(range);
let instance = 0;

export function mountContributionsPanel({
  root, projection, role, setFilter, acknowledge, focusTarget,
  autoOpen = true, sorting = false, externalTrigger, onTrail = () => {},
  // The page's own words for a change's place, its order down the page, and what the reader replaced.
  placeOf = ref => ref.label, orderOf, replacedOf, nameOf, firstName = person => person.displayName.trim().split(/\s+/)[0],
}) {
  const doc = root.ownerDocument;
  const name = "contributions-range-" + ++instance;
  const panel = doc.createElement("div");
  panel.className = "contributions-panel";
  root.append(panel);
  let latestProjection = projection, latestCount = projection.pendingCount;
  let choice = null, range = "rev", actorId = null, showRemoved = true;
  let from = "", to = "", timeframeOpen = false, index = 0;
  let frozen = null, reviewed = null, busy = false, reviewMessage = "", filterError = "";
  let unconfirmedReview = null;
  let disposed = false, filterVersion = 0, awaitingProjection = false;

  const open = () => !sorting && (choice ?? (autoOpen && latestCount > 0));
  const capture = () => {
    if (open() && projection.pendingCount > 0 && !frozen && projection.boundaryToken &&
        projection.boundaryToken !== reviewed) {
      frozen = projection.boundaryToken;
    }
  };
  const dates = () => {
    if (range !== "custom") return { from: null, to: null, valid: true };
    const start = Date.parse(from), end = Date.parse(to);
    if (!from || !to || !Number.isFinite(start) || !Number.isFinite(end) || start > end) {
      return { from: null, to: null, valid: false };
    }
    // datetime-local is minute precision, and both endpoints are inclusive.
    return { from: new Date(start).toISOString(), to: new Date(end + 59999).toISOString(), valid: true };
  };
  const filter = () => ({
    range, actorId, showRemoved, ...dates(), boundaryToken: frozen,
    active: open() && !!actorId && dates().valid,
  });
  const hasRangeProjection = () => !awaitingProjection && !filterError && dates().valid;
  // r36: other people by first name, then You.
  const authors = () => !hasRangeProjection() ? [] :
    projection.contributors.filter(person => range !== "rev" || person.actorId !== projection.selfActorId)
      .sort((a, b) => (a.actorId === projection.selfActorId) - (b.actorId === projection.selfActorId) || a.displayName.localeCompare(b.displayName));
  const inOrder = list => orderOf ? list.map(ref => [ref, orderOf(ref)]).sort((a, b) => a[1] - b[1]).map(([ref]) => ref) : list;
  const references = () => !open() || !actorId || !hasRangeProjection() ? [] :
    inOrder(projection.visibleReferences.filter(ref => ref.actorId === actorId && (showRemoved || !ref.removed)));
  const canReview = () => open() && (role === "editor" || role === "producer") &&
    range === "rev" && projection.pendingCount > 0 && !!frozen && frozen !== reviewed &&
    projection.coverage !== "unavailable" && !awaitingProjection;
  const node = (tag, text = "", className = "") => {
    const el = doc.createElement(tag);
    el.className = className;
    el.textContent = text;
    return el;
  };
  const button = (text, key, action, label = text) => {
    const el = node("button", text);
    el.type = "button";
    el.dataset.contributionControl = key;
    el.setAttribute("aria-label", label);
    el.addEventListener("click", action);
    return el;
  };
  const focus = key => {
    if (key === "toggle" && externalTrigger) externalTrigger()?.focus({ preventScroll: true });
    else [...panel.querySelectorAll("[data-contribution-control]")]
      .find(el => el.dataset.contributionControl === key)?.focus({ preventScroll: true });
  };

  function retireFrozen() {
    if (unconfirmedReview === frozen) {
      unconfirmedReview = null;
      reviewMessage = "";
    }
    reviewed = frozen;
    frozen = null;
  }

  function acceptProjection(next) {
    if (frozen && next.boundaryToken === frozen && next.pendingCount === 0) {
      // Another tab marked what is on show reviewed (#793). Go on to whatever has arrived since.
      retireFrozen();
      if (range === "rev" && latestProjection.boundaryToken !== reviewed) next = latestProjection;
    }
    projection = next;
    awaitingProjection = false;
    filterError = "";
    capture();
    if (actorId && !authors().some(person => person.actorId === actorId)) {
      actorId = null; index = 0;
    }
    index = Math.min(index, Math.max(0, references().length - 1));
  }
  /** Something on show is no longer pending in this newer look: another tab may have marked it reviewed. */
  function lostSome(next) {
    const left = new Set(next.visibleReferences.map(ref => ref.referenceId));
    return next.pendingCount !== projection.pendingCount && next.boundaryToken === frozen ||
      projection.visibleReferences.some(ref => !left.has(ref.referenceId));
  }
  function applyFilterResult(next) {
    const previousActor = actorId;
    acceptProjection(next);
    if (previousActor && !actorId) publish();
    else render();
  }
  function failFilter(version, quiet) {
    if (disposed || version !== filterVersion) return;
    // Nobody asked for this read. What is shown is still true of its own boundary.
    if (quiet && !awaitingProjection && !filterError) return;
    awaitingProjection = false;
    filterError = "Couldn’t load contributions. Try changing the filter again.";
    render();
  }
  // A caller can return a projection (including asynchronously), or publish
  // one via update(). Old asynchronous filter results cannot win a newer query.
  function publish(needsProjection = false, quiet = false) {
    if (disposed) return;
    if (needsProjection) awaitingProjection = true;
    const version = ++filterVersion;
    render();
    const requested = filter();
    // The adapter must not issue an unbounded custom read when valid is false.
    // It still receives inactive state so existing highlights can be cleared.
    try {
      const result = setFilter(requested);
      if (result && typeof result.then === "function") {
        Promise.resolve(result).then(next => {
          if (disposed || version !== filterVersion || !next) return;
          applyFilterResult(next);
        }, () => failFilter(version, quiet));
      } else if (result && !disposed && version === filterVersion) {
        applyFilterResult(result);
      }
    } catch {
      failFilter(version, quiet);
    }
  }
  function toggle() {
    if (sorting) return;
    choice = !open();
    if (choice) { frozen = null; acceptProjection(latestProjection); capture(); }
    timeframeOpen = false; reviewMessage = "";
    publish(choice && range !== "rev");
    focus("toggle");
  }
  function close() {
    choice = false; timeframeOpen = false; reviewMessage = "";
    publish(); focus("toggle");
  }
  function selectRange(next) {
    range = next; actorId = null; index = 0; showRemoved = defaultRemoved(next);
    publish(true);
  }
  function selectAuthor(id) {
    actorId = actorId === id ? null : id;
    index = 0; publish();
  }
  function navigate(delta) {
    const list = references();
    if (!list.length) return;
    index = (index + delta + list.length) % list.length;
    focusTarget(list[index]); render();
  }
  async function markReviewed() {
    if (!canReview() || busy) return;
    const token = frozen;
    busy = true; unconfirmedReview = null; reviewMessage = ""; render();
    try {
      const next = await acknowledge(token);
      if (disposed) return;
      // A successful write only acknowledges its exact submitted boundary.
      // Counts remain authoritative, including changes arriving during the save.
      reviewed = token;
      frozen = null; actorId = null; index = 0;
      ++filterVersion;
      if (next) { latestProjection = next; latestCount = next.pendingCount; acceptProjection(next); }
      else { awaitingProjection = true; }
      reviewMessage = "Marked reviewed. Anything later stays pending.";
    } catch (error) {
      if (disposed) return;
      if (error?.status === 0) {
        if (reviewed !== token) {
          unconfirmedReview = token;
          reviewMessage = "Couldn’t confirm your review. You can try again.";
        }
      } else {
        reviewMessage = "Couldn’t save your review. Nothing was marked reviewed. Try again.";
      }
    } finally {
      if (!disposed) { busy = false; publish(); }
    }
  }

  // The bar is drawn afresh as work arrives. Wait for a press to end, or its button would go from under it.
  let pressing = false, waiting = false;
  const released = () => {
    if (!pressing) return;
    pressing = false;
    setTimeout(() => { if (waiting) render(); });
  };
  panel.addEventListener("pointerdown", () => { pressing = true; });
  for (const type of ["pointerup", "pointercancel"]) doc.addEventListener(type, released, true);

  function render() {
    if (disposed) return;
    waiting = pressing;
    if (pressing) return;
    const previous = panel.contains(doc.activeElement) ? doc.activeElement.dataset.contributionControl : null;
    const children = [];
    const pending = latestCount;
    const expanded = open();
    // Sorting hides the bar, but the pending alert remains and is not an ack.
    const trigger = button("Show contributions", "toggle", toggle,
      "Show contributions" + (pending ? ", " + pending + " unreviewed changes by others" : ""));
    trigger.setAttribute("aria-expanded", String(expanded));
    trigger.disabled = sorting;
    trigger.hidden = sorting && pending === 0;
    if (pending) trigger.append(node("span", String(pending), "contributions-panel__badge contributions-panel__badge--green"));
    if (!externalTrigger) children.push(trigger);
    else externalTrigger()?.setAttribute("aria-expanded", String(expanded));
    if (!externalTrigger && sorting && pending) {
      children.push(node("span", "Highlights are paused while Sorting. Accept or Discard doesn’t mark anything reviewed.",
        "contributions-panel__paused"));
    }
    if (expanded) {
      const bar = node("section", "", "contributions-panel__bar");
      bar.setAttribute("aria-label", "Contributions");
      bar.dataset.cxbar = "B";
      const dismiss = button("✕", "close", close, "Hide the contributions bar. Nothing is marked reviewed.");
      dismiss.className = "contributions-panel__close";
      bar.append(dismiss);
      const top = node("div", "", "contributions-panel__line");
      top.append(node("strong", "See contributions"));
      for (const person of authors()) {
        const self = person.actorId === projection.selfActorId;
        const label = self ? "You" : firstName(person);
        const chip = button(label, "actor:" + person.actorId, () => selectAuthor(person.actorId),
          (self ? "You" : nameOf ? nameOf(person.actorId) : person.displayName) + ", " + person.count + " changes");
        chip.className = "contributions-panel__chip";
        chip.setAttribute("aria-pressed", String(actorId === person.actorId));
        chip.append(node("span", String(person.count), "contributions-panel__badge"));
        top.append(chip);
      }
      if (!authors().length && hasRangeProjection() && projection.coverage === "complete") {
        top.append(node("span", "Nothing in this range"));
      }
      const label = ranges.find(([key]) => key === range)[1];
      const rangeCount = range === "rev" ? projection.pendingCount : projection.rangeCount;
      const timeframe = button("", "timeframe", () => {
        timeframeOpen = !timeframeOpen; render(); focus("timeframe");
      }, "Timeframe: " + label + (rangeCount && hasRangeProjection() ? ", " + rangeCount + " changes" : ""));
      timeframe.setAttribute("aria-expanded", String(timeframeOpen));
      timeframe.append(node("span", label, "contributions-panel__range"));
      if (rangeCount && hasRangeProjection()) {
        const green = choice === null && range === "rev" && pending > 0;
        timeframe.append(node("span", String(rangeCount), "contributions-panel__badge" +
          (green ? " contributions-panel__badge--green" : "")));
      }
      const arrow = node("span", "▾");
      arrow.setAttribute("aria-hidden", "true");
      timeframe.append(arrow);
      top.append(timeframe);
      if (canReview()) {
        const ack = button(busy ? "Saving…" : "Mark all reviewed", "review", markReviewed);
        ack.className = "contributions-panel__review";
        ack.disabled = busy;
        top.append(ack);
      }
      bar.append(top);
      if (timeframeOpen) {
        const options = node("div", "", "contributions-panel__options");
        options.setAttribute("role", "radiogroup");
        options.setAttribute("aria-label", "Timeframe");
        for (const [key, text] of ranges) {
          const option = node("label", "");
          const input = node("input");
          input.type = "radio"; input.name = name; input.value = key; input.checked = range === key;
          input.dataset.contributionControl = "range:" + key;
          input.addEventListener("change", () => selectRange(key));
          option.append(input, doc.createTextNode(text)); options.append(option);
        }
        if (range === "custom") {
          for (const [key, value, caption] of [["from", from, "From"], ["to", to, "To"]]) {
            const field = node("label", caption);
            const input = node("input");
            input.type = "datetime-local"; input.value = value; input.dataset.contributionControl = key;
            input.addEventListener("change", () => {
              if (key === "from") from = input.value; else to = input.value;
              actorId = null; index = 0; publish(true);
            });
            field.append(input); options.append(field);
          }
        }
        bar.append(options);
      }
      if (!dates().valid) bar.append(node("p", "Choose both endpoints, with From no later than To."));
      else if (awaitingProjection) bar.append(node("p", "Loading contributions…"));
      if (projection.coverage !== "complete") {
        bar.append(node("p", projection.coverage === "partial" ?
          "Some contribution evidence is not available in this view." : "Contribution evidence is unavailable."));
      }
      const person = authors().find(item => item.actorId === actorId);
      if (person) {
        const list = references(), current = list[index];
        const nav = node("div", "", "contributions-panel__line contributions-panel__navigation");
        const position = node("span", (nameOf ? nameOf(actorId) : actorId === projection.selfActorId ? "You" : person.displayName) +
          " · change " + (list.length ? index + 1 : 0) + " of " + list.length);
        position.setAttribute("role", "status");
        const prev = button("‹ Previous", "previous", () => navigate(-1), "Previous change");
        const next = button("Next ›", "next", () => navigate(1), "Next change");
        prev.disabled = next.disabled = !list.length;
        nav.append(position, prev, next);
        const place = current && placeOf(current);
        if (place) nav.append(node("span", place, "contributions-panel__place"));
        const removal = node("label", "", "contributions-panel__removed");
        const check = node("input");
        check.type = "checkbox"; check.checked = showRemoved; check.dataset.contributionControl = "removed";
        check.addEventListener("change", () => { showRemoved = check.checked; index = 0; publish(); });
        removal.append(check, doc.createTextNode("Show removed")); nav.append(removal);
        bar.append(nav);
        const replaced = replacedOf ? [replacedOf(actorId)] : projection.overwrittenSummaries.filter(item => item.actorId === actorId).map(item => item.text);
        for (const text of replaced) if (text) bar.append(node("p", text, "contributions-panel__summary"));
      }
      children.push(bar);
    }
    if (filterError && expanded && !awaitingProjection) {
      const loadStatus = node("p", filterError, "contributions-panel__status");
      loadStatus.setAttribute("role", "status");
      children.push(loadStatus);
    }
    const status = node("p", reviewMessage, "contributions-panel__status");
    status.setAttribute("role", "status");
    children.push(status);
    panel.replaceChildren(...children);
    onTrail({ projection, active: expanded && !!actorId && hasRangeProjection(), sorting, actorId, showRemoved });
    if (previous) focus(previous);
  }
  panel.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !open()) return;
    event.preventDefault();
    if (timeframeOpen) { timeframeOpen = false; render(); focus("timeframe"); }
    else close();
  });
  capture();
  publish();
  return {
    toggle,
    /** Go to the first of these changes that the bar is stepping through. */
    goTo(referenceIds) {
      const list = references(), at = list.findIndex(ref => referenceIds.includes(ref.referenceId));
      if (at < 0) return;
      index = at; focusTarget(list[at]); render();
    },
    update(next) {
      if (disposed) return;
      const wasOpen = open(), wasSorting = sorting, previousActor = actorId;
      if (next.role !== undefined) role = next.role;
      if (next.sorting !== undefined) sorting = next.sorting;
      if (next.autoOpen !== undefined) autoOpen = next.autoOpen;
      let reread = false;
      if (next.projection) {
        latestProjection = next.projection; latestCount = next.projection.pendingCount;
        // Keep the displayed filter and boundary stable while newer work arrives.
        // It always covers "Since last reviewed", so a chosen timeframe is read again instead.
        if (range !== "rev" && (!frozen || !wasOpen && !wasSorting)) reread = true;
        else if (!frozen || !wasOpen && !wasSorting || next.projection.boundaryToken === frozen && !awaitingProjection && !actorId && range === "rev") {
          ++filterVersion; acceptProjection(next.projection);
        } else if (filterError) {
          // Back after a failed read, often with newer work too: read what was on show again.
          publish(true); return;
        } else if (range === "rev" && next.projection.pendingCount === 0) {
          retireFrozen();
          ++filterVersion; acceptProjection(next.projection);
        } else if (range === "rev" && !busy && (unconfirmedReview === frozen || lostSome(next.projection))) {
          // Ask what is left of what is on show. Only the server knows how far the review went.
          capture(); publish(false, true); return;
        }
      }
      capture();
      if (reread && open()) { publish(!wasOpen, wasOpen); return; }
      if (wasOpen !== open() || wasSorting !== sorting || previousActor !== actorId) publish();
      else render();
    },
    destroy() {
      disposed = true; ++filterVersion; panel.remove();
      for (const type of ["pointerup", "pointercancel"]) doc.removeEventListener(type, released, true);
    },
  };
}
