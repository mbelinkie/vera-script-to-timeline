export const people = ["owner", "editor"] as const;
export type Person = typeof people[number];
export type Row = { id: string; text: string };
export type Script = { draft: Row[]; stash: Row[] };
export type Intent =
  | { kind: "type"; row: string; text: string; edge: "start" | "end" }
  | { kind: "move" | "restore"; row: string; before: string | null }
  | { kind: "delete" | "stash" | "undo"; row: string };
export type Change = { actor: Person; action: number; ms: number; intent: Intent };

type Spot = { area: keyof Script; before: string | null };
type Inverse = { row: Row; spot?: Spot; removeText?: string };

/** Independent of Authoring's operations. Apply what a person asked for at input dispatch. */
export class ScriptModel {
  readonly draft: Row[];
  readonly stash: Row[];
  readonly changes: Change[] = [];
  private history: Record<Person, Inverse[]> = { owner: [], editor: [] };

  constructor(initial: Script) {
    this.draft = structuredClone(initial.draft);
    this.stash = structuredClone(initial.stash);
  }

  private take(rows: Row[], id: string) {
    const index = rows.findIndex(row => row.id === id);
    if (index === -1) throw new Error(`Unknown row ${id}`);
    return { row: rows.splice(index, 1)[0]!, before: rows[index]?.id ?? null };
  }

  private put(row: Row, spot: Spot) {
    const rows = this[spot.area];
    const index = rows.findIndex(({ id }) => id === spot.before);
    rows.splice(index === -1 ? rows.length : index, 0, row);
  }

  apply(change: Change) {
    const { actor, intent } = change;
    const history = this.history[actor];
    if (intent.kind === "undo") {
      const inverse = history.pop();
      if (!inverse || inverse.row.id !== intent.row) throw new Error(`No matching Undo for ${actor} on ${intent.row}`);
      const current = [...this.draft, ...this.stash].find(row => row.id === intent.row);
      if (inverse.removeText !== undefined) {
        if (!current) throw new Error(`Undo text in missing row ${intent.row}`);
        current.text = current.text.replace(inverse.removeText, "");
      } else if (inverse.spot) {
        const area = this.draft.includes(current ?? inverse.row) ? this.draft : this.stash;
        const row = current ? this.take(area, current.id).row : inverse.row;
        this.put(row, inverse.spot);
      }
    } else if (intent.kind === "type") {
      const row = this.draft.find(({ id }) => id === intent.row);
      if (!row) throw new Error(`Type in missing row ${intent.row}`);
      row.text = intent.edge === "start" ? intent.text + row.text : row.text + intent.text;
      history.push({ row, removeText: intent.text });
    } else {
      const area = intent.kind === "restore" ? "stash" : "draft";
      const { row, before } = this.take(this[area], intent.row);
      history.push({ row, spot: { area, before } });
      if (intent.kind === "stash") this.stash.push(row);
      if (intent.kind === "move" || intent.kind === "restore") this.put(row, { area: "draft", before: intent.before });
    }
    this.changes.push(change);
  }
}

function countWords(text: string) {
  const counts = new Map<string, number>();
  for (const word of text.match(/\S+/gu) ?? []) counts.set(word, (counts.get(word) ?? 0) + 1);
  return counts;
}

export function differences(expected: readonly Row[], observed: readonly Row[], order = true) {
  const byId = new Map(observed.map(row => [row.id, row.text]));
  const ids = new Set(expected.map(row => row.id));
  const occurring = new Set<string>();
  const extraRows = observed.filter(row => {
    const extra = !ids.has(row.id) || occurring.has(row.id);
    occurring.add(row.id);
    return extra;
  });
  const mismatches = expected.flatMap(row => {
    const actual = byId.get(row.id);
    if (actual === row.text) return [];
    const want = countWords(row.text), got = countWords(actual ?? "");
    const delta = (a: typeof want, b: typeof got) => [...a].flatMap(([word, n]) =>
      Array<string>(Math.max(0, n - (b.get(word) ?? 0))).fill(word));
    return [{ row: row.id, expected: row.text, actual: actual ?? null, missing: delta(want, got), extra: delta(got, want) }];
  });
  const expectedOrder = expected.filter(row => byId.has(row.id)).map(row => row.id);
  const actualOrder = observed.filter(row => ids.has(row.id)).map(row => row.id);
  const firstMove = order ? expectedOrder.findIndex((id, index) => id !== actualOrder[index]) : -1;
  return { mismatches, extraRows, order: firstMove === -1 ? null : {
    index: firstMove, expected: expectedOrder[firstMove]!, actual: actualOrder[firstMove] ?? null,
  } };
}

/** Mulberry32. Only the plan consumes randomness, never observation or timing. */
export function seeded(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let n = Math.imul(state ^ state >>> 15, state | 1);
    n ^= n + Math.imul(n ^ n >>> 7, n | 61);
    return Math.floor(((n ^ n >>> 14) >>> 0) / 2 ** 32 * limit);
  };
}
