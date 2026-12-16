import { expect, it } from "vitest";
import type { ContributionRecord, ContributionText } from "../src/contribution-evidence.js";
import { projectContributions } from "../src/contribution-projection.js";

type Word = { id: string; value: string; owner: string };
const location = { surface: "script" as const, collection: "row", parentId: null, sectionId: null, index: 0 };

function snapshot(words: Word[], separator = " "): ContributionText {
  let value = "";
  const tokens = words.map(word => {
    if (value) value += separator;
    const startOffset = value.length;
    value += word.value;
    return { id: word.id, startOffset, endOffset: value.length };
  });
  return { tokens, value };
}

function edit(position: number, actorId: string, beforeText: ContributionText, afterText: ContributionText,
  stream: "document" | "live", basis?: number): ContributionRecord {
  return { sourceCursor: { stream, position, ordinal: 0 }, actorId, semanticId: "row", changeKind: "modified",
    targetKind: "script", origin: "user", occurredAt: "2026-12-01T00:00:00Z",
    ...basis === undefined ? {} : stream === "document" ? { liveBasis: basis } : { documentBasis: basis },
    evidence: { kind: "entity", fields: ["text"], before: location, after: location,
      beforeContentId: null, afterContentId: null, beforeText, afterText } };
}

function project(records: ContributionRecord[], text: ContributionText) {
  return projectContributions({ selfActorId: "viewer", reviewed: { liveSequence: 0, documentRevision: 0, commentRevision: 0 },
    window: { includeSelf: false }, showRemoved: true, current: [{ semanticId: "row", collection: "row",
      location, state: "present", text }], pages: [{ boundaryToken: "fixed", coverage: "complete", gaps: [],
      nextPageToken: null, cutoff: { liveSequence: 50, documentRevision: 50, commentRevision: 0 }, records }] });
}

it("never highlights another writer's word in mixed histories, including duplicate pastes and regenerated IDs", () => {
  let verified = 0;
  for (let seed = 1; seed <= 100; seed++) {
    let state = seed, serial = 0;
    const pick = (n: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor(state * n / 2 ** 32);
    };
    // The oracle moves actual word objects. Only snapshots (no owners) reach the projector.
    const row: Word[] = [];
    const history: ContributionRecord[] = [];
    let live = 0, saved = 0;
    for (let step = 1; step <= 18; step++) {
      const owner = "writer-" + step;
      const prior = snapshot(row);
      const index = pick(row.length || 1);
      const kind = row.length ? pick(6) : 0;
      const word = () => ({ id: String(++serial), value: ["go", "go", "wet", "dry"][pick(4)]!, owner });
      if (kind === 1) row.splice(index, 1);
      else if (kind === 2) row[index]!.id = String(++serial);
      else if (kind === 3) {
        row.splice(index, 0, { ...word(), value: row[index]!.value });
        for (const item of row) item.id = String(++serial);
      } else if (kind === 4) row.push(row.splice(index, 1)[0]!);
      else row.splice(pick(row.length + 1), 0, word());
      const now = snapshot(row);
      if (JSON.stringify(now) === JSON.stringify(prior)) continue;
      const save = pick(2) === 0;
      history.push(edit(step, owner, prior, now, save ? "document" : "live", save ? live : saved));
      if (save) saved = step;
      else live = step;
      const claimed = new Set<number>();
      for (const ref of project(history, now).visibleReferences) {
        for (const part of ref.parts) {
          if (part.state !== "current" || !part.part.startsWith("word:")) continue;
          const at = now.tokens.findIndex(t => t.startOffset === part.interval?.startOffset && t.endOffset === part.interval.endOffset);
          expect([row[at]?.owner, claimed.has(at)], 'seed ' + seed + ' step ' + step).toEqual([ref.actorId, false]);
          claimed.add(at);
          verified++;
        }
      }
    }
  }
  expect(verified).toBeGreaterThan(1000);
});

it("only a covered document revision orders a save before a live removal or gap rewrite", () => {
  const row = ["go", "now"].map(value => ({ value, id: value, owner: "Dana" }));
  const plain = snapshot(row), wide = snapshot(row, "  ");
  for (const basis of [undefined, 1, 2]) {
    const insert = edit(2, "Dana", snapshot([]), plain, "document");
    const remove = edit(5, "Alex", plain, snapshot([]), "live", basis);
    expect(project([insert, remove], snapshot([])).overwrittenSummaries.map(s => s.actorId))
      .toEqual(basis === 2 ? ["Dana"] : []);
    const gaps = [edit(2, "Dana", plain, wide, "document"), edit(5, "Alex", plain, wide, "live", basis)];
    expect(project(gaps, wide).visibleReferences.filter(r => r.parts.some(p => p.state === "current")).map(r => r.actorId))
      .toEqual(basis === 2 ? ["Alex"] : []);
  }
});

it("benchmarks five 2k-word pastes with a fresh current snapshot per projection", () => {
  const row = Array.from({ length: 2000 }, (_, i) => ({ id: String(i), value: "go", owner: "A" }));
  const paste = edit(1, "A", snapshot([]), snapshot(row), "live");
  const samples = Array.from({ length: 5 }, () => {
    const now = snapshot(row);
    const start = performance.now();
    const result = project([paste], now);
    const ms = performance.now() - start;
    expect(result.visibleReferences[0]?.parts.filter(p => p.state === "current")).toHaveLength(2000);
    return ms;
  }).sort((a, b) => a - b);
  console.info("2k paste median (ms)", samples[2]);
  expect(samples[2]).toBeLessThan(1000);
});

it("credits recreated brackets to the restoring editor when both original words survived", () => {
  const row = ["go", "now"].map(value => ({ value, id: value, owner: "base" }));
  const plain = snapshot(row);
  const bracketed = snapshot(row, " [");
  bracketed.value += "]";
  const split = snapshot(["go", "right", "now", "away"].map(value => ({ value, id: value, owner: "B" })));
  const result = project([edit(1, "A", plain, bracketed, "live"), edit(2, "B", bracketed, split, "live"),
    edit(3, "C", split, bracketed, "live")], bracketed);
  const credits = result.visibleReferences.flatMap(ref => ref.parts
    .filter(part => part.state === "current" && part.part === "field:text").map(() => ref.actorId));
  expect(credits).toEqual(["C", "C"]);
});

it.each([" ", "  "])("ends a spacing claim when its words cease to be adjacent (%j)", (spacing) => {
  const row = ["go", "now"].map(value => ({ value, id: value, owner: "base" }));
  const wide = snapshot(row, spacing);
  const split = snapshot([row[0]!, { id: "x", value: "right", owner: "B" }, row[1]!]);
  const result = project([edit(1, "A", snapshot(row, spacing === " " ? "  " : " "), wide, "document"), edit(2, "B", wide, split, "live", 1),
    edit(3, "C", split, wide, "live", 1)], wide);
  expect(result.visibleReferences.flatMap(ref => ref.parts.filter(p => p.state === "current").map(() => ref.actorId)))
    .toEqual(["C"]);
});

it("keeps a word with its writer when a live keystroke next to it merges and then splits it back", () => {
  const word = (id: string, value: string) => ({ id, value, owner: "" });
  const credited = (records: ContributionRecord[], text: ContributionText) => {
    const result = project(records, text);
    return {
      current: (result.visibleReferences.flatMap(ref => ref.parts
        .filter(part => part.state === "current" && part.part.startsWith("word:")).map(part => [ref.actorId, part.part]))).sort(),
      // Alex's transient merged word is his own replaced edit; Edgar's word is never lost.
      edgarLost: result.overwrittenSummaries.some(summary => summary.actorId === "Edgar") ||
        result.removedSummaries.some(summary => summary.actorId === "Edgar"),
    };
  };
  // Typing "x" before "now", then Backspace: "now" returns with its original ID.
  const now = snapshot([word("n", "now")]);
  const merged = snapshot([word("x", "xnow")]);
  expect(credited([edit(1, "Edgar", snapshot([]), now, "live"), edit(2, "Alex", now, merged, "live"),
    edit(3, "Alex", merged, now, "live")], now)).toEqual({ current: [["Edgar", "word:n"]], edgarLost: false });
  // Deleting and retyping the space between two of Edgar's words.
  const both = snapshot([word("g", "go"), word("n", "now")]);
  const joined = snapshot([word("g", "gonow")]);
  expect(credited([edit(1, "Edgar", snapshot([]), both, "live"), edit(2, "Alex", both, joined, "live"),
    edit(3, "Alex", joined, both, "live")], both)).toEqual({ current: [["Edgar", "word:g"], ["Edgar", "word:n"]], edgarLost: false });
  // Typing "right" then Space just before "now".
  const typed = snapshot([word("r", "rightnow")]);
  const spaced = snapshot([word("r", "right"), word("n", "now")]);
  expect(credited([edit(1, "Edgar", snapshot([]), now, "live"), edit(2, "Alex", now, typed, "live"),
    edit(3, "Alex", typed, spaced, "live")], spaced)).toEqual({ current: [["Alex", "word:r"], ["Edgar", "word:n"]], edgarLost: false });
  // A different word under the returning ID is Alex's own edit.
  const changed = snapshot([word("n", "new")]);
  expect(credited([edit(1, "Edgar", snapshot([]), now, "live"), edit(2, "Alex", now, merged, "live"),
    edit(3, "Alex", merged, changed, "live")], changed).current).toEqual([["Alex", "word:n"]]);
  // Edgar types "cats" one keystroke at a time; Alex's Backspace makes "cat" his own edit.
  const keys = ["c", "ca", "cat", "cats"].map(value => snapshot([word("c", value)]));
  const typing = keys.map((text, i) => edit(i + 1, "Edgar", i ? keys[i - 1]! : snapshot([]), text, "live"));
  const fixed = snapshot([word("c", "cat")]);
  expect(credited([...typing, edit(5, "Alex", keys[3]!, fixed, "live")], fixed).current).toEqual([["Alex", "word:c"]]);
  // A typo fix: Edgar types "thee", Alex deletes the extra "e".
  const thee = ["t", "th", "the", "thee"].map(value => snapshot([word("t", value)]));
  const the = snapshot([word("t", "the")]);
  expect(credited([...thee.map((text, i) => edit(i + 1, "Edgar", i ? thee[i - 1]! : snapshot([]), text, "live")),
    edit(5, "Alex", thee[3]!, the, "live")], the).current).toEqual([["Alex", "word:t"]]);
});
