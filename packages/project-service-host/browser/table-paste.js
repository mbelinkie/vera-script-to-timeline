const refusal = (reason) => ({ ok: false, message: reason + " Nothing was changed." });

function badQuote() {
  return refusal("This paste has an incomplete or misplaced quote. Check the spreadsheet cells and paste again.");
}

/** Parse spreadsheet TSV, retaining all blank cells and literal cell text. */
export function parseTablePaste(text) {
  if (text.length === 0) return { rows: [] };
  const rows = [];
  let row = [];
  let cell = "";
  let state = "start";
  let endedRow = false;

  function finishCell() {
    row.push(cell);
    cell = "";
    state = "start";
  }

  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (state === "quoted") {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          state = "closed";
        }
      } else {
        cell += c;
      }
      continue;
    }
    if (c === "\t") {
      finishCell();
      endedRow = false;
    } else if (c === "\r" || c === "\n") {
      if (c === "\r" && text[i + 1] === "\n") i += 1;
      finishCell();
      rows.push(row);
      row = [];
      endedRow = true;
    } else {
      endedRow = false;
      if (state === "closed") return badQuote();
      if (c === '"') {
        if (state !== "start") return badQuote();
        state = "quoted";
      } else {
        cell += c;
        state = "unquoted";
      }
    }
  }
  if (state === "quoted") return badQuote();
  if (!endedRow) {
    finishCell();
    rows.push(row);
  }
  return { rows };
}

/** Check only rectangle shape and layout capacity; no caller state is changed. */
export function checkTable(rows, layout, limits) {
  if (rows.length === 0) {
    return refusal("This paste is empty. Copy a table from your spreadsheet and paste again.");
  }
  const columns = rows[0].length;
  const unevenIndex = rows.findIndex(row => row.length !== columns);
  if (unevenIndex !== -1) {
    return refusal("The pasted table is not rectangular. Row " + (unevenIndex + 1) +
      " has " + rows[unevenIndex].length + " columns; the header has " + columns + ".");
  }
  if (columns === 0 || rows.every(row => row.every(cell => cell === ""))) {
    return refusal("This paste is empty. Copy a table from your spreadsheet and paste again.");
  }
  const bodyRows = rows.length - 1;
  const selected = layout === "auto"
    ? (bodyRows > limits.single.maxRows ? "two_groups" : "single")
    : layout;
  if (selected !== "single" && selected !== "two_groups") {
    return refusal("Choose Auto, Single Table or Two Groups.");
  }
  const grouped = selected === "two_groups";
  const limit = grouped ? limits.twoGroups : limits.single;
  const min = grouped ? limits.twoGroups.minColumns : 1;
  const name = grouped ? "Two Groups" : "Single Table";
  if (columns < min || columns > limit.maxColumns) {
    const autoReason = layout === "auto" && grouped
      ? "This table has " + bodyRows + " body rows. Single Table holds up to " +
        limits.single.maxRows + ". "
      : "";
    return refusal(autoReason + "This table has " + columns + (columns === 1 ? " column. " : " columns. ") +
      name + " holds " + min + " to " + limit.maxColumns + " columns.");
  }
  if (bodyRows > limit.maxRows) {
    return refusal("This table has " + bodyRows + " body rows. " +
      name + " holds up to " + limit.maxRows + ".");
  }
  return { ok: true, layout: selected };
}
