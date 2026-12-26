import { el, control } from "./z73-table-card.js";
import { tableGroups } from "./z73-table-model.js";

// The approved r3 drawings, in pixels: the panel's own preview, and the full-size one at each window size.
const DRAWN = {
  panel: { single: { width: 432, height: 243, side: 36, top: 32, title: 15, titleLine: 23, head: 16, headText: 10, row: 12, text: 9, box: 12 },
    two_groups: { width: 432, height: 243, side: 36, top: 28, title: 11, titleLine: 19, head: 14, headText: 9, row: 10, text: 8, box: 10 } },
  "1280x800": { single: { width: 980, height: 551, side: 81, top: 76, title: 36, titleLine: 44, head: 34, headText: 23, row: 30, text: 21, box: 12 },
    two_groups: { width: 980, height: 551, side: 81, top: 64, title: 25, titleLine: 43, head: 32, headText: 20, row: 23, text: 18, box: 12 } },
  "1024x768": { single: { width: 864, height: 486, side: 71, top: 67, title: 32, titleLine: 39, head: 30, headText: 20, row: 26, text: 19, box: 12 },
    two_groups: { width: 864, height: 486, side: 71, top: 56, title: 22, titleLine: 38, head: 28, headText: 18, row: 20, text: 16, box: 12 } },
};
const TEMPLATE_SIZE = 60;

/** The graphic as it will read, with a checkbox beside each data row. */
export function renderTablePreview(document, values, layout, size, toggle, expand) {
  const drawn = DRAWN[size][layout];
  const wrap = el(document, "div", "z73-preview");
  const caption = el(document, "div", "z73-caption");
  const groups = tableGroups(values, layout), split = groups.length > 1;
  caption.append(el(document, "span", "", "Highlight"), el(document, "span", "", "Preview · what the graphic shows"),
    el(document, "span", "", split ? "Highlight" : ""));
  const stage = el(document, "div", "z73-stage"), scene = el(document, "div", "z73-scene");
  for (const [name, value] of Object.entries({ width: drawn.width, height: drawn.height })) scene.style[name] = value + "px";
  const plate = el(document, "div", "z73-plate"), title = el(document, "div", "z73-plate-title", values.title);
  Object.assign(plate.style, { left: drawn.side + "px", right: drawn.side + "px", top: drawn.top + "px" });
  Object.assign(title.style, { height: drawn.titleLine + "px", lineHeight: drawn.titleLine + "px", fontSize: drawn.title + "px" });
  const grids = el(document, "div", "z73-grids");
  grids.dataset.groups = String(groups.length);
  const sides = [];
  for (const group of groups) {
    const table = el(document, "table", "z73-grid"), head = el(document, "thead"), header = el(document, "tr"), body = el(document, "tbody");
    if (values.columnWidths) {
      table.dataset.widths = "set";
      const cols = el(document, "colgroup"), total = values.columnWidths.reduce((a, b) => a + b, 0);
      for (const width of values.columnWidths) {
        const col = el(document, "col");
        col.style.width = 100 * width / total + "%";
        cols.append(col);
      }
      table.append(cols);
    }
    for (const cell of group.header) {
      const th = el(document, "th", "", cell);
      th.style.height = drawn.head + "px";
      header.append(th);
    }
    head.append(header);
    const checks = el(document, "div", "z73-checks");
    checks.style.paddingTop = drawn.top + 7 + drawn.titleLine + drawn.head + 1 + "px";
    for (const { cells, index } of group.body) {
      const tr = el(document, "tr"), checked = values.highlightRows.includes(index);
      if (checked) tr.dataset.highlighted = "true";
      for (const cell of cells) {
        const td = el(document, "td", "", cell);
        td.style.height = drawn.row + "px";
        tr.append(td);
      }
      body.append(tr);
      // The drawn box is the design's; the real checkbox lies over it, so Tab and Space reach it.
      const label = el(document, "label", "z73-check"), box = el(document, "span", "z73-box", checked ? "✓" : "");
      const input = el(document, "input");
      input.type = "checkbox";
      input.checked = checked;
      input.dataset.z73Key = "row-" + index;
      input.setAttribute("aria-label", "Highlight row " + index);
      input.addEventListener("change", () => toggle(index, input.checked));
      label.dataset.checked = String(checked);
      label.style.height = drawn.row + 1 + "px";
      box.style.width = box.style.height = drawn.box + "px";
      label.append(el(document, "span", "z73-number", String(index)), box, input);
      checks.append(label);
    }
    table.append(head, body);
    grids.append(table);
    sides.push(checks);
  }
  plate.append(title, grids);
  if (expand) {
    const button = control(document, "⤢ Expand", expand, "expand");
    button.className = "z73-expand";
    button.setAttribute("aria-label", "Expand preview");
    scene.append(button);
  }
  scene.append(plate);
  const left = el(document, "div", "z73-side"), right = el(document, "div", "z73-side");
  left.append(sides[0]);
  if (split) { sides[1].dataset.side = "right"; right.append(sides[1]); }
  stage.append(left, scene, right);
  wrap.append(caption, stage);
  const setSize = value => {
    grids.style.setProperty("--z73-text", drawn.text * value / TEMPLATE_SIZE + "px");
    grids.style.setProperty("--z73-head", drawn.headText * value / TEMPLATE_SIZE + "px");
  };
  setSize(values.tableTextSize);
  return { wrap, grids, plate, sides, drawn, setSize };
}

/** What the drawn table can't hold: a cell cut off by its column, or more height than the frame. */
function misfit({ grids, plate, drawn }) {
  for (const table of grids.querySelectorAll("table")) {
    const cells = [...table.querySelectorAll("th, td")];
    const over = table.dataset.widths ? cells.filter(cell => cell.scrollWidth > cell.clientWidth + 1)
      : table.offsetWidth > Math.ceil((grids.clientWidth - 12 * (grids.children.length - 1)) / grids.children.length) + 1 ? cells : [];
    if (over.length) {
      const range = grids.ownerDocument.createRange();
      const wide = cell => { range.selectNodeContents(cell); return range.getBoundingClientRect().width; };
      return { text: over.reduce((widest, cell) => wide(cell) > wide(widest) ? cell : widest).textContent };
    }
  }
  return plate.offsetHeight > drawn.height - 8 ? { tall: true } : null;
}

/**
 * Whether the table fits at its size, and the size Shrink to fit would give. It always measures the
 * panel's own drawing, so both previews agree. It measures this computer's letters; only a build shows Resolve's.
 */
export function measureFit(document, host, values, layout) {
  const view = renderTablePreview(document, values, layout, "panel", () => {}, null), size = values.tableTextSize;
  Object.assign(view.wrap.style, { position: "absolute", visibility: "hidden", width: "534px" });
  view.wrap.inert = true;
  host.append(view.wrap);
  try {
    const problem = misfit(view);
    if (!problem) return { ok: true, size };
    let low = 0, high = Math.floor(size);
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      view.setSize(middle);
      if (misfit(view)) high = middle - 1; else low = middle;
    }
    return values.shrinkToFit && low > 0 ? { ok: true, size: low } : { ok: false, size, shrunk: low, ...problem };
  } finally { view.wrap.remove(); }
}

/** Draw at the fitted size. A table taller than the approved drawings moves up, and its checkboxes follow its rows. */
export function settlePreview({ grids, plate, sides, drawn, setSize }, fit) {
  setSize(fit.size);
  const top = Math.max(4, Math.min(drawn.top, (drawn.height - plate.offsetHeight) / 2));
  if (top === drawn.top && fit.size <= TEMPLATE_SIZE) return;
  plate.style.top = top + "px";
  const scale = plate.offsetHeight / plate.getBoundingClientRect().height || 1, origin = plate.getBoundingClientRect().top;
  for (const [index, checks] of sides.entries()) {
    const rows = [...grids.children[index].querySelectorAll("tbody tr")].map(row => row.getBoundingClientRect());
    checks.style.paddingTop = top + (rows[0].top - origin) * scale + "px";
    for (const [at, row] of rows.entries()) checks.children[at].style.height = row.height * scale + "px";
  }
}
