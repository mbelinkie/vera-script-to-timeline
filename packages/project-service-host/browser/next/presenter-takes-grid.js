import { wireTakesSelection } from "./presenter-takes-selection.js";

// Box fills and the Current edit strip always come from the saved projection.
const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const shootDate = date => date ? dateFormat.format(new Date(date + "T00:00:00Z")) : "";

export function takesElement(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

const length = ms => Number.isFinite(ms) ? Math.round(ms / 1000) + "s" : "";
export const nameOfTake = number => number === null ? "Earlier take" : "Take " + number;
const shortName = name => name.length <= 36 ? name : name.slice(0, 18) + "…" + name.slice(-17);

function recordingHeading(recording) {
  return [shootDate(recording.shotOn), !recording.hasPicture && "audio only"].filter(Boolean).join(" · ");
}

export function renderTakesGrid(panel, view, row, number, actions) {
  const document = panel.ownerDocument;
  const add = (tag, className, text) => takesElement(document, tag, className, text);
  const recordings = new Map(view.recordings.map(recording => [recording.recordingId, recording]));
  const sources = [...new Set(row.takes.map(take => recordings.get(take.recordingId)))].filter(Boolean);
  const days = new Set(sources.flatMap(source => source.shotOn ?? []));
  const audioOnly = sources.length > 0 && sources.every(source => !source.hasPicture);
  const detail = [days.size > 1 ? days.size + " shoot days" : days.size ? "shot " + shootDate([...days][0]) : "",
    audioOnly && "audio only"].filter(Boolean).join(" · ");

  const header = add("header", "takes-panel-header");
  const title = add("h2", "", "Row " + number + " · " + row.takes.length + (row.takes.length === 1 ? " take" : " takes"));
  const playRow = add("button", "takes-action takes-play-row", "▶ Play row " + number);
  playRow.type = "button";
  playRow.setAttribute("aria-label", "Play row " + number);
  playRow.addEventListener("click", () => actions.play({ kind: "current", source: playRow }));
  const status = [
    row.allChosen && !row.jumpCuts && "✓ All readings chosen",
    row.missing > 0 && row.missing + (row.missing === 1 ? " sentence needs a take" : " sentences need takes"),
    row.noTakeChosen > 0 && row.noTakeChosen + (row.noTakeChosen === 1 ? " sentence has no take" : " sentences have no take"),
    row.jumpCuts > 0 && row.jumpCuts + (row.jumpCuts === 1 ? " jump cut" : " jump cuts"),
  ].filter(Boolean).join(" · ");
  header.append(title);
  if (detail) header.append(add("span", "takes-detail", detail));
  if (status) header.append(add("span", "takes-badge" + (row.mark === "warning" ? " takes-badge-warning" :
    row.allChosen ? " takes-badge-ok" : ""), status));
  else if (row.takes.length) header.append(add("span", "takes-badge", "Choose a take"));
  else header.append(add("span", "takes-badge", "No takes for this row"));
  header.append(playRow);

  const key = add("div", "takes-key");
  key.append(add("strong", "", "Key"));
  for (const [kind, label] of [["chosen", "Chosen"], ["reads", "Reads"], ["empty", "Doesn’t read"]]) {
    const item = add("span", "", label);
    item.prepend(add("i", "takes-box " + kind));
    key.append(item);
  }

  const scroll = add("div", "takes-grid-scroll");
  scroll.tabIndex = 0;
  scroll.setAttribute("role", "region");
  scroll.setAttribute("aria-label", "Takes for row " + number);
  const table = add("table", "takes-grid");
  const top = table.createTHead();
  const headings = top.insertRow();
  const th = add("th", "takes-grid-label");
  th.setAttribute("scope", "col");
  th.append(add("span", "", "Take"), add("span", "", "Len"));
  headings.append(th);
  for (const { sentence } of row.sentences) {
    const cell = add("th", "takes-num");
    cell.scope = "col";
    cell.setAttribute("aria-label", "Sentence " + sentence);
    cell.dataset.takesSentence = sentence;
    const pickup = actions.pickupAt(sentence);
    const target = add(actions.editable ? "button" : "span", actions.editable ? "takes-sentence-button" : "", String(sentence));
    if (actions.editable) {
      target.type = "button";
      target.setAttribute("aria-label", "Select sentence " + sentence + (pickup ? ", marked for pickup" : ""));
    }
    if (pickup) {
      target.classList.add("takes-underlined");
      if (pickup.note) target.title = pickup.note;
      cell.setAttribute("aria-label", "Sentence " + sentence + ", marked for pickup");
    }
    cell.append(target);
    headings.append(cell);
  }

  const strip = top.insertRow();
  strip.className = "takes-strip";
  const editLength = view.edit.plays.filter(play => play.kind === "take" && play.pieces.every(piece => piece.rowId === row.rowId))
    .map(play => play.durationMs);
  const editLabel = add("th", "takes-grid-label", "Current edit");
  editLabel.scope = "row";
  // A stretch over a row boundary has only one shared duration.
  const crossesRows = view.edit.plays.some(play => play.kind === "take" &&
    play.pieces.some(piece => piece.rowId === row.rowId) && play.pieces.some(piece => piece.rowId !== row.rowId));
  if (!crossesRows && editLength.length && editLength.every(Number.isFinite)) {
    editLabel.append(add("span", "", length(editLength.reduce((total, ms) => total + ms, 0))));
  }
  strip.append(editLabel);
  const joins = new Map(row.cuts.map(cut => [cut.into.sentence, cut]));
  for (const part of row.strip) {
    const cell = strip.insertCell();
    cell.colSpan = part.to - part.from + 1;
    cell.dataset.takesSentence = part.from;
    const cut = joins.get(part.from);
    if (cut) {
      cell.className = cut.jumpCut === "warns" ? "takes-join takes-jump" : "takes-join";
      cell.title = cut.jumpCut === "warns" ? "Jump cut" : "Cut";
    }
    const label = part.kind === "takes" ? part.takes.map(take => take ?? "Earlier").join(" / ") :
      part.kind === "missing" ? "Missing" : part.kind === "no_take_chosen" ? "Unchosen" : "Undecided";
    const segment = add("span", "takes-segment " + part.kind, part.kind === "takes" ? label : "–");
    segment.title = label;
    segment.setAttribute("aria-label", part.kind === "takes" ? "Take " + label : label);
    if (part.kind === "missing" || part.kind === "no_take_chosen") {
      const open = add(actions.editable ? "button" : "span", "takes-gap");
      if (actions.editable) {
        open.type = "button";
        open.setAttribute("aria-label", label + " sentence " + part.from);
      }
      segment.append(open);
    }
    cell.append(segment);
    for (const item of row.cuts.filter(item => (item.jumpCut === "warns" || item.cover?.overTheCut || item.at.tokenId === actions.cutToken) &&
      item.into.sentence >= part.from && item.into.sentence <= part.to)) {
      const notch = add("button", "takes-cut-notch", item.jumpCut === "warns" ? "⚠" : "│");
      notch.toggleAttribute("data-warning", item.jumpCut === "warns");
      notch.type = "button";
      notch.dataset.cutToken = item.at.tokenId;
      notch.setAttribute("aria-label", actions.cutLabel(item));
      notch.setAttribute("aria-expanded", String(item.at.tokenId === actions.cutToken));
      notch.style.setProperty("--takes-notch-offset", (item.into.sentence - part.from) / cell.colSpan * 100 + "%");
      notch.addEventListener("click", () => actions.openCut(item));
      cell.append(notch);
    }
  }

  function heading(group, label, note) {
    const line = group.insertRow();
    const cell = add("th", "takes-group");
    cell.colSpan = row.sentences.length + 1;
    const caption = add("span", "takes-group-label", label);
    if (note) caption.append(add("span", "takes-detail", note));
    cell.append(caption);
    line.append(cell);
    return caption;
  }
  function takeLine(group, take, hasRecordingHeading = false) {
    const line = group.insertRow();
    const label = add("th", "takes-grid-label", nameOfTake(take.number));
    label.scope = "row";
    if (actions.editable) {
      const tick = add("input", "takes-tick");
      tick.type = "checkbox";
      tick.checked = take.shortlisted || take.inUse.length > 0;
      tick.disabled = take.inUse.length > 0;
      const name = "Shortlist " + nameOfTake(take.number);
      const reason = "In use for " + (take.inUse.length === 1 ? "sentence " : "sentences ") +
        take.inUse.join(", ") + ". Replace those readings to free this take.";
      tick.setAttribute("aria-label", tick.disabled ? name + ". " + reason : name);
      tick.title = tick.disabled ? reason : name;
      // Keep the approved check visible until the save comes back.
      tick.addEventListener("click", event => {
        event.preventDefault();
        void actions.save({ kind: "edit_presenter_choices", changes: [{
          kind: "set_shortlist", rowId: row.rowId, takeId: take.takeId, shortlisted: !take.shortlisted,
        }] }, take.shortlisted ? "Remove from shortlist" : "Shortlist take", tick);
      });
      label.prepend(tick);
    }
    const source = recordings.get(take.recordingId);
    if (days.size > 1 && source?.shotOn) label.append(add("small", "takes-date", shootDate(source.shotOn)));
    if (!audioOnly && !hasRecordingHeading && source && !source.hasPicture) {
      label.append(add("small", "takes-date", "audio only"));
    }
    label.append(add("span", "takes-length", length(view.takeLengthsMs[take.takeId])));
    line.append(label);
    for (const { sentence } of row.sentences) {
      const chosen = take.inUse.includes(sentence);
      const reads = take.reads.includes(sentence);
      const kind = chosen ? "chosen" : reads ? "reads" : "empty";
      const control = actions.editable && (reads || chosen);
      const box = add(control ? "button" : "span", "takes-box " + kind);
      const cell = line.insertCell();
      cell.setAttribute("aria-label", chosen ? "Chosen" : reads ? "Reads" : "Doesn’t read");
      cell.dataset.takesSentence = sentence;
      cell.dataset.takesTake = take.takeId;
      if (control) {
        box.type = "button";
        box.setAttribute("aria-label", nameOfTake(take.number) + ", sentence " + sentence + (chosen ? ", chosen" : ""));
        box.setAttribute("aria-pressed", "false");
      }
      cell.append(box);
    }
  }

  const suggestion = row.sentences.some(sentence => sentence.choices.length) ? undefined :
    view.edit.suggestions.find(suggestion => suggestion.rowId === row.rowId);
  const suggestedIds = new Set(suggestion?.uses.map(use => use.takeId));
  const shortlisted = row.takes.filter(take => take.shortlisted || take.inUse.length)
    .sort((a, b) => (a.inUse[0] ?? Infinity) - (b.inUse[0] ?? Infinity) || (a.number ?? 0) - (b.number ?? 0));
  const suggested = row.takes.filter(take => suggestedIds.has(take.takeId));
  if (suggested.length) {
    const group = table.createTBody();
    heading(group, "Suggested", "by VERA · not chosen");
    for (const take of suggested.filter(take => !actions.editable || !shortlisted.includes(take))) takeLine(group, take);
    const cell = group.insertRow().insertCell();
    cell.colSpan = row.sentences.length + 1;
    cell.className = "takes-suggested";
    const trySuggestion = add("button", "takes-action", "▶ Play suggestion");
    trySuggestion.type = "button";
    trySuggestion.setAttribute("aria-label", "Play suggestion");
    trySuggestion.addEventListener("click", () => actions.play({ kind: "suggested", source: trySuggestion }));
    cell.append(trySuggestion);
    if (actions.editable) {
      const button = add("button", "takes-action primary",
        suggested.length === 1 ? "Use suggested take" : "Use suggested readings");
      const reason = add("small", "takes-choice-note");
      button.type = "button";
      button.disabled = true;
      cell.append(button, reason);
      void actions.options({ rowId: row.rowId }).then(options => {
        if (!button.isConnected) return;
        const option = options?.suggested;
        button.disabled = !option?.command;
        if (option?.command) button.addEventListener("click", () => void actions.save(option.command, button.textContent, button));
        else reason.textContent = option?.reason ? "This cut has no measured word time." : "The suggestion couldn’t be checked.";
      });
    }
  }
  if (shortlisted.length) {
    const group = table.createTBody();
    heading(group, "Shortlist");
    for (const take of shortlisted) takeLine(group, take);
  }
  const other = row.takes.filter(take => !shortlisted.includes(take) && !suggestedIds.has(take.takeId));
  if (other.length) {
    heading(table.createTBody(), "Other takes");
    for (const [id, takes] of Map.groupBy(other, take => take.recordingId)) {
      const group = table.createTBody();
      const source = recordings.get(id);
      const caption = heading(group, source ? shortName(source.name) : "Recording", source && recordingHeading(source));
      if (source) caption.title = source.name;
      caption.classList.add("takes-recording");
      for (const take of takes) takeLine(group, take, !!source);
    }
  }
  scroll.append(table);
  panel.replaceChildren(header, key, scroll);
  return { playRow, selection: wireTakesSelection(panel, scroll, row, actions) };
}
