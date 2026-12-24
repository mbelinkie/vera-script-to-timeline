import { Ajv2020 } from "ajv/dist/2020.js";
import * as formatsModule from "ajv-formats";
import { describe, expect, it } from "vitest";
import schema from "../../../contracts/authoring-project-dictionary-v1.schema.json" with { type: "json" };
import type {
  AddProjectDictionaryWordV1,
  AuthoringProjectDictionaryV1,
  ProjectDictionaryMutationV1,
} from "../src/generated/contracts-v2.js";
import { isProjectDictionaryWord, projectDictionaryWordKey } from "../src/project-dictionary.js";

const ajv = new Ajv2020({ strict: true, allErrors: true });
formatsModule.default.default(ajv);
const validateList = ajv.compile<AuthoringProjectDictionaryV1>(schema);
const validateAdd = ajv.getSchema<AddProjectDictionaryWordV1>(schema.$id + "#/$defs/AddProjectDictionaryWordV1")!;
const validateMutation = ajv.getSchema<ProjectDictionaryMutationV1>(schema.$id + "#/$defs/ProjectDictionaryMutationV1")!;
const projectId = "00000000-0000-4000-8000-000000000001";
const list = (words: unknown) => ({ schemaVersion: "authoring-project-dictionary/v1", projectId, words });

describe("project dictionary word and wire contracts", () => {
  it("accepts original spellings across scripts, combining marks, and supported punctuation", () => {
    for (const word of [
      "Matthew", "O’Neill", "'Tis", "Jean-Luc", "Jean‐Luc", "Jean‑Luc",
      "東京", "Καλημέρα", "हिन्दी", "முருகன்", "ไทยที่", "Jose\u0301",
      "𐐀".repeat(64), "é".repeat(64), "\u0958".repeat(64),
    ]) {
      expect(isProjectDictionaryWord(word), word).toBe(true);
      expect(validateAdd({ word }), word).toBe(true);
      expect(validateList(list([word])), word).toBe(true);
      expect(validateMutation({ projectId, word, changed: true }), word).toBe(true);
    }
  });

  it("rejects invalid words identically in the helper and all wire shapes", () => {
    for (const word of [
      "", "a".repeat(65), "𐐀".repeat(65), "two words", "a\n", "a\r",
      " a", "a ", "a1", "a/b", "-", "’", "🙂", null, 42,
      "\u0301", "\u0301a", "'\u0301a", "\ud800", "a\u0000",
    ]) {
      expect(isProjectDictionaryWord(word), JSON.stringify(word)).toBe(false);
      expect(validateAdd({ word }), JSON.stringify(word)).toBe(false);
      expect(validateList(list([word])), JSON.stringify(word)).toBe(false);
      expect(validateMutation({ projectId, word, changed: false }), JSON.stringify(word)).toBe(false);
    }
    expect(() => projectDictionaryWordKey("two words")).toThrow(TypeError);
  });

  it("normalizes only the key using pinned Unicode simple folding and NFC", () => {
    for (const group of [
      ["Matthew", "MATTHEW"], ["Σ", "σ", "ς"], ["K", "k", "K"],
      ["S", "s", "ſ"], ["ß", "ẞ"], ["𐐀", "𐐨"], ["ﬅ", "ﬆ"],
      ["José", "Jose\u0301", "JOSÉ", "JOSE\u0301"],
      ["Ꭰ", "ꭰ"], ["x\u0345", "xι"],
    ]) {
      expect(new Set(group.map(projectDictionaryWordKey)).size, group.join(" / ")).toBe(1);
    }
    for (const [a, b] of [
      ["I", "ı"], ["I", "İ"], ["ß", "SS"], ["ﬆ", "st"],
      ["Jose", "José"], ["O'Neill", "O’Neill"],
    ] as const) {
      expect(projectDictionaryWordKey(a)).not.toBe(projectDictionaryWordKey(b));
    }
    const long = "\u0958".repeat(64);
    expect([...projectDictionaryWordKey(long)]).toHaveLength(128);
    expect(projectDictionaryWordKey(long)).toBe(projectDictionaryWordKey(long).normalize("NFC"));
    expect([...long]).toHaveLength(64);
  });

  it("keeps request, list, and mutation shapes closed and enforces list bounds", () => {
    expect(validateList(list([]))).toBe(true);
    expect(validateList(list(["Name", "Name"]))).toBe(false);
    const words = Array.from({ length: 5001 }, (_, i) =>
      "Word" + i.toString(26).replace(/[0-9a-p]/gu, (c) => String.fromCharCode(97 + parseInt(c, 26))),
    );
    expect(validateList(list(words.slice(0, 5000)))).toBe(true);
    expect(validateList(list(words))).toBe(false);
    expect(validateList({ ...list([]), extra: 1 })).toBe(false);
    expect(validateList({ ...list([]), projectId: "invalid" })).toBe(false);
    expect(validateList({ ...list([]), schemaVersion: "authoring-project-dictionary/v2" })).toBe(false);
    expect(validateAdd({})).toBe(false);
    expect(validateAdd({ word: "Name", role: "producer" })).toBe(false);
    expect(validateMutation({ projectId, word: "Name" })).toBe(false);
    expect(validateMutation({ projectId, word: "Name", changed: "true" })).toBe(false);
    expect(validateMutation({ projectId, word: "Name", changed: false, extra: 1 })).toBe(false);
    expect(validateMutation({ projectId, word: "Name", changed: false })).toBe(true);
  });
});
