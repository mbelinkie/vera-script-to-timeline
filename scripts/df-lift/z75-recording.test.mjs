/* global URL, URLSearchParams */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bySection, dayName, entryKey, entryNote, filterEntries, filtering, firstAndLast, FILTERS, offeredOptions, pictureName, quoteParts,
} from "../../packages/project-service-host/browser/next/z75-recording-model.js";
import { recordingRead, startRecordingRead } from "../../packages/project-service-host/browser/next/recording-read.js";
import { row2Selected, row2Tab, sidebarPanel, tabAddress } from "../../packages/project-service-host/browser/next/sidebar-navigation.js";
import { recordingBindings, row2Counts } from "../../packages/project-service-host/browser/next/z11-row2-data.js";
import recordingRegion from "../../packages/project-service-host/browser/next/98-z75-recording.region.js";

const entry = (fields = {}) => ({ kind: "never_recorded", sectionId: "s1", rowId: "r", startTokenId: "a", endTokenId: "b", sentences: 5,
  picture: "on_camera", hasTakes: false, pickups: [], cutaway: null, quote: "One two.", changed: [], availability: null, changedAt: null, addedAt: null, ...fields });
// Ten units a letter is enough to test where lines break.
const measure = text => text.length * 10;
const now = new Date(2026, 11, 20);

test("a visual not chosen is neither On camera nor Voice only", () => {
  const entries = [entry(), entry({ picture: "voice_only" }), entry({ picture: null })];
  assert.deepEqual(entries.map(pictureName), ["On camera", "Voice only", "Visual not chosen"]);
  for (const [index, picture] of ["on_camera", "voice_only", "undecided"].entries()) {
    assert.deepEqual(filterEntries(entries, { picture }), [entries[index]]);
  }
});

test("filters combine, and an unknown one is ignored", () => {
  const pickup = { id: "p", note: "", startTokenId: "a", endTokenId: "b" };
  const entries = [entry({ kind: "changed", hasTakes: true, availability: "offline" }), entry({ kind: "changed", picture: "voice_only" }),
    entry({ kind: "pickup", pickups: [pickup] }), entry({ kind: "video_missing" })];
  const found = chosen => filterEntries(entries, chosen).map(item => entries.indexOf(item));
  assert.deepEqual(found({ needs: "changed" }), [0, 1]);
  assert.deepEqual(found({ needs: "changed", picture: "on_camera" }), [0]);
  assert.deepEqual(found({ needs: "video_missing" }), [3]);
  assert.deepEqual([found({ more: "pickup" }), found({ more: "takes" }), found({ more: "offline" })], [[2], [0], [0]]);
  assert.deepEqual([found({}), filtering({}), filtering({ needs: "nothing" }), filtering({ needs: "changed" })], [[0, 1, 2, 3], false, false, true]);
});

test("Recording offline is offered only once something can say where a recording is", () => {
  const more = FILTERS.find(({ key }) => key === "more");
  const offered = (availabilities, chosen = {}) =>
    offeredOptions(more, chosen, availabilities.map(availability => entry({ availability }))).map(({ value }) => value);
  assert.deepEqual(offered([]), ["pickup", "takes"]);
  assert.deepEqual(offered([null, "unknown"]), ["pickup", "takes"]);
  assert.deepEqual(offered([null, "available"]), ["pickup", "takes", "offline"]);
  assert.deepEqual(offered(["unknown", "offline"]), ["pickup", "takes", "offline"]);
  assert.deepEqual(offered(["unknown"], { more: "offline" }), ["pickup", "takes", "offline"]);
});

test("entries are grouped by section in script order, with those above the first section named", () => {
  const status = { sections: [{ sectionId: null, title: null }, { sectionId: "s1", title: "One" }, { sectionId: "s2", title: " " }] };
  const sections = bySection(status, [entry({ sectionId: null }), entry(), entry(), entry({ sectionId: "s2" })]);
  assert.deepEqual(sections.map(({ title, entries }) => [title, entries.length]), [["Before the first section", 1], ["One", 2], ["Untitled section", 1]]);
});

test("each entry has one short line under its quote", () => {
  const changedAt = new Date(2026, 11, 9, 23, 30).toISOString();
  assert.equal(entryNote(entry({ kind: "changed", changedAt }), null, now), "Changed 9 Dec");
  assert.equal(entryNote(entry({ kind: "changed", changedAt, availability: "offline" }), null, now), "Changed 9 Dec · original recording offline");
  assert.equal(entryNote(entry({ kind: "changed" }), null, now), "Changed since it was recorded");
  const missing = side => entryNote(entry({ kind: "video_missing", cutaway: side && { side } }), null, now);
  assert.deepEqual([missing("before"), missing("after"), missing(null)],
    ["Voice recorded · cutaway ends earlier", "Voice recorded · cutaway starts later", "Voice recorded"]);
  assert.deepEqual([entryNote(entry(), null, now), entryNote(entry({ sentences: 1 }), null, now)], ["5 sentences", "1 sentence"]);
  assert.equal(entryNote(entry({ hasTakes: true }), null, now), "No usable take");
  const addedAt = new Date(2026, 11, 2, 0, 30).toISOString();
  assert.equal(entryNote(entry({ addedAt }), "2026-12-01", now), "Added 2 Dec, after the shoot");
  // Added on the shoot day, or no shoot date: nobody can say it came after.
  for (const shot of ["2026-12-02", null]) assert.equal(entryNote(entry({ addedAt }), shot, now), "5 sentences");
  assert.equal(entryNote(entry({ kind: "pickup", pickups: [{ note: " Slower " }] }), null, now), "Slower");
  assert.equal(entryNote(entry({ kind: "pickup", pickups: [{ note: "" }] }), null, now), "Recorded");
  assert.equal(dayName(new Date(2025, 0, 3).toISOString(), now), "3 Jan 2025");
});

test("a passage is shown whole when it fits, and otherwise as its first and last words", () => {
  assert.equal(firstAndLast("Short enough.", 300, measure), "Short enough.");
  const long = "The harbor bell sounded just after dawn, and the old ferry terminal came slowly back to life while the keeper read the morning tide table.";
  const text = firstAndLast(long, 300, measure);
  const [opening, closing] = text.split(" … ");
  assert.ok(long.startsWith(opening) && long.endsWith(closing), text);
  assert.doesNotMatch(opening, /( (the|and|a|of|to|while)|[,;:])$/u);
  assert.doesNotMatch(closing, /^(the|and|a|of|to|while) /u);
  assert.equal(firstAndLast("Incomprehensibilities " + "x".repeat(80) + " end.", 200, measure), "Incomprehensibilities … end.");
  assert.equal(firstAndLast("x".repeat(80), 200, measure), "x".repeat(80));
});

test("changed words that would be cut off stay visible, with … in front", () => {
  const quote = "One two three four five six seven eight nine ten eleven twelve thirteen fourteen.";
  const from = quote.indexOf("thirteen"), part = (changed, width = 200) => quoteParts(entry({ kind: "changed", quote, changed }), width, measure);
  assert.deepEqual(part([[from, from + 8]], 900), [[quote.slice(0, from), false], ["thirteen", true], [" fourteen.", false]]);
  const late = part([[from, from + 8]]);
  assert.equal(late[0][0], "… ");
  assert.ok(late.some(([text, changed]) => changed && text === "thirteen"), JSON.stringify(late));
  const early = part([[4, 7]]);
  assert.deepEqual([early[1], early.at(-1)], [["two", true], [" …", false]]);
  // More changed words than two lines hold: from the first of them on.
  assert.deepEqual(part([[4, quote.length]]).slice(0, 2).map(([text]) => text.slice(0, 7)), ["… ", "two thr"]);
  // "Presenter video needed" quotes only its own words, and marks none.
  assert.deepEqual(quoteParts(entry({ kind: "video_missing", quote: "just below it." }), 200, measure), [["just below it.", false]]);
});

test("two pickups on the same words are two entries", () => {
  const pickup = id => entry({ kind: "pickup", pickups: [{ id, note: "" }] });
  assert.notEqual(entryKey(pickup("p1")), entryKey(pickup("p2")));
});

test("the Recording tab opens for everyone who can read the script, and Stash still does not for a Viewer", () => {
  assert.equal(sidebarPanel(new URLSearchParams("panel=recording")), "recording");
  assert.equal(new URL(tabAddress("https://local.example/next/?project=p", "recording")).searchParams.get("panel"), "recording");
  for (const role of ["producer", "editor", "researcher", "viewer"]) assert.equal(row2Tab(row2Selected(role, "recording")), "recording", role);
  assert.equal(row2Selected("someone", "recording"), "role-viewer");
  assert.equal(row2Tab(row2Selected("viewer", "stash")), "library");
  const counts = { library: null, stash: 0, comments: 0, contributions: null };
  const label = (state, tab, count) => recordingBindings(state, { ...counts, recording: count })[tab + ":aria-label"];
  assert.equal(label("default", "0.6.2", 11), "Recording, 11 passages to record. Opens the recording list in the sidebar.");
  assert.equal(label("recording", "0.6.2", 1), "Recording, 1 passage to record. Closes the recording list in the sidebar.");
  assert.equal(label("viewer-recording", "0.4.2", null), "Recording, count unavailable. Closes the recording list in the sidebar.");
});

test("the saved project stays plain data that can be copied, and a redraw still finds its read", async () => {
  const saved = { project: { projectId: "p" }, head: { document: null } };
  const reply = { script: { revision: 1 }, sections: [], entries: [entry()] };
  recordingRegion.read({ savedProject: saved }, async () => ({ ok: true, json: async () => reply }));
  await recordingRead(saved).refresh();
  assert.deepEqual(globalThis.structuredClone(saved), saved);
  const redrawn = { ...saved, head: { document: null } };
  assert.equal(recordingRead(redrawn), recordingRead(saved));
  assert.equal(row2Counts(redrawn).recording, 1);
  assert.equal("recording" in row2Counts({ project: { projectId: "p" } }), false);
});

test("a failed or older read never replaces a newer list, and one asked for meanwhile runs after it", async () => {
  const status = revision => ({ script: { revision }, sections: [], entries: Array(revision).fill(entry()) });
  const replies = [status(3), status(2), new Error("offline"), status(4), status(5)];
  let asked = 0;
  const get = async path => {
    assert.equal(path, "/authoring/projects/p/presenter-recordings/status");
    const reply = replies[asked++];
    if (reply instanceof Error) throw reply;
    return { ok: true, json: async () => reply };
  };
  const read = startRecordingRead(get, "p");
  let told = 0;
  read.subscribe(() => { told += 1; });
  assert.equal(read.count, null);
  await read.refresh();
  assert.deepEqual([asked, told, read.count, read.revision], [2, 1, 3, 3]);
  await read.refresh();
  assert.deepEqual([read.failed, read.count], [true, 3]);
  await Promise.all([read.refresh(), read.refresh()]);
  assert.deepEqual([asked, read.failed, read.count], [5, false, 5]);
  assert.equal(read.wait, 400);
  const bad = status => startRecordingRead(async () => ({ ok: false, status }), "p");
  const busy = bad(503), waits = [];
  for (let n = 0; n < 8; n += 1) { await busy.refresh(); waits.push(busy.wait); }
  assert.ok(waits.every((wait, n) => wait >= 2_000 && wait <= 60_000 && (n === 0 || wait >= waits[n - 1])), String(waits));
  assert.equal(waits.at(-1), 60_000);
  for (const code of [401, 403]) {
    const closed = bad(code);
    await closed.refresh();
    assert.equal(closed.wait, null, String(code));
  }
  const refused = startRecordingRead(async () => ({ ok: true, json: async () => ({ entries: 3 }) }), "p");
  await refused.refresh();
  assert.deepEqual([refused.failed, refused.status], [true, null]);
});
