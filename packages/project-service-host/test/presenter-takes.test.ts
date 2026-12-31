import { randomUUID } from "node:crypto";
import { applyRowEditV2, applyVisualSequenceEditV2, serializeAuthoringDocumentV2 } from "@vera/contracts/authoring-v2";
import type { PresenterChoicesCommandV2 } from "@vera/contracts/presenter-choices";
import type { PresenterChoiceOptions, PresenterCutRepairs } from "@vera/contracts/presenter-edit";
import type { PresenterTakesView } from "@vera/project-documents";
import { expect, it, vi } from "vitest";
import { choose, narrationRow, takesFixture, takesPath } from "./presenter-takes-fixture.js";

vi.setConfig({ testTimeout: 60_000 });

it("reads the same saved edit for every member and refuses another project and stale requests", async () => {
  const h = await takesFixture();
  try {
    await h.addResearcher();
    const path = takesPath(h.projectId);
    const basis = await h.saved();
    const empty = await h.request(path, "viewer");
    expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({ recordings: [], edit: { nothingRecorded: true }, script: { revision: basis.revision } });

    const analysis = await h.publish(0);
    const row = narrationRow(basis.document, 0);
    const first = analysis.takes.find(take => take.rowId === row.id)!.readings[0]!;
    choose(row, first.readingId, analysis.sentences[first.sentenceIndex]!.words);
    const lost = randomUUID();
    choose(row, lost, analysis.sentences[1]!.words);
    await h.save(basis.document);
    const head = await h.saved();

    const answers = await Promise.all(["owner", "editor", "researcher", "viewer"].map(async role => {
      const response = await h.request(path + "?expectedRevision=" + head.revision, role);
      expect(response.status, role).toBe(200);
      return response.text();
    }));
    expect(new Set(answers).size).toBe(1);
    const answer = JSON.parse(answers[0]!) as PresenterTakesView;
    expect(answer).toMatchObject({ projectId: h.projectId, script: { revision: head.revision, digest: head.digest, documentId: head.document.id },
      edit: { nothingRecorded: false, readingsNotFound: [lost] } });
    expect(answer.recordings.map(r => [r.name, r.shotOn, r.hasPicture])).toEqual([
      ["A001_C003.mov", "2026-12-14", true], ["pickups.wav", "2026-12-15", false],
    ]);
    expect(answer.edit.rows[0]?.sentences.map(sentence => sentence.state)).toEqual(["plays", "changed"]);
    expect(answer.edit.plays.some(play => play.kind === "take" && play.pieces.some(piece => piece.readingId === first.readingId))).toBe(true);

    const stale = await h.request(path + "?expectedRevision=" + basis.revision, "viewer");
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ reason: "stale_script", expectedRevision: basis.revision, revision: head.revision });
    expect((await h.request(path + "?expectedRevision=0&expectedRevision=1", "viewer")).status).toBe(400);
    expect((await h.request(path, "outsider")).status).toBe(403);
    const otherId = randomUUID();
    await h.documents.createProject(h.actors.outsider!, { projectId: otherId, title: "Other script", clientRequestId: randomUUID(),
      document: { ...head.document, id: randomUUID(), projectId: otherId, title: "Other script" } });
    expect((await h.request(takesPath(otherId), "viewer")).status).toBe(403);
    expect((await h.saved()).revision).toBe(head.revision);
  } finally { await h.stop(); }
});

it("keeps the full length of a chosen take left out of the latest analysis", async () => {
  const h = await takesFixture();
  try {
    const original = await h.publish(0);
    const { document } = await h.saved();
    const row = narrationRow(document, 0);
    const take = original.takes.find(take => take.rowId === row.id && take.number === 2)!;
    const reading = take.readings[0]!;
    choose(row, reading.readingId, original.sentences[reading.sentenceIndex]!.words);
    await h.save(document);
    const newer = await h.publish(0, other => other.span.startFrame !== take.span.startFrame);
    expect(newer.takes.some(other => other.takeId === take.takeId)).toBe(false);

    const response = await h.request(takesPath(h.projectId), "viewer");
    expect(response.status).toBe(200);
    const answer = await response.json() as PresenterTakesView;
    expect(answer.edit.rows[0]?.takes).toContainEqual(expect.objectContaining({ takeId: take.takeId, inUse: [2] }));
    expect(answer.takeLengthsMs[take.takeId]).toBeCloseTo(80 * 1001 / 24);
  } finally { await h.stop(); }
});

it("keeps an older take shortlisted after replacing its last chosen sentence", async () => {
  const h = await takesFixture(false, { choices: true });
  try {
    const original = await h.publish(0);
    const { document } = await h.saved();
    const row = narrationRow(document, 0);
    const [first, second] = original.takes;
    const reading = first!.readings[1]!;
    choose(row, reading.readingId, original.sentences[reading.sentenceIndex]!.words);
    await h.save(document);
    await h.publish(0, take => take.order === 2);
    const current = await h.saved();
    const path = takesPath(h.projectId);
    const option = await h.request(path + `?expectedRevision=${current.revision}&rowId=${row.id}&takeId=${second!.takeId}&from=2&to=2`);
    expect(option.status).toBe(200);
    const { options } = await option.json() as { options: PresenterChoiceOptions };
    if (!options.use || !("command" in options.use)) throw new Error("Take 2 should be available to use");
    const next = applyRowEditV2(current.document, current.document.rowEditRevision ?? 0, options.use.command);
    expect(next.ok).toBe(true);
    expect(narrationRow(next.document, 0).presenterShortlist).toEqual([{ id: second!.takeId }, { id: first!.takeId }]);
    await h.save(next.document);

    const response = await h.request(path, "viewer");
    expect(response.status).toBe(200);
    const answer = await response.json() as PresenterTakesView;
    expect(answer.edit.rows[0]?.takes).toEqual(expect.arrayContaining([
      expect.objectContaining({ takeId: first!.takeId, number: 1, inUse: [], shortlisted: true }),
      expect.objectContaining({ takeId: second!.takeId, number: 2, inUse: [2], shortlisted: true }),
    ]));
    expect(answer.takeLengthsMs[first!.takeId]).toBeCloseTo(140 * 1001 / 24);
  } finally { await h.stop(); }
});

it("checks the proposed cuts on one saved revision before offering a reading command", async () => {
  const h = await takesFixture(false, { choices: true });
  try {
    const analysis = await h.publish(0);
    const { document, revision } = await h.saved();
    const rowId = narrationRow(document, 0).id;
    const takeId = analysis.takes.find(take => take.number === 3)!.takeId;
    const basis = takesPath(h.projectId) + "?expectedRevision=" + revision + "&rowId=" + rowId + "&takeId=" + takeId;
    const single = await h.request(basis + "&from=2&to=2");
    expect(single.status).toBe(200);
    expect(await single.json()).toMatchObject({ options: { use: { reason: "no_measured_time" },
      whole: { command: { kind: "edit_presenter_choices" } } } });
    const range = await h.request(basis + "&from=2&to=3");
    expect(range.status).toBe(200);
    expect(await range.json()).toMatchObject({ options: { use: { command: { kind: "edit_presenter_choices",
      changes: [{ kind: "use_reading", rowId }, { kind: "use_reading", rowId }, { kind: "set_shortlist", rowId, takeId, shortlisted: true }] } } } });
    expect((await h.request(basis + "&from=2")).status).toBe(400);
    expect((await h.request(basis + "&from=2&to=3", "outsider")).status).toBe(403);
    expect((await h.saved()).revision).toBe(revision);
  } finally { await h.stop(); }
});

it.each([
  { framing: "Tight throughout", firstSentence: 1, lastSentence: 5, tightSentences: [1, 2, 3, 4, 5],
    jumpCuts: [{ after: 1, into: 2 }, { after: 3, into: 4 }] },
  { framing: "Wide with sentence 2 Tight", firstSentence: 2, lastSentence: 2, tightSentences: [2],
    jumpCuts: [{ after: 3, into: 4 }] },
])("predicts the saved jump cuts for a row framed $framing", async ({ firstSentence, lastSentence, tightSentences, jumpCuts }) => {
  const h = await takesFixture(false, { choices: true });
  try {
    await h.documents.patchSetting(h.projectId, h.actors.owner!, {
      baseSettingsRevision: 0, clientMutationId: randomUUID(), setting: "allowJumpCuts", value: true,
    });
    const analysis = await h.publish(0);
    const { document } = await h.saved();
    const row = narrationRow(document, 0);
    const [first, second] = analysis.takes;
    for (const reading of first!.readings) choose(row, reading.readingId, analysis.sentences[reading.sentenceIndex]!.words);
    const tight = applyVisualSequenceEditV2(document, row.primaryVisualSequence!.version, {
      kind: "set_on_camera_framing_range", blockId: row.id, framing: "tight",
      startTokenId: analysis.sentences[firstSentence - 1]!.words[0].id,
      endTokenId: analysis.sentences[lastSentence - 1]!.words.at(-1)!.id,
    });
    expect(tight.ok).toBe(true);
    await h.save(tight.document);
    const { revision } = await h.saved();
    const path = takesPath(h.projectId) + `?expectedRevision=${revision}&rowId=${row.id}`;
    const plays = await h.request(path + "&play=current", "viewer");
    expect(plays.status).toBe(200);
    expect(await plays.json()).toMatchObject({ playback: { spans: [1, 2, 3, 4, 5].map(sentence => ({
      sentence, takeId: first!.takeId, framing: tightSentences.includes(sentence) ? "tight" : "wide",
    })) } });
    const proposal = await h.request(path + `&play=proposed&takeId=${second!.takeId}&from=2&to=3`);
    expect(proposal.status).toBe(200);
    const proposed = await proposal.json() as { options: PresenterChoiceOptions; playback: unknown };
    expect(proposed).toMatchObject({
      playback: { spans: [first!, second!, second!, first!, first!].map(({ takeId }, index) => ({
        takeId, sentence: index + 1, framing: tightSentences.includes(index + 1) ? "tight" : "wide",
      })), jumpCuts },
      options: { use: { command: { kind: "edit_presenter_choices" } } },
    });
    const saved = await h.saved();
    expect(saved.revision).toBe(revision);
    expect(serializeAuthoringDocumentV2(saved.document)).toBe(serializeAuthoringDocumentV2(tight.document));

    const use = proposed.options.use;
    if (!use || !("command" in use)) throw new Error("Take 2 should be available to use");
    const next = applyRowEditV2(saved.document, saved.document.rowEditRevision ?? 0, use.command);
    expect(next.ok).toBe(true);
    await h.save(next.document);
    const committed = await h.saved();
    const current = await h.request(takesPath(h.projectId) + `?expectedRevision=${committed.revision}&rowId=${row.id}&play=current`);
    expect(current.status).toBe(200);
    const { playback } = await current.json() as { playback: unknown };
    expect(playback).toEqual(proposed.playback);
  } finally { await h.stop(); }
});

it("uses project settings in reading previews and refuses a Viewer’s cover command", async () => {
  const h = await takesFixture(false, { choices: true });
  try {
    const analysis = await h.publish(0);
    const { document } = await h.saved();
    const row = narrationRow(document, 0);
    const [first, alternate] = analysis.takes;
    for (const reading of first!.readings) choose(row, reading.readingId, analysis.sentences[reading.sentenceIndex]!.words);
    await h.save(document);
    const basis = await h.saved();
    const path = takesPath(h.projectId) + `?expectedRevision=${basis.revision}&rowId=${row.id}`;
    const audition = path + `&play=proposed&takeId=${alternate!.takeId}&from=2&to=3`;
    const automatic = await h.request(audition);
    const proposed = await automatic.json() as { options: PresenterChoiceOptions; playback: unknown };
    expect(proposed.playback).toMatchObject({ jumpCuts: [] });
    const auto = proposed.options.use;
    expect(auto && "command" in auto && auto.command.changes.find(change => change.kind === "frame_reading"))
      .toMatchObject({ kind: "frame_reading", rowId: row.id, framing: "tight", by: "vera" });
    await h.documents.patchSetting(h.projectId, h.actors.owner!, {
      baseSettingsRevision: 0, clientMutationId: randomUUID(), setting: "allowJumpCuts", value: true,
    });
    const allowed = await h.request(audition);
    const { options, playback, tight } = await allowed.json() as { options: PresenterChoiceOptions; playback: unknown;
      tight?: { command: PresenterChoicesCommandV2; playback: unknown } };
    expect(playback).toMatchObject({ jumpCuts: [{ after: 1, into: 2 }, { after: 3, into: 4 }] });
    const use = options.use!;
    if (!("command" in use)) throw new Error("Expected a use command");
    expect(use.command.changes.some(change => change.kind === "frame_reading")).toBe(false);
    expect(tight?.playback).toMatchObject({ jumpCuts: [] });
    expect(tight?.command.changes).toEqual([...use.command.changes,
      expect.objectContaining({ kind: "frame_reading", rowId: row.id, framing: "tight", by: "hand" })]);
    const applied = applyRowEditV2(basis.document, basis.document.rowEditRevision ?? 0, use.command);
    expect(applied.ok).toBe(true);
    await h.save(applied.document);
    const head = await h.saved();
    const cut = takesPath(h.projectId) + `?expectedRevision=${head.revision}&rowId=${row.id}&cut=${analysis.sentences[1]!.words[0].id}`;
    const offer = await h.request(cut);
    const { repairs } = await offer.json() as { repairs: PresenterCutRepairs };
    expect(repairs.framing).toHaveLength(2);
    expect(repairs.reading).toBeDefined();
    expect(repairs.keep).toBeDefined();
    const denied = await h.request("/authoring/command", "viewer", { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: repairs.cover, document: head.document, expectedRowEditRevision: head.document.rowEditRevision ?? 0 }),
    });
    expect(denied.status).toBe(403);
    expect(await h.saved()).toEqual(head);
  } finally { await h.stop(); }
});
