import { missingCameraWarnings, passageName, prompterRequest, prompterRows, samePrompterHead } from "./z77-prompter-model.js";
import { entryNote, KINDS, pictureName, plural, recordedLabel } from "./z75-recording-model.js";

// #2012: what Pickups only shows. The server chooses the words (#2011); nothing here adds or changes any.
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isLine = line => record(line) && [line.id, line.rowId, line.endTokenId, line.text, line.readCamera].every(value => typeof value === "string") &&
  Array.isArray(line.cameraCues);

// Export receipts round-trip through JSONB, which can reorder object keys.
export function recordingStatusKey(value) {
  return JSON.stringify(value, (_, part) => record(part)
    ? Object.fromEntries(Object.keys(part).sort().map(key => [key, part[key]]))
    : part);
}

export function pickupRequest(head, { includeSectionNavigation, includeNonSpokenAnnotations, includeContext }, choices) {
  return { ...prompterRequest(head, { includeSectionNavigation, includeNonSpokenAnnotations }), pickups: { includeContext, choices } };
}

export function checkedPickups(script, head) {
  if (!samePrompterHead(script, head) || typeof script.text !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(script.textSha256 ?? "") ||
      typeof script.canCreate !== "boolean" || !Number.isSafeInteger(script.unlisted) || !Array.isArray(script.warnings) || !Array.isArray(script.passages) || !Array.isArray(script.needed) ||
      script.passages.some(passage => !record(passage) || typeof passage.id !== "string" || typeof passage.included !== "boolean" ||
        typeof passage.readText !== "string" || !Array.isArray(passage.entries) || !passage.entries.length ||
        !Array.isArray(passage.addedLineIds) || !Array.isArray(passage.lines) || !passage.lines.length || !passage.lines.every(isLine) ||
        ![passage.before, passage.after].every(line => line === null || isLine(line)))) throw Error("Invalid pickup script response");
  return script;
}

/** Why a passage is here, in the Recording panel's own words. Two reasons of one kind are said once. */
export function passageReasons(passage, lastShotOn, now) {
  const seen = new Set();
  return passage.entries.filter(({ kind }) => !seen.has(kind) && seen.add(kind)).map(entry => {
    const note = entry.kind === "pickup" ? recordedLabel(entry.recordedOn, now) : entryNote(entry, lastShotOn, now);
    return { kind: entry.kind, name: KINDS[entry.kind], facts: "· " + pictureName(entry) + " · " + note };
  });
}

export const spokenText = passage => passage.lines.map(({ text }) => text).join(" ");
/** The passage's first words, as an unchecked one shows them. */
export const firstWords = passage => "“" + passageName(spokenText(passage), 9) + "”";

/** Lines that will be read with a label nobody has chosen, named as the full script names them. */
export function unlabeledPassages(script) {
  return script.passages.filter(({ included }) => included).flatMap(passage => {
    const line = passage.lines.find(({ readCamera }) => readCamera === "unresolved");
    return line ? [{ passage, name: passageName(line.text),
      item: { blockId: line.rowId, passage: { startTokenId: line.id, endTokenId: line.endTokenId } } }] : [];
  });
}
export const otherWarnings = script => {
  const camera = new Set(missingCameraWarnings(script));
  return [...new Set(script.warnings.filter(warning => !camera.has(warning)).map(({ message }) => message))];
};

/**
 * The passage's text to read as the page draws it: blocks, each a note on its own line or a list
 * of parts in line. Every part knows which saved sentence it belongs to. Joined, the parts are the text itself, but for the line breaks around a note.
 */
export function readBlocks(passage) {
  const sizes = passage.lines.map(({ text }) => text.replace(/\s+/gu, "").length);
  let line = 0, left = sizes[0];
  const blocks = [];
  let parts = null;
  const add = part => { if (!parts) blocks.push({ kind: "read", parts: parts = [] }); parts.push(part); };
  const all = prompterRows(passage.readText).flatMap((row, index) => index ? [{ kind: "spoken", text: "\n\n" }, ...row] : row);
  for (const [index, part] of all.entries()) {
    // Whatever comes after a sentence's last letter, but its closing space, belongs to the next one.
    if (part.kind !== "spoken") {
      if (left === 0 && line < sizes.length - 1 && part.kind === "camera") left = sizes[++line];
      const alone = /^\[[A-Z]+: /u.test(part.text) && (index === 0 || /\n$/u.test(all[index - 1].text)) && all[index + 1]?.text.startsWith("\n");
      if (alone) {
        blocks.push({ kind: "note", text: part.text });
        parts = null;
      } else add({ ...part, line, unresolved: part.kind === "camera" && passage.lines[line].readCamera === "unresolved" });
      continue;
    }
    for (const piece of part.text.match(/\s+|\S+/gu)) {
      if (/^\s/u.test(piece)) { add({ kind: "space", text: piece, line }); continue; }
      let rest = piece;
      while (rest) {
        if (left === 0 && line < sizes.length - 1) left = sizes[++line];
        const take = left > 0 && line < sizes.length - 1 ? rest.slice(0, left) : rest;
        left = Math.max(0, left - take.length);
        add({ kind: "spoken", text: take, line });
        rest = rest.slice(take.length);
      }
    }
  }
  // The line breaks around a note are its own line, not the words'.
  const words = blocks.filter(block => block.kind === "note" || block.parts.some(part => part.kind !== "space"));
  return words.map(block => {
    if (block.kind === "note") return block;
    const { parts } = block;
    while (parts[0].kind === "space") parts.shift();
    while (parts.at(-1).kind === "space") parts.pop();
    return { ...block, parts: joined(parts) };
  });
}

/** Words of one sentence in a row become one part; a space between two sentences belongs to neither. */
function joined(parts) {
  const result = [];
  for (const [index, part] of parts.entries()) {
    const last = result.at(-1);
    const inside = part.kind === "space" && last?.kind === "spoken" && parts[index + 1]?.kind === "spoken" && parts[index + 1].line === last.line;
    if (inside || part.kind === "spoken" && last?.kind === "spoken" && last.line === part.line) last.text += part.text;
    else result.push({ ...part });
  }
  return result;
}

/** A grey line's words, with a badge wherever the camera changes. */
export function contextParts({ text, cameraCues }) {
  const cues = cameraCues.length ? cameraCues : [{ offset: 0, camera: "unresolved" }];
  return cues.flatMap(({ offset, camera }, index) => [{ camera },
    { text: text.slice(index === 0 ? 0 : offset, cues[index + 1]?.offset ?? text.length) }]);
}

const added = passage => {
  const first = passage.lines.findIndex(({ id }) => !passage.addedLineIds.includes(id));
  return { before: first, after: passage.addedLineIds.length - first };
};
/** The choice that also reads the grey line on this side. Only this side: the other may have a choice still on its way. */
export const readToo = (passage, side) => ({ [side]: added(passage)[side] + 1 });
/** The choice that stops reading an added sentence. One further out was only there beside it, so it goes too. */
export function readNoMore(passage, lineId) {
  const now = added(passage), at = passage.lines.findIndex(({ id }) => id === lineId);
  return at < now.before ? { before: now.before - 1 - at } : { after: at - (passage.lines.length - now.after) };
}
export const chosenCount = script => script.passages.filter(({ included }) => included).length;
export const passageCount = script => {
  const all = script.passages.length;
  return all ? chosenCount(script) + " of " + plural(all, "passage") : "0 passages";
};
