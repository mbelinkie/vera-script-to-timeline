// Lists the colors, text sizes and corners a pull request adds that the design
// rules don't have (#1952). It only informs the reviewer: it always exits 0.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RULES = "docs/design-rules.md";
const COMPARISON = "docs/design-rules/comparison.md";
const KINDS = Object.freeze({ color: "Color", size: "Text size", corner: "Corner" });
const MAX_ROWS = 60;

const hex2 = (n) => Math.round(n).toString(16).padStart(2, "0");
const numeric = "[+-]?(?:\\d*\\.\\d+|\\d+)(?:e[+-]?\\d+)?";
const oklchLiteral = new RegExp(`^oklch\\(\\s*(${numeric}%?)\\s+(${numeric}%?)\\s+(${numeric})(?:deg)?(?:\\s*/\\s*(${numeric}%?))?\\s*\\)$`, "i");

function normalizeOklch(text) {
  const match = oklchLiteral.exec(text);
  if (!match) return null;
  // 100% lightness/alpha is 1; 100% chroma is 0.4.
  const component = (raw, divisor = 100) => raw.endsWith("%") ? Number(raw.slice(0, -1)) / divisor : Number(raw);
  const l = component(match[1]);
  const c = component(match[2], 250);
  const h = Number(match[3]);
  const a = match[4] === undefined ? 1 : component(match[4]);
  if (![l, c, h, a].every(Number.isFinite) || a <= 0) return null;
  return `oklch(${l} ${c} ${h}${a < 1 ? ` / ${a}` : ""})`;
}

/** Canonical hex or literal OKLCH, with alpha when see-through. Null for fully clear. */
export function normalizeColor(raw) {
  const text = raw.toLowerCase();
  if (text.startsWith("oklch(")) return normalizeOklch(text);
  if (text === "white") return "#ffffff";
  if (text === "black") return "#000000";
  let rgb;
  let alpha = 1;
  if (text.startsWith("#")) {
    const digits = text.length <= 5 ? [...text.slice(1)].map((digit) => digit + digit).join("") : text.slice(1);
    if (digits.length !== 6 && digits.length !== 8) return null;
    rgb = digits.slice(0, 6);
    if (digits.length === 8) alpha = Number.parseInt(digits.slice(6), 16) / 255;
  } else {
    const parts = text.match(/[\d.]+%?/g) ?? [];
    if (!text.startsWith("rgb") || parts.length < 3 || text.includes("var(")) return null;
    rgb = parts.slice(0, 3).map((part) => hex2(part.endsWith("%") ? Number.parseFloat(part) * 2.55 : Number(part))).join("");
    if (parts[3]) alpha = Number.parseFloat(parts[3]) / (parts[3].endsWith("%") ? 100 : 1);
  }
  const percent = Math.round(alpha * 100);
  if (percent === 0) return null;
  return "#" + rgb + (percent < 100 ? `/${percent}%` : "");
}

const normalizeLength = (raw) => raw.replace(/^\./, "0.");
const lengths = (text) => (text.match(/(?<![\w.-])(?:\d+\.?\d*|\.\d+)(?:px|rem|em|%)/g) ?? [])
  .filter((length) => Number.parseFloat(length) !== 0).map(normalizeLength);

/** Counts each value in one style or code file, keyed "kind value". */
export function extractValues(source, isCss) {
  const counts = new Map();
  const add = (kind, value) => {
    if (value) counts.set(`${kind} ${value}`, (counts.get(`${kind} ${value}`) ?? 0) + 1);
  };
  let text = source.replace(/\/\*[\s\S]*?\*\//g, " ");
  if (isCss) {
    text = text.replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g, " ");
    // Declarations only, so an id selector such as #add is not read as a color.
    text = [...text.matchAll(/([-\w]+)\s*:\s*([^;{}]+)(?=[;}])/g)].map(([, name, value]) => `${name}: ${value};`).join("\n");
  } else {
    text = text.replace(/(^|\s)\/\/.*$/gm, "$1")
      // element.style.fontSize = "13px" and style.setProperty("font-size", "13px") read like declarations.
      .replace(/\.(fontSize|borderRadius|font)\s*=(?!=)/g, "; $1:")
      .replace(/setProperty\(\s*["']([-\w]+)["']\s*,/g, "; $1:");
  }
  for (const { 0: raw, index } of text.matchAll(/(?<![\w&/.-])#[\da-f]{3,8}(?![\w(-])|rgba?\([^()]*\)|(?<![\w-])oklch\([^()]*\)/gi)) {
    // In code, "see #692" is an issue number, but "#333" and "color:#333" are colors.
    if (!isCss && /^#\d{3,4}$/.test(raw)) {
      const before = text.slice(Math.max(0, index - 12), index);
      const quoted = /["'`]$/.test(before) && text[index + raw.length] === before.at(-1);
      if (!quoted && !/(?::|\b(?:solid|dashed|dotted|double))\s*$/.test(before)) continue;
    }
    add("color", normalizeColor(raw));
  }
  if (isCss) for (const [raw] of text.matchAll(/(?<![\w-])(?:white|black)(?![\w-])/gi)) add("color", normalizeColor(raw));
  // CSS, an inline style, or a style object: font-size: 13px, fontSize: "13px", fontSize: 13.
  for (const [, name, value] of text.matchAll(/([-\w]+)["']?\s*:\s*(["'][^"'\n]*["']|[^;,}"'\n]+)/g)) {
    const isSize = /font-?size$|^--type-.*-size$/i.test(name);
    const isCorner = /radius/i.test(name);
    if (isSize || isCorner) {
      const plain = value.trim();
      const found = /^\d+(\.\d+)?$/.test(plain) && !name.includes("-") ? [`${plain}px`] : lengths(value);
      for (const length of found) {
        if (isSize && (length === "1em" || length === "100%")) continue;
        if (Number.parseFloat(length) !== 0) add(isSize ? "size" : "corner", length);
      }
    } else if (name === "font") {
      // The size comes first in the shorthand; what follows "/" is the line height.
      add("size", lengths(value)[0]);
    }
  }
  return counts;
}

const section = (markdown, heading) => markdown.split(/^## /m).find((part) => part.startsWith(heading)) ?? "";
const tableRows = (markdown) => markdown.split("\n").filter((line) => line.startsWith("|"))
  .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));
const hexes = (text) => (text.match(/#[\da-f]{6}(?:\/\d+%)?(?![\w-])/gi) ?? []).map((value) => value.toLowerCase());
const documentedColors = (text) => [
  ...hexes(text),
  ...[...text.matchAll(/(?<![\w-])oklch\([^()]*\)/gi)].map(([raw]) => normalizeColor(raw)).filter(Boolean),
];

/** Reads the approved values, and what to use instead of known strays, from the design rules. */
export function readRules(read) {
  const rules = read(RULES);
  const comparison = read(COMPARISON);
  const stylePath = rules.match(/\]\(([^)\s]+\.css)\)/)?.[1];
  if (!stylePath) throw new Error(`${RULES} no longer links the shared style file`);
  const approved = new Set(extractValues(read(path.posix.join(path.posix.dirname(RULES), stylePath)), true).keys());
  const switchTo = new Map();

  // The last table of replaced decisions lists values that are no longer right.
  for (const value of documentedColors(rules.replace(section(rules, "When two decisions disagreed"), ""))) approved.add(`color ${value}`);
  const rule = (number) => rules.match(new RegExp(`^\\*\\*${number}\\.[\\s\\S]*?(?=^\\*Why)`, "m"))?.[0] ?? "";
  for (const [, sizes = ""] of tableRows(rule(6))) for (const size of sizes.match(/\d+(\.\d+)?/g) ?? []) approved.add(`size ${size}px`);
  for (const [, corner] of rule(9).split("\n")[0].replace(/^\*\*9\./, "").matchAll(/(?<![\w.])(\d+)(?![\w])/g)) approved.add(`corner ${corner}px`);

  for (const heading of ["Colors to add", "Colors that are exceptions"]) {
    for (const [first] of tableRows(section(comparison, heading))) for (const value of documentedColors(first)) approved.add(`color ${value}`);
  }
  for (const [first, use] of tableRows(section(comparison, "Colors to switch"))) {
    for (const value of documentedColors(first)) switchTo.set(`color ${value}`, use);
  }
  for (const [heading, kind] of [["Text sizes", "size"], ["Corners", "corner"]]) {
    for (const row of tableRows(section(comparison, heading))) {
      for (const value of lengths(row[0])) {
        const result = row.at(-1);
        if (result.startsWith("**Switch.**")) switchTo.set(`${kind} ${value}`, result.slice("**Switch.**".length).trim());
        else approved.add(`${kind} ${value}`);
      }
    }
  }
  return { approved, switchTo };
}

export const isStyleSource = (file) => /^packages\/[^/]+\/browser\/.*\.(css|js|mjs|html)$/.test(file);

/** Unapproved values used more often after the change than before, so moving a style lists nothing. */
export function newValues(files, { approved, switchTo }) {
  const totals = new Map();
  for (const { file, before, after } of files) {
    const isCss = file.endsWith(".css");
    const old = extractValues(before, isCss);
    const now = extractValues(after, isCss);
    for (const key of new Set([...old.keys(), ...now.keys()])) {
      if (approved.has(key)) continue;
      const change = (now.get(key) ?? 0) - (old.get(key) ?? 0);
      const entry = totals.get(key) ?? { change: 0, files: [] };
      entry.change += change;
      if (change > 0) entry.files.push(file);
      totals.set(key, entry);
    }
  }
  return [...totals].filter(([, entry]) => entry.change > 0).map(([key, entry]) => {
    const boundary = key.indexOf(" ");
    const kind = key.slice(0, boundary);
    const value = key.slice(boundary + 1);
    return { kind, value, use: switchTo.get(key) ?? "", files: entry.files };
  }).sort((a, b) => Object.keys(KINDS).indexOf(a.kind) - Object.keys(KINDS).indexOf(b.kind) || a.value.localeCompare(b.value));
}

export function formatReport(found, fileCount) {
  const title = "### New colors, text sizes and corners\n\n";
  if (!fileCount) return `${title}This pull request changes no style or browser code.\n`;
  if (!found.length) return `${title}None. Every value it adds is in the design rules (\`${RULES}\`).\n`;
  const rows = found.slice(0, MAX_ROWS).map(({ kind, value, use, files }) => {
    const names = files.slice(0, 3).map((file) => `\`${path.posix.basename(file)}\``).join(", ");
    return `| ${KINDS[kind]} | \`${value}\` | ${use || "Not in the rules"} | ${names}${files.length > 3 ? ` +${files.length - 3}` : ""} |`;
  });
  return `${title}These aren’t in the design rules (\`${RULES}\`). Use the approved value, or add this one to the rules with a reason. ` +
    "This is for the reviewer and doesn’t block a merge.\n\n| Kind | New value | Use instead | Where |\n| --- | --- | --- | --- |\n" +
    `${rows.join("\n")}\n${found.length > MAX_ROWS ? `\n…and ${found.length - MAX_ROWS} more.\n` : ""}`;
}

export function reportFor({ baseSha, headSha, cwd = process.cwd() }) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  const base = git("merge-base", baseSha, headSha).trim();
  const changed = git("diff", "--no-renames", "--name-status", "-z", base, headSha).split("\0");
  const files = [];
  for (let index = 0; index + 1 < changed.length; index += 2) {
    const [status, file] = [changed[index], changed[index + 1]];
    if (!isStyleSource(file)) continue;
    files.push({
      file,
      before: status === "A" ? "" : git("show", `${base}:${file}`),
      after: status === "D" ? "" : git("show", `${headSha}:${file}`),
    });
  }
  // A branch from before the rules existed is read against the rules beside this script.
  const root = existsSync(path.join(cwd, RULES)) ? cwd : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const rules = readRules((file) => readFileSync(path.join(root, file), "utf8"));
  return formatReport(newValues(files, rules), files.length);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let report;
  try {
    report = reportFor({ baseSha: process.env.VERA_BASE_SHA, headSha: process.env.VERA_HEAD_SHA });
  } catch (error) {
    report = `### New colors, text sizes and corners\n\nThe list couldn’t be made: ${error instanceof Error ? error.message.split("\n")[0] : error}\n`;
  }
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
}
