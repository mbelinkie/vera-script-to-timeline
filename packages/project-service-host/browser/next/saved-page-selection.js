// Selecting words on a page saved in Research (#2141), from the words' own
// boxes. Everything here is in the page's points and knows nothing about the
// screen, the strips or where they join. The rules are Research's
// (apps/web/src/saved-page-selection.ts, #865), so one drag means the same
// words in both apps.
const edges = ({ x, y, width, height }) => ({ left: x, top: y, right: x + width, bottom: y + height });
function widen(to, by) {
  to.left = Math.min(to.left, by.left); to.top = Math.min(to.top, by.top);
  to.right = Math.max(to.right, by.right); to.bottom = Math.max(to.bottom, by.bottom);
}
// Much taller than the words of its line, like a large initial letter.
const isTall = ({ height }, line) => height > 1.7 * (line.bottom - line.top);
// They share at least half of the shorter one's height.
const sideBySide = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >
  Math.min(a.bottom - a.top, b.bottom - b.top) / 2;

/** Lines, and blocks: the part of a paragraph that is in one column. */
export function indexSavedPage({ words, paragraphs }) {
  const lines = [], blocks = [], lineOf = new Uint32Array(words.length);
  let usual; // an ordinary word of the current line, to compare a new one with
  for (const [i, word] of words.entries()) {
    const box = edges(word), line = lines.at(-1), block = blocks.at(-1), before = words[i - 1];
    const sameParagraph = before?.paragraph === word.paragraph;
    if (line && sameParagraph && (sideBySide(edges(usual), box) || sideBySide(edges(before), box))) {
      // A large initial letter reaches down beside the lines that follow. The
      // line is as high as the words after it.
      if (line.start === line.end && isTall(usual, box)) {
        usual = word; line.top = box.top; line.bottom = box.bottom;
      }
      if (isTall(word, edges(usual))) {
        line.left = Math.min(line.left, box.left); line.right = Math.max(line.right, box.right);
      } else widen(line, box);
      line.end = i;
    } else {
      // Reading goes down a column. Going back up starts the next one.
      if (block && sameParagraph && box.top >= line.top) block.last = lines.length;
      else blocks.push({ ...box, first: lines.length, last: lines.length });
      lines.push({ start: i, end: i, ...box });
      usual = word;
    }
    lineOf[i] = lines.length - 1;
    widen(blocks.at(-1), box);
  }
  const place = new Uint32Array(words.length); // from left to right on its line
  for (const { start, end } of lines)
    Array.from({ length: end - start + 1 }, (_, k) => start + k)
      .sort((a, b) => words[a].x - words[b].x || a - b).forEach((word, at) => { place[word] = at; });
  return { words, paragraphs, lines, blocks, lineOf, place };
}

const outside = (value, low, high) => Math.max(low - value, 0, value - high);
function nearestOnLine({ words }, line, x) {
  let best = line.start, least = Infinity;
  for (let i = line.start; i <= line.end; i++) {
    const away = outside(x, words[i].x, words[i].x + words[i].width);
    if (away < least) [best, least] = [i, away];
  }
  return best;
}

/** The word at a point. In a gap it is the nearest: first the paragraph in its
 * column, then its line, then along the line. A page without words has none. */
export function wordAt(page, x, y) {
  let hit, least = Infinity;
  for (const [i, word] of page.words.entries()) {
    if (x < word.x || y < word.y || x > word.x + word.width || y > word.y + word.height) continue;
    const size = word.width * word.height; // the smaller of two is the more exact
    if (size < least) [hit, least] = [i, size];
  }
  if (hit !== undefined) return hit;
  const away = each => outside(x, each.left, each.right) ** 2 + (2 * outside(y, each.top, each.bottom)) ** 2;
  const area = each => (each.right - each.left) * (each.bottom - each.top);
  const near = page.blocks.reduce((low, block) => Math.min(low, away(block)), Infinity);
  let best, score = [Infinity, Infinity];
  // Paragraphs can overlap, such as one that runs around a side box. The one
  // whose own line is nearest is meant.
  for (const block of page.blocks) {
    if (away(block) > near) continue;
    let line = page.lines[block.first];
    least = Infinity;
    for (let i = block.first; i <= block.last; i++) {
      const each = page.lines[i];
      const far = outside(y, each.top, each.bottom) * 1e3 + Math.abs(y - (each.top + each.bottom) / 2);
      if (far < least) [line, least] = [each, far];
    }
    const next = [away(line), area(block)];
    if (next[0] < score[0] || next[0] === score[0] && next[1] < score[1]) [best, score] = [line, next];
  }
  return best && nearestOnLine(page, best, x);
}

const moveKeys = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);
export const isMoveKey = key => moveKeys.has(key);
export const wordMiddle = ({ x, width }) => x + width / 2;

/** Where a key takes the word `from`. Left and Right follow the direction the
 * paragraph of `reading` is read in: while a selection grows that is where it
 * began, so one key never goes back and forth. Up and Down keep to `goal`, the
 * place across the page they started from. */
export function moveWord(page, from, key, goal, reading = from) {
  const last = page.words.length - 1, at = page.lineOf[from], line = page.lines[at];
  if (key === "Home") return line.start;
  if (key === "End") return line.end;
  if (key === "ArrowUp" || key === "ArrowDown") {
    const step = key === "ArrowDown" ? 1 : -1;
    for (let i = at + step; page.lines[i]; i += step) // past any line beside this one
      if (!sideBySide(line, page.lines[i])) return nearestOnLine(page, page.lines[i], goal);
    return step === 1 ? last : 0;
  }
  const step = (key === "ArrowRight") === page.paragraphs[page.words[reading].paragraph].rtl ? -1 : 1;
  return Math.min(last, Math.max(0, from + step));
}

export const wordRange = ({ anchor, focus }) => ({ start: Math.min(anchor, focus), end: Math.max(anchor, focus) });

/** The words exactly as the page has them, with its own spaces and breaks. */
export const selectedText = ({ words }, { start, end }) =>
  words.slice(start, end + 1).map((word, i) => (i ? word.before : "") + word.text).join("");

/** One box for each line of the selection. A line that mixes directions can put
 * an unselected word between two selected ones; then each side has its own box,
 * so only the selected words are covered. */
export function selectedBoxes(page, { start, end }) {
  const boxes = [];
  for (let l = page.lineOf[start]; l <= page.lineOf[end]; l++) {
    const line = page.lines[l], from = Math.max(start, line.start), to = Math.min(end, line.end);
    const chosen = Array.from({ length: to - from + 1 }, (_, k) => from + k).sort((a, b) => page.place[a] - page.place[b]);
    let run, previous;
    const add = () => {
      if (run) boxes.push({ x: run.left, y: line.top, width: run.right - run.left, height: line.bottom - line.top });
      run = undefined;
    };
    for (const word of chosen) {
      const { x, y, width, height } = page.words[word];
      if (isTall({ height }, line)) { add(); boxes.push({ x, y, width, height }); }
      else if (run && page.place[word] === page.place[previous] + 1) widen(run, edges(page.words[word]));
      else { add(); run = edges(page.words[word]); }
      previous = word;
    }
    add();
  }
  return boxes;
}
