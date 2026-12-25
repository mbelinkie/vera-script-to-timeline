import test from "node:test";
import assert from "node:assert/strict";
import { spellingTokens, checkedToken, lookupForms, replaceExact, spellingSuggestions } from "../../packages/project-service-host/browser/spellcheck-core.js";
import { projectDictionaryWordKey, isProjectDictionaryWord } from "../../packages/project-service-host/browser/spellcheck-dictionary-key.js";
import { createEnglishChecker } from "../../packages/project-service-host/browser/spellcheck-vendor.js";
import { createSpellcheckJobHandler } from "../../packages/project-service-host/browser/spellcheck-worker.js";
import { createSpellcheckPreference, SPELLCHECK_KEY, SPELLCHECK_CHANGED } from "../../packages/project-service-host/browser/spellcheck-preference.js";

test("skip opaque URLs/emails, one-letter, all caps, digit-bearing tokens; preserve UTF-16 offsets", () => {
  const text = "😀 A NASA b2b 2abc x-123 https://bad.example/wrdd alice@bad.example www.wrdd.test example.com/wrdd wrd Matthew’s Jose\u0301 sentence.About";
  const tokens = spellingTokens(text);
  assert.deepEqual(tokens.map(x => x.value), ["wrd", "Matthew’s", "Jose\u0301", "sentence", "About"]);
  for (const { value, start, end } of tokens) assert.equal(text.slice(start, end), value);
  assert.equal(tokens[0].start, text.indexOf("wrd Matthew"));
});

test("canonical dictionary membership matches case and combining marks without stripping accents", () => {
  assert.equal(projectDictionaryWordKey("JOSE\u0301"), projectDictionaryWordKey("José"));
  assert.notEqual(projectDictionaryWordKey("Jose"), projectDictionaryWordKey("José"));
  assert.equal(isProjectDictionaryWord("x3"), false);
  assert.throws(() => projectDictionaryWordKey("x3"), TypeError);
  const accepted = new Set([projectDictionaryWordKey("José"), projectDictionaryWordKey("Matthew")]);
  const args = { correct: word => word === "don't" || word === "hello", accepted, key: projectDictionaryWordKey };
  const text = "Jose\u0301 Matthew’s don't wrng’s hello";
  const hits = spellingTokens(text);
  for (const i of [0, 1, 2, 4]) assert.equal(checkedToken(hits[i], args), null);
  const flag = checkedToken(hits[3], args);
  assert.equal(flag.check, "wrng");
  assert.equal(flag.replaceEnd, flag.end - 2);
  assert.equal(replaceExact(text, flag, "wrong"), "Jose\u0301 Matthew’s don't wrong’s hello");
  assert.equal(replaceExact(text.replace("wrng", "word"), flag, "wrong"), null);
  assert.equal(replaceExact(text, flag, "wrong\n"), null);
  assert.equal(replaceExact(text, { ...flag, replaceEnd: flag.end + 1 }, "wrong"), null);
  assert.deepEqual(lookupForms("can’t"), { full: "can't", base: null, suffix: "" });
});

test("actual vendored US English engine accepts known words and returns corrections", () => {
  const engine = createEnglishChecker();
  for (const word of ["hello", "Hello", "don't", "wrong", "color"]) assert.equal(engine.correct(word), true, word);
  for (const word of ["wrng", "recieve", "zzqxzz"]) assert.equal(engine.correct(word), false, word);
  const suggestions = spellingSuggestions(engine, "wrng");
  assert.ok(suggestions.includes("wrong"));
  assert.ok(suggestions.length <= 5);
  assert.equal(suggestions.length, new Set(suggestions).size);
  assert.deepEqual(spellingSuggestions({ suggest: () => ["a", "a", "bad\n", "b", "c", "d", "e", "f"] }, "w"), ["a", "b", "c", "d", "e"]);
});

test("worker echoes job ID, checks canonical accepted words and suggests only on request", () => {
  let initialized = 0;
  const handle = createSpellcheckJobHandler(() => {
    initialized++;
    return createEnglishChecker();
  });
  assert.equal(initialized, 0);
  const tokens = spellingTokens("hello wrng Zzqxzz’s");
  const result = handle({ id: 17, type: "check", accepted: [projectDictionaryWordKey("Zzqxzz")], tokens });
  assert.deepEqual(result, { id: 17, type: "check", flags: [{ ...tokens[1], check: "wrng", replaceEnd: tokens[1].end }] });
  const reply = handle({ id: 18, type: "suggest", value: "wrng" });
  assert.equal(reply.id, 18);
  assert.ok(reply.suggestions.includes("wrong"));
  assert.equal(initialized, 1);
  assert.equal(handle({ id: 19, type: "check", tokens: null }).error, "Spelling check unavailable");
});

function fakeStorage(initial) {
  const data = new Map(initial);
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), clear: () => data.clear() };
}
function storageEvent(events, key, storageArea) {
  const event = new Event("storage");
  Object.assign(event, { key, storageArea });
  events.dispatchEvent(event);
}

test("local preference defaults on, persists, emits only changes, follows matching cross-tab events", () => {
  const storage = fakeStorage();
  const events = new EventTarget();
  const preference = createSpellcheckPreference({ storage: () => storage, events });
  const changes = [];
  let signals = 0;
  events.addEventListener(SPELLCHECK_CHANGED, () => signals++);
  const unsubscribe = preference.subscribe(value => changes.push(value));
  assert.equal(preference.getEnabled(), true);
  preference.setEnabled(false);
  preference.setEnabled(false);
  assert.equal(storage.getItem(SPELLCHECK_KEY), "false");
  assert.deepEqual(changes, [false]);
  storage.setItem(SPELLCHECK_KEY, "true");
  storageEvent(events, "other", storage);
  storageEvent(events, SPELLCHECK_KEY, fakeStorage());
  assert.equal(preference.getEnabled(), false);
  storageEvent(events, SPELLCHECK_KEY, storage);
  assert.equal(preference.getEnabled(), true);
  storage.setItem(SPELLCHECK_KEY, "false");
  storageEvent(events, SPELLCHECK_KEY, storage);
  storage.clear();
  storageEvent(events, null, storage);
  assert.deepEqual(changes, [false, true, false, true]);
  assert.equal(signals, 4);
  unsubscribe();
  preference.setEnabled(false);
  assert.equal(changes.length, 4);
  preference.dispose();
  storage.clear();
  storageEvent(events, null, storage);
  assert.equal(preference.getEnabled(), false);
});

test("initial false and unavailable localStorage preserve in-memory choice", () => {
  const events = new EventTarget();
  const storage = fakeStorage([[SPELLCHECK_KEY, "false"]]);
  const disabled = createSpellcheckPreference({ storage: () => storage, events });
  assert.equal(disabled.getEnabled(), false);
  disabled.dispose();
  const blocked = createSpellcheckPreference({ storage: () => { throw Error("blocked"); }, events });
  assert.equal(blocked.getEnabled(), true);
  blocked.setEnabled(false);
  storageEvent(events, SPELLCHECK_KEY);
  assert.equal(blocked.getEnabled(), false);
  blocked.setEnabled(true);
  assert.equal(blocked.getEnabled(), true);
  blocked.dispose();
});

test("spelling menu caps safe suggestions and routes exact suffix-preserving correction once", async () => {
  const { suggestionsFrom, replacementFor, performSpellingReplacement } = await import("../../packages/project-service-host/browser/spellcheck-menu.js");
  assert.deepEqual(suggestionsFrom({ suggestions: ["wrong", "wrong", "\n", "", "wring", "rang", "ring", "wing", "extra"] }),
    ["wrong", "wring", "rang", "ring", "wing"]);
  const hit = { text: "a wrng’s word", item: { flag: { start: 2, end: 8, replaceEnd: 6, value: "wrng’s" } } };
  assert.deepEqual(replacementFor(hit, "wrong"), { start: 2, end: 6, text: "wrong", after: "a wrong’s word" });
  let current = true, writable = true, calls = 0;
  const controller = { valid: () => current };
  const adapter = { valid: () => writable, replace(edit) { calls++; assert.equal(edit.after, "a wrong’s word"); return true; } };
  assert.equal(performSpellingReplacement(controller, hit, adapter, "wrong"), true);
  current = false;
  assert.equal(performSpellingReplacement(controller, hit, adapter, "wrong"), false);
  current = true; writable = false;
  assert.equal(performSpellingReplacement(controller, hit, adapter, "wrong"), false);
  assert.equal(calls, 1);
});

test("lower-third spelling uses the native input's replacement command, never a separate save", async () => {
  const { replaceLowerThirdSpelling } = await import("../../packages/project-service-host/browser/lower-third.js");
  const input = { isConnected: true, value: "a wrng word",
    setSelectionRange(start, end) { this.start = start; this.end = end; } };
  const commands = [];
  input.ownerDocument = { activeElement: input, execCommand(...args) {
    commands.push(args);
    input.value = input.value.slice(0, input.start) + args[2] + input.value.slice(input.end);
    return true;
  } };
  const hit = { text: input.value }, edit = { start: 2, end: 6, text: "wrong", after: "a wrong word" };
  assert.equal(replaceLowerThirdSpelling(input, hit, edit), true);
  assert.deepEqual(commands, [["insertText", false, "wrong"]]);
  assert.equal(replaceLowerThirdSpelling(input, hit, edit), false);
  assert.equal(commands.length, 1);
});
