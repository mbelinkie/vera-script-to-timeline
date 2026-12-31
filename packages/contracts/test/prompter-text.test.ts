// TL#2009: every stage direction, [OC]/[VO] in line, and nothing in the script blocks it.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { NarrationBlockV2, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";
import { exportPrompter, type PrompterExportSettings } from "../src/prompter-export.js";

type Camera = "OC" | "VO" | "none";
type Block = ScriptDocumentV2["activeDraft"]["blocks"][number];

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const plain: PrompterExportSettings = { includeSectionNavigation: false, includeBeatNumbers: false };
const base = JSON.parse(readFileSync(
  new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8",
)) as { document: ScriptDocumentV2 };

/** Words in square brackets are stage directions; `cuts` starts a camera choice at a spoken word. */
function row(n: number, text: string, cuts: [word: number, camera: Camera][] = [[0, "OC"]]): NarrationBlockV2 {
  const rowId = id(n * 1000);
  const tokens = [...text.matchAll(/[^\s[\]]+/gu)].map((match, index) => {
    const before = text.slice(0, match.index);
    return {
      id: id(n * 1000 + 100 + index), value: match[0],
      startOffset: match.index, endOffset: match.index + match[0].length,
      ...(before.lastIndexOf("[") > before.lastIndexOf("]") ? { spoken: false } : {}),
    };
  });
  const spoken = tokens.filter((token) => !("spoken" in token));
  return {
    type: "narration", id: rowId, orderKey: `r${n}`, text, tokens, version: 1,
    primaryVisualSequence: {
      id: id(n * 1000 + 1), version: 1,
      slots: cuts.map(([word, camera], index) => ({
        id: id(n * 1000 + 10 + index), version: 1, kind: "content",
        relation: { kind: index === 0 ? "base" : "sequential" },
        boundaryBefore: index === 0 ? { kind: "row_start" } : { kind: "spoken_word", anchor: {
          blockId: rowId, tokenId: spoken[word]!.id, affinity: "before",
          quotedWord: spoken[word]!.value, anchorVersion: 1,
        } },
        payload: camera === "OC" ? { kind: "on_camera", presenterChoiceId: null }
          : camera === "none" ? { kind: "undefined", payloadId: id(n * 1000 + 50 + index), description: "To be chosen" }
          : { ...voiceoverPayload(), payloadId: id(n * 1000 + 50 + index) },
        playoutPolicy: "match_structural_interval",
      })),
    },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [],
  } as unknown as NarrationBlockV2;
}

function voiceoverPayload(): object {
  const block = base.document.activeDraft.blocks.find((item) => item.type === "narration");
  const slot = block?.type === "narration" ? block.primaryVisualSequence?.slots[0] : undefined;
  if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Fixture lost its picture.");
  return structuredClone(slot.payload);
}

function script(...blocks: Block[]): ScriptDocumentV2 {
  return { ...structuredClone(base.document), activeDraft: { blocks, supportingItems: [] } };
}

function exported(document: ScriptDocumentV2, settings: PrompterExportSettings = plain) {
  const before = structuredClone(document);
  const result = exportPrompter(document, settings);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  expect(exportPrompter(document, settings)).toEqual(result);
  expect(document).toEqual(before);
  return result;
}

const spokenOf = (result: { sidecar: { beats: { expectedText: string }[] } }) =>
  result.sidecar.beats.map((beat) => beat.expectedText);

describe("stage directions in prompter text", () => {
  it.each([
    ["in the middle", "Hello there [turns away] my friend.", "[OC] Hello there [turns away] my friend.\n"],
    ["at the start", "[holds up the notebook] This entry matters.", "[OC] [holds up the notebook] This entry matters.\n"],
    ["at the end", "Look here. [points]", "[OC] Look here. [points]\n"],
    ["before punctuation", "Hello [waves], friend.", "[OC] Hello [waves], friend.\n"],
    ["inside a quote", "“[softly] Hello there,” she said.", "[OC] “[softly] Hello there,” she said.\n"],
    ["over two lines", "Hello [turns\naway] friend.", "[OC] Hello [turns away] friend.\n"],
  ])("keeps a direction %s", (_name, text, expected) => {
    const result = exported(script(row(1, text)));
    expect(result.text).toBe(expected);
    expect(result.warnings).toEqual([]);
    expect(result.sidecarJson).not.toMatch(/turns|holds|points|waves|softly/u);
  });

  it("includes rows that are only a direction, however they are stored", () => {
    const wholeRow = { ...row(2, "[walks to the pier]"), primaryVisualSequence: row(2, "x").primaryVisualSequence } as NarrationBlockV2;
    const plainRow = row(3, "wait for [the] ferry");
    plainRow.plainDirection = true;
    for (const token of plainRow.tokens) token.spoken = false;
    const directionRow: Block = {
      type: "direction", id: id(4000), orderKey: "r4", text: "Hold for the gull.", buildBehavior: "none", version: 1,
    };
    const result = exported(script(row(1, "First."), wholeRow, plainRow, directionRow, row(5, "Last.")));
    expect(result.text).toBe(
      "[OC] First.\n\n[walks to the pier]\n\n[wait for (the) ferry]\n\n[Hold for the gull.]\n\nLast.\n",
    );
    expect(spokenOf(result)).toEqual(["First.", "Last."]);
  });

  it("never exports a literal stage direction as a camera state", () => {
    const direction: Block = { type: "direction", id: id(2000), orderKey: "r2", text: " OC ", buildBehavior: "none", version: 1 };
    const document = script(row(1, "Hello [VO] there."), direction, row(3, "Next [OC] line.", [[0, "VO"]]), row(4, "Back."));
    const on = exported(document);
    const off = exported(document, { ...plain, includeNonSpokenAnnotations: false });
    expect(on.text).toBe("[OC] Hello [Direction: VO] there.\n\n[Direction: OC]\n\n[VO] Next [Direction: OC] line.\n\n[OC] Back.\n");
    expect(off.text).toBe("[OC] Hello there.\n\n[VO] Next line.\n\n[OC] Back.\n");
    expect(spokenOf(on)).toEqual(["Hello there.", "Next line.", "Back."]);
    expect(on.sidecar.beats).toEqual(off.sidecar.beats);
  });

  it("puts a section label before the direction that opens it", () => {
    const section = { type: "section", id: id(9000), orderKey: "s", title: "Pier", version: 1 } as unknown as Block;
    const direction: Block = { type: "direction", id: id(4000), orderKey: "d", text: "Walk.", buildBehavior: "none", version: 1 };
    const document = script(section, direction, row(1, "Hello."));
    const settings = { ...plain, includeSectionNavigation: true };
    expect(exported(document, settings).text).toBe("[SECTION: Pier]\n[Walk.]\n\n[OC] Hello.\n");
    const off = exported(document, { ...settings, includeNonSpokenAnnotations: false });
    expect(off.text).toBe("[SECTION: Pier]\n[OC] Hello.\n");
    expect(off.sidecar.beats[0]!.navigationCues).toEqual(["Pier"]);
  });

  it("removes directions and notes, but not camera labels, when annotations are off", () => {
    const first = row(1, "[softly] Hello [turns away] there.");
    const word = first.tokens.find((token) => token.value === "there.")!;
    first.annotations = [{ id: id(1900), kind: "performance_note", value: "Slower", includeInPrompter: true, version: 1,
      range: { blockId: first.id, startTokenId: word.id, endTokenId: word.id,
        startAffinity: "before", endAffinity: "after", quotedText: word.value, anchorVersion: 1 } }];
    const document = script(first, { ...row(2, "[exits]") });
    const on = exported(document, { ...plain, includeNonSpokenAnnotations: true });
    const off = exported(document, { ...plain, includeNonSpokenAnnotations: false });
    expect(on.text).toBe("[OC] [softly] Hello\n[PERFORMANCE: Slower]\n[turns away] there.\n\n[exits]\n");
    expect(on.text).toBe(exported(document).text);
    expect(off.text).toBe("[OC] Hello there.\n");
    expect(spokenOf(off)).toEqual(spokenOf(on));
    expect(off.sidecar.beats[0]!.annotations[0]!.visibleInPrompter).toBe(false);
    expect(off.sidecar.settings.includeNonSpokenAnnotations).toBe(false);
  });

  it("refuses a setting that is not true or false", () => {
    const result = exportPrompter(script(row(1, "Hello.")), { ...plain, includeNonSpokenAnnotations: "no" as unknown as boolean });
    expect(result.ok).toBe(false);
  });
});

describe("camera labels in prompter text", () => {
  const simplified = { ...plain, simplifyCameraChanges: true };

  it("drops just the paired markers for five spoken words, even around a stage direction", () => {
    const document = script(row(1, "Watch as the fog [Pause.] rolls past us.", [[0, "OC"], [1, "VO"], [6, "OC"]]));
    const original = exported(document);
    expect(original.text).toBe("[OC] Watch [VO] as the fog [Pause.] rolls past [OC] us.\n");
    expect(exported(document, { ...plain, simplifyCameraChanges: false })).toEqual(original);
    const result = exported(document, simplified);
    expect(result.text).toBe("[OC] Watch as the fog [Pause.] rolls past us.\n");
    expect(result.sidecar.settings).toEqual(simplified);
    expect(result.sidecar.beats).toEqual(original.sidecar.beats);
    expect(result.warnings).toEqual(original.warnings);
  });

  it.each<[string, string, [number, Camera][]]>([
    ["six words", "Watch as the morning fog rolls past us.", [[0, "OC"], [1, "VO"], [7, "OC"]]],
    ["start of sentence", "Watch. The fog clears.", [[0, "OC"], [1, "VO"], [2, "OC"]]],
    ["end of sentence", "Watch this. The fog clears.", [[0, "OC"], [1, "VO"], [2, "OC"]]],
    ["across sentences", "Watch this. The fog clears.", [[0, "OC"], [1, "VO"], [3, "OC"]]],
    ["paragraph break inserted with Return", "Watch\nthe passing ferry now.", [[0, "OC"], [1, "VO"], [4, "OC"]]],
    ["paragraph edge", "Watch\n\nthis now.", [[0, "OC"], [1, "VO"], [2, "OC"]]],
    ["one-way change", "Watch the fog clear.", [[0, "OC"], [1, "VO"]]],
    ["unassigned island", "Watch the fog clear.", [[0, "OC"], [1, "none"], [3, "OC"]]],
    ["unassigned surroundings", "Watch the fog clear.", [[0, "none"], [1, "VO"], [3, "none"]]],
  ])("retains the original cues at %s", (_name, text, cuts) => {
    const document = script(row(1, text, cuts));
    const original = exported(document);
    const result = exported(document, simplified);
    expect(result.text).toBe(original.text);
    expect(result.warnings).toEqual(original.warnings);
  });

  it("retains changes at row boundaries", () => {
    const document = script(row(1, "Watch"), row(2, "the fog", [[0, "VO"]]), row(3, "clear."));
    expect(exported(document, simplified).text).toBe("[OC] Watch\n\n[VO] the fog\n\n[OC] clear.\n");
  });

  it("retains the final one-way cue when two islands share a marker", () => {
    const document = script(row(1, "The ferry arrives now.", [[0, "VO"], [1, "OC"], [2, "VO"], [3, "OC"]]));
    expect(exported(document, simplified).text).toBe("[VO] The ferry arrives [OC] now.\n");
  });

  it("changes camera in the middle of a sentence, on the same line", () => {
    const result = exported(script(row(1, "Watch the beacon as the fog rolls in.", [[0, "OC"], [3, "VO"], [6, "OC"]])));
    expect(result.text).toBe("[OC] Watch the beacon [VO] as the fog [OC] rolls in.\n");
    expect(spokenOf(result)).toEqual(["Watch the beacon as the fog rolls in."]);
    expect(result.sidecar.beats[0]!.hostVisibility).toBe("on_camera");
  });

  it("labels a change before the direction that goes with it, and only at a change", () => {
    const result = exported(script(
      row(1, "Look here. [beat]. [points] Now away.", [[0, "OC"], [3, "VO"]]),
      row(2, "Still away.", [[0, "VO"]]), row(3, "Back.", [[0, "OC"]]),
    ));
    expect(result.text).toBe("[OC] Look here. [beat]. [VO] [points] Now away.\n\nStill away.\n\n[OC] Back.\n");
  });
});

describe("a script issue never blocks prompter text", () => {
  it("labels one passage with no camera choice OC, even after on-camera words, and names it", () => {
    const document = script(row(1, "We are here."), row(2, "The final report arrived today.", [[0, "none"], [3, "VO"]]));
    const result = exported(document);
    expect(result.text).toBe("[OC] We are here.\n\n[OC] The final report [VO] arrived today.\n");
    expect(result.warnings).toEqual([{
      code: "PROMPTER_HOST_VISIBILITY_UNRESOLVED",
      message: "“The final report” has no OC or VO yet, so it is labeled OC (on camera) for safety.",
      jsonPath: "/activeDraft/blocks/1/primaryVisualSequence",
      blockId: id(2000),
      passage: { startTokenId: id(2100), endTokenId: id(2102), text: "The final report" },
    }]);
    expect(result.sidecar.beats[1]!.hostVisibility).toBe("on_camera");
  });

  it("works when every passage has no camera choice", () => {
    const result = exported(script(row(1, "One.", [[0, "none"]]), row(2, "Two.", [[0, "none"]])));
    expect(result.text).toBe("[OC] One.\n\n[OC] Two.\n");
    expect(result.warnings.map((item) => item.passage?.text)).toEqual(["One.", "Two."]);
  });

  it("works when a row's picture sequence is empty", () => {
    const empty = row(1, "Hello there.");
    empty.primaryVisualSequence!.slots = [] as never;
    const result = exported(script(empty));
    expect(result.text).toBe("[OC] Hello there.\n");
    expect(result.warnings.map((item) => item.passage?.text)).toEqual(["Hello there."]);
  });

  it("ignores a stale camera boundary rather than guessing", () => {
    const stale = row(1, "Watch the beacon now.", [[0, "VO"], [2, "OC"]]);
    const slot = stale.primaryVisualSequence!.slots[1]!;
    if (slot.kind !== "content" || slot.boundaryBefore.kind !== "spoken_word") throw new Error("Expected a cut");
    slot.boundaryBefore.anchor.quotedWord = "older";
    const result = exported(script(stale));
    expect(result.text).toBe("[OC] Watch the beacon now.\n");
    expect(result.warnings.map((item) => item.passage?.text)).toEqual(["Watch the beacon now."]);
  });

  it("shows words marked as a direction without complete brackets as a direction", () => {
    const broken = row(1, "Hello softly now friend.");
    broken.tokens[1]!.spoken = false;
    broken.tokens[2]!.spoken = false;
    const result = exported(script(broken));
    expect(result.text).toBe("[OC] Hello [softly now] friend.\n");
    expect(spokenOf(result)).toEqual(["Hello friend."]);
    expect(result.warnings.map((item) => item.code)).toEqual(["PROMPTER_DIRECTION_UNCLEAR"]);
  });

  it("shows the row as written when its saved word positions are wrong", () => {
    const broken = row(1, "Hello [softly] my friend.");
    broken.tokens[2]!.startOffset += 1;
    const result = exported(script(broken, row(2, "Next.", [[0, "VO"]])));
    expect(result.text).toBe("[OC] Hello [softly] my friend.\n\n[VO] Next.\n");
    expect(spokenOf(result)).toEqual(["Hello my friend.", "Next."]);
    expect(result.warnings.map((item) => item.code)).toEqual(["PROMPTER_WORDS_UNREADABLE"]);
  });

  it("leaves out a note whose words changed, and rebuilds stale recording passages", () => {
    const stale = row(1, "One two. Three four.");
    const range = { blockId: stale.id, startTokenId: stale.tokens[0]!.id, endTokenId: stale.tokens[1]!.id,
      startAffinity: "before", endAffinity: "after", quotedText: "old words", anchorVersion: 1 } as const;
    stale.annotations = [{ id: id(1900), kind: "performance_note", value: "Slower", includeInPrompter: true, version: 1, range }];
    stale.performanceBeats = [{ id: id(1901), version: 1, range }];
    const result = exported(script(stale));
    expect(result.text).toBe("[OC] One two. Three four.\n");
    expect(spokenOf(result)).toEqual(["One two.", "Three four."]);
    expect(result.warnings.map((item) => item.code)).toEqual(["PROMPTER_NOTE_SKIPPED", "PROMPTER_BEATS_REBUILT"]);
  });

  it("still refuses a script that cannot be read", () => {
    const damaged = script(row(1, "Hello."));
    (damaged.activeDraft.blocks[0] as { text: unknown }).text = 7;
    const result = exportPrompter(damaged, plain);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.diagnostics.map(({ code }) => code)).toContain("SCHEMA_INVALID");
  });
});

it("never changes the spoken words, whatever is around them", () => {
  const document = script(
    row(1, "[waves] Hello [turns] there, my “[softly] good” friend. [nods]", [[0, "OC"], [2, "VO"], [4, "none"]]),
    row(2, "[exits]"), row(3, "Bye\nnow.", [[0, "none"]]),
  );
  const result = exported(document);
  const words = result.text.replace(/\[[^\]]*\]/gu, " ").replace(/\s/gu, "");
  const spoken = document.activeDraft.blocks.flatMap((block) => block.type === "narration"
    ? block.tokens.filter((token) => token.spoken !== false).map((token) => token.value) : []);
  expect(words).toBe(spoken.join(""));
  expect(spokenOf(result).join("").replace(/\s/gu, "")).toBe(spoken.join(""));
});
