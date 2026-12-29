import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { CROSS_DISSOLVE_MENU_ID } from "@vera/contracts/transition-menu-v2";
import type { PresenterAnalysisSubmissionV1, ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectAuthorizationService, type SqlClient, type SqlPool } from "@vera/project-authorization";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  effectiveSettings, fingerprint, PROJECT_SETTINGS_DEFAULTS, settingValue, sha256,
  type ProjectSettingKey,
} from "../src/model.js";
import { ProjectDocumentService, type PatchSettingInput } from "../src/service.js";
import { applyProjectPresenterRecordingsMigration } from "../src/migration.js";
import { PresenterRecordingsService } from "../src/presenter-recordings.js";
import { harness, initialProject, settingsFor } from "./helpers.js";

vi.setConfig({ testTimeout: 90_000 });
const cleanups: Array<() => Promise<void>> = [];
async function setup(document?: ScriptDocumentV2) {
  const h = await harness();
  cleanups.push(async () => { await h.db.close(); });
  const project = { ...initialProject(), ...(document && { projectId: document.projectId, document }) };
  await h.service.createProject(h.owner, project);
  return { ...h, projectId: project.projectId };
}
afterEach(async () => { for (const close of cleanups.splice(0)) await close(); });

function patch(baseSettingsRevision: number, setting: ProjectSettingKey, value: unknown): PatchSettingInput {
  return { baseSettingsRevision, setting, value, clientMutationId: randomUUID() };
}
function still() {
  return {
    mediaReferenceId: randomUUID(), artifactId: randomUUID(), artifactVersion: 1,
    contentHash: "sha256:" + "c".repeat(64), projectRelativeLocator: "media/still.png",
    width: 1920, height: 1080, provenance: { origin: "local_import", originalFilename: "still.png" },
  };
}

describe("authorized per-setting storage", () => {
  it("persists and resets every setting, preserving immutable IDs, hashes and revision receipts", async () => {
    const { script, submissions } = JSON.parse(readFileSync(new URL(
      "../../../tests/data/presenter_recordings/example.v1.json", import.meta.url), "utf8")) as {
      script: ScriptDocumentV2; submissions: [PresenterAnalysisSubmissionV1];
    };
    const { service, db, auth, projectId, owner } = await setup(script);
    await applyProjectPresenterRecordingsMigration(db);
    const { analysis } = await new PresenterRecordingsService(auth).publish(projectId, owner, submissions[0]);
    expect(await service.getSettings(projectId, owner)).toEqual({
      projectId, settingsRevision: 0, digest: null, settings: null, effective: effectiveSettings(null),
    });
    const presenterStill = still();
    const values: Array<[ProjectSettingKey, unknown]> = [
      ["narrationPace", { source: "measured", manualWordsPerMinute: 150,
        measured: { sampleMediaReferenceId: analysis.takes[0]!.takeId, spokenWords: 13, durationMs: 6256, wordsPerMinute: 125 } }],
      ["narratorVoice", PROJECT_SETTINGS_DEFAULTS.narratorVoice],
      ["videoFormat", PROJECT_SETTINGS_DEFAULTS.videoFormat],
      ["imageBackground", { mode: "solid", color: "#123abc" }],
      ["presenterImage", { presenterStill, framingProfile: {
        ...PROJECT_SETTINGS_DEFAULTS.framingProfile, stillContentHash: presenterStill.contentHash,
      } }],
      ["visualOnlyStillDurationMs", 3000], ["imageMotionDefault", { mode: "none" }], ["hideEncodedBars", false],
      ["highlightAppearance", { dimPercent: 0, featherPageUnits: 40 }], ["allowJumpCuts", true], ["rowAudioLowAttenuationDb", -7.5],
    ];
    let revision = 0;
    let settingsId: string | undefined;
    for (const [setting, value] of values) {
      const input = patch(revision, setting, value);
      const receipt = await service.patchSetting(projectId, owner, input);
      revision++;
      expect(receipt).toEqual({ projectId, settingsRevision: revision, setting, value,
        clientMutationId: input.clientMutationId, duplicateDelivery: false, digest: receipt.digest });
      expect(receipt.digest).toMatch(/^sha256:[a-f0-9]{64}$/u);
      const view = await service.getSettings(projectId, owner);
      const doc = view.settings!;
      settingsId ??= doc.id;
      expect(doc.id).toBe(settingsId);
      expect(doc.version).toBe(revision);
      expect(settingValue(doc, setting)).toEqual(value);
      if (setting === "highlightAppearance") expect(view.effective.highlightAppearance).toEqual(value);
      const { settingsHash, ...body } = doc;
      expect(settingsHash).toBe(fingerprint(body));
      expect(view.digest).toBe(sha256(JSON.stringify(doc)));
      expect(await service.patchSetting(projectId, owner, input)).toEqual({ ...receipt, duplicateDelivery: true });
    }
    // The selected value was set at revision 9, before the head reached 11.
    await expect(service.patchSetting(projectId, owner, patch(8, "highlightAppearance", null)))
      .rejects.toMatchObject({ code: "setting_conflict", status: 409, metadata: {
        currentValue: { dimPercent: 0, featherPageUnits: 40 }, currentSettingsRevision: 11,
      } });
    for (const [setting] of values) {
      expect((await service.patchSetting(projectId, owner, patch(revision++, setting, null))).value).toBeNull();
      expect(settingValue((await service.getSettings(projectId, owner)).settings, setting)).toBeNull();
    }
    expect((await service.getSettings(projectId, owner)).effective).toEqual(effectiveSettings(null));
    const history = await db.query<{ settings_revision: number; expected_revision: number; settings_json: string; content_digest: string }>(
      "SELECT settings_revision,expected_revision,settings_json,content_digest FROM stt_settings_revisions WHERE project_id=$1 ORDER BY settings_revision",
      [projectId],
    );
    expect(history.rows).toHaveLength(2 * values.length);
    for (const [i, row] of history.rows.entries()) {
      expect(Number(row.settings_revision)).toBe(i + 1);
      expect(Number(row.expected_revision)).toBe(i);
      expect(row.content_digest).toBe(sha256(row.settings_json));
    }
    await expect(db.query("DELETE FROM stt_settings_revisions WHERE project_id=$1", [projectId])).rejects.toThrow();
  });

  it("lets a Producer change transition settings during an Editor write session and refuses removal of defaults", async () => {
    const { service, auth, projectId, owner, editor } = await setup();
    await auth.changeMembership(projectId, owner, editor.principalId, "editor");
    const head = await service.getDocument(projectId, editor);
    const writeSessionId = await auth.openWriteSession(projectId, editor);
    const entries = [{ id: CROSS_DISSOLVE_MENU_ID, startingDurationFrames: 16 }];
    const defaults = { presenterToBroll: CROSS_DISSOLVE_MENU_ID, brollToPresenter: null, brollToBroll: CROSS_DISSOLVE_MENU_ID };
    const save = patch(0, "transitions", { entries, defaults });
    await expect(service.patchSetting(projectId, editor, save)).rejects.toMatchObject({ status: 403 });
    const saved = await service.patchSetting(projectId, owner, save);
    expect(saved.value).toEqual({ entries, defaults });
    expect(await service.getDocument(projectId, editor)).toEqual(head);
    await expect(service.putDocument(projectId, editor, {
      clientMutationId: randomUUID(), expectedRevision: head.revision, writeSessionId,
      document: { ...head.document, title: "Still editing" },
    })).resolves.toMatchObject({ revision: head.revision + 1 });
    const noDefaults = { presenterToBroll: null, brollToPresenter: null, brollToBroll: null };
    await expect(service.patchSetting(projectId, owner, patch(saved.settingsRevision, "transitions", {
      entries: [], defaults: noDefaults,
    }))).rejects.toMatchObject({ status: 409, metadata: {
      operationCode: "TRANSITION_IS_DEFAULT", defaults: "Presenter to B-roll, B-roll to B-roll",
    } });
    const cleared = await service.patchSetting(projectId, owner, patch(saved.settingsRevision, "transitions", {
      entries, defaults: noDefaults,
    }));
    await expect(service.patchSetting(projectId, owner, patch(cleared.settingsRevision, "transitions", {
      entries: [], defaults: noDefaults,
    }))).resolves.toMatchObject({ value: { entries: [], defaults: noDefaults } });
  });

  it("merges stale disjoint edits, rejects changed selected values, replays historical receipts and allows A-B-A", async () => {
    const { service, db, auth, projectId, owner, editor } = await setup();
    await auth.changeMembership(projectId, owner, editor.principalId, "producer");
    const voice = patch(0, "narratorVoice", PROJECT_SETTINGS_DEFAULTS.narratorVoice);
    const first = await service.patchSetting(projectId, editor, voice);
    const pace = patch(0, "narrationPace", { source: "manual", manualWordsPerMinute: 175 });
    const second = await service.patchSetting(projectId, owner, pace);
    expect(second.settingsRevision).toBe(2);
    expect((await service.getSettings(projectId, owner)).settings).toMatchObject({
      narratorVoice: voice.value, narrationPace: pace.value,
    });
    await expect(service.patchSetting(projectId, owner, patch(0, "narratorVoice", null)))
      .rejects.toMatchObject({ code: "setting_conflict", status: 409, metadata: {
        setting: "narratorVoice", currentValue: voice.value, currentSettingsRevision: 2,
      } });
    await service.patchSetting(projectId, owner, patch(2, "narratorVoice", null));
    const fourth = await service.patchSetting(projectId, owner, patch(0, "narratorVoice", voice.value));
    expect(fourth.settingsRevision).toBe(4);
    const changed = await service.patchSetting(projectId, owner, patch(4, "narrationPace", {
      source: "manual", manualWordsPerMinute: 190,
    }));
    expect(changed.settingsRevision).toBe(5);
    expect(await service.patchSetting(projectId, editor, voice)).toEqual({ ...first, duplicateDelivery: true });
    expect(await service.patchSetting(projectId, owner, { ...pace, value: {
      manualWordsPerMinute: 175, source: "manual",
    } })).toEqual({ ...second, duplicateDelivery: true });
    await expect(service.patchSetting(projectId, owner, { ...pace, value: null }))
      .rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(service.patchSetting(projectId, owner, patch(6, "hideEncodedBars", true)))
      .rejects.toMatchObject({ status: 400 });
    const rows = await db.query<{ expected_revision: number }>(
      "SELECT expected_revision FROM stt_settings_revisions WHERE project_id=$1 ORDER BY settings_revision", [projectId]);
    expect(rows.rows.map(row => Number(row.expected_revision))).toEqual([0, 0, 2, 0, 4]);
    await auth.changeMembership(projectId, owner, editor.principalId, "editor");
    await expect(service.patchSetting(projectId, editor, voice)).rejects.toMatchObject({ status: 403 });
  });

  it("treats appearance as one revisioned value, preserving unrelated settings and immutable legacy bytes", async () => {
    const { service, db, auth, projectId, owner, editor } = await setup();
    const raw = settingsFor(projectId);
    const legacy = await service.putSettings(projectId, owner, {
      expectedSettingsRevision: 0, clientMutationId: randomUUID(), settings: raw,
    });
    const initial = await service.getSettings(projectId, owner);
    expect(initial.settingsRevision).toBe(1);
    expect(initial.effective.highlightAppearance).toEqual({ dimPercent: 55, featherPageUnits: 5 });
    initial.effective.highlightAppearance.dimPercent = 1;
    expect((await service.getSettings(projectId, owner)).effective.highlightAppearance)
      .toEqual({ dimPercent: 55, featherPageUnits: 5 });
    await auth.changeMembership(projectId, owner, editor.principalId, "producer");
    const custom = { dimPercent: 70, featherPageUnits: 9 };
    await service.patchSetting(projectId, editor, patch(1, "highlightAppearance", custom));
    await service.patchSetting(projectId, owner, patch(1, "hideEncodedBars", true));
    const before = await service.getSettings(projectId, owner);
    expect(before.settingsRevision).toBe(3);
    expect(before.settings).toMatchObject({ highlightAppearance: custom, hideEncodedBars: true });
    await expect(service.patchSetting(projectId, owner, patch(1, "highlightAppearance", null)))
      .rejects.toMatchObject({ code: "setting_conflict", status: 409, metadata: {
        setting: "highlightAppearance", currentValue: custom, currentSettingsRevision: 3,
      } });
    expect(await service.getSettings(projectId, owner)).toEqual(before);
    await service.patchSetting(projectId, editor, patch(3, "highlightAppearance", null));
    await expect(service.patchSetting(projectId, owner, patch(3, "highlightAppearance", { dimPercent: 70, featherPageUnits: 20 })))
      .rejects.toMatchObject({ code: "setting_conflict", status: 409, metadata: {
        setting: "highlightAppearance", currentValue: null, currentSettingsRevision: 4,
      } });
    const reset = await service.getSettings(projectId, owner);
    expect(reset.settingsRevision).toBe(4);
    expect(reset.settings).not.toHaveProperty("highlightAppearance");
    expect(reset.settings?.hideEncodedBars).toBe(true);
    expect(reset.effective.highlightAppearance).toEqual({ dimPercent: 55, featherPageUnits: 5 });
    const rows = await db.query<{ settings_json: string; content_digest: string }>(
      "SELECT settings_json,content_digest FROM stt_settings_revisions WHERE project_id=$1 ORDER BY settings_revision", [projectId]);
    expect(rows.rows).toHaveLength(4);
    expect(rows.rows[0]).toEqual({ settings_json: JSON.stringify(raw), content_digest: legacy.digest });
  });

  it("retains raw v1 bytes, caller version and hash; PUT keeps global CAS and v2 create works", async () => {
    const { service, db, projectId, owner } = await setup();
    const raw = { ...settingsFor(projectId), version: 7, hideEncodedBars: false };
    const legacy = await service.putSettings(projectId, owner, {
      expectedSettingsRevision: 0, clientMutationId: randomUUID(), settings: raw,
    });
    const view = await service.getSettings(projectId, owner);
    expect(view).toMatchObject({ settings: { ...raw, schemaVersion: "authoring-project-settings/v2" },
      digest: legacy.digest, settingsRevision: 1, effective: effectiveSettings(raw) });
    expect(view.effective.highlightAppearance).toEqual({ dimPercent: 55, featherPageUnits: 5 });
    expect(view.settings).not.toHaveProperty("highlightAppearance");
    await service.patchSetting(projectId, owner, patch(1, "imageBackground", { mode: "blurred_copy" }));
    await expect(service.putSettings(projectId, owner, {
      expectedSettingsRevision: 1, clientMutationId: randomUUID(), settings: raw,
    })).rejects.toMatchObject({ code: "version_conflict" });
    const current = (await service.getSettings(projectId, owner)).settings!;
    await service.putSettings(projectId, owner, { expectedSettingsRevision: 2, clientMutationId: randomUUID(),
      settings: { ...current, hideEncodedBars: true } });
    await service.patchSetting(projectId, owner, patch(2, "narrationPace", PROJECT_SETTINGS_DEFAULTS.narrationPace));
    expect((await service.getSettings(projectId, owner)).settings).toMatchObject({ hideEncodedBars: true,
      imageBackground: { mode: "blurred_copy" } });
    const history = await db.query<{ settings_json: string; content_digest: string }>(
      "SELECT settings_json,content_digest FROM stt_settings_revisions WHERE project_id=$1 AND settings_revision=1", [projectId]);
    expect(history.rows[0]).toEqual({ settings_json: JSON.stringify(raw), content_digest: legacy.digest });
    const other = initialProject();
    const settings = { ...settingsFor(other.projectId), schemaVersion: "authoring-project-settings/v2" as const,
      imageBackground: { mode: "black" as const } };
    await service.createProject(owner, { ...other, settings });
    expect((await service.getSettings(other.projectId, owner)).settings).toEqual(settings);
  });

  it("denies non-producers and malformed values without changing storage, and clears crops on replacement", async () => {
    const { service, auth, projectId, owner, editor, viewer } = await setup();
    await auth.changeMembership(projectId, owner, editor.principalId, "editor");
    await auth.changeMembership(projectId, owner, viewer.principalId, "viewer");
    for (const actor of [editor, viewer]) {
      await expect(service.patchSetting(projectId, actor, patch(0, "hideEncodedBars", false)))
        .rejects.toMatchObject({ status: 403 });
      await expect(service.patchSetting(projectId, actor, patch(0, "highlightAppearance", { dimPercent: 70, featherPageUnits: 9 })))
        .rejects.toMatchObject({ status: 403 });
      await expect(service.patchSetting(projectId, actor, patch(0, "allowJumpCuts", true)))
        .rejects.toMatchObject({ status: 403 });
      const seen = await service.getSettings(projectId, actor);
      expect(seen.settingsRevision).toBe(0);
      expect(seen.effective.allowJumpCuts).toBe(false);
    }
    const presenterStill = still();
    const framingProfile = { ...PROJECT_SETTINGS_DEFAULTS.framingProfile, stillContentHash: presenterStill.contentHash };
    const invalid: Array<[ProjectSettingKey, unknown]> = [
      ["narrationPace", { source: "manual", manualWordsPerMinute: 59 }],
      ["narrationPace", { source: "manual", manualWordsPerMinute: 261 }],
      ["narrationPace", { source: "measured", manualWordsPerMinute: 150,
        measured: { sampleMediaReferenceId: randomUUID(), spokenWords: 90, durationMs: 30000, wordsPerMinute: 181 } }],
      ["narratorVoice", { profileId: "unknown" }],
      ["videoFormat", { ...PROJECT_SETTINGS_DEFAULTS.videoFormat, frameRate: "25" }],
      ["imageBackground", { mode: "solid", color: "#XYZXYZ" }],
      ["presenterImage", { framingProfile }],
      ["presenterImage", { presenterStill, framingProfile: { ...framingProfile, stillContentHash: "sha256:" + "d".repeat(64) } }],
      ["presenterImage", { presenterStill, framingProfile: { ...framingProfile, wide: { ...framingProfile.wide, zoomPercent: 301 } } }],
      ["hideEncodedBars", undefined],
      ["allowJumpCuts", "yes"],
      ["rowAudioLowAttenuationDb", -60.1], ["rowAudioLowAttenuationDb", 0.1], ["rowAudioLowAttenuationDb", "-15"],
      ["highlightAppearance", { dimPercent: 101, featherPageUnits: 5 }],
      ["highlightAppearance", { dimPercent: 55, featherPageUnits: 41 }],
      ["highlightAppearance", { dimPercent: 55 }],
      ["highlightAppearance", { dimPercent: 55, featherPageUnits: 5, extra: true }],
      ["highlightAppearance", { dimPercent: NaN, featherPageUnits: 5 }],
    ];
    for (const [key, value] of invalid) {
      await expect(service.patchSetting(projectId, owner, patch(0, key, value))).rejects.toMatchObject({ status: 400 });
    }
    expect((await service.getSettings(projectId, owner)).settingsRevision).toBe(0);
    await service.patchSetting(projectId, owner, patch(0, "presenterImage", { presenterStill, framingProfile }));
    const replacement = { ...still(), contentHash: "sha256:" + "d".repeat(64) };
    await service.patchSetting(projectId, owner, patch(1, "presenterImage", { presenterStill: replacement }));
    const view = await service.getSettings(projectId, owner);
    expect(view.settings).not.toHaveProperty("framingProfile");
    expect(view.effective.framingProfile.stillContentHash).toBe(replacement.contentHash);
  });

  it("refuses unqualified video format patches without appending settings revisions", async () => {
    const { service, db, projectId, owner } = await setup();
    await service.patchSetting(projectId, owner, patch(0, "videoFormat", PROJECT_SETTINGS_DEFAULTS.videoFormat));
    const before = await service.getSettings(projectId, owner);
    for (const format of [
      { frameRate: "25", resolution: "1920x1080", audioSampleRateHz: 48000 },
      { frameRate: "23.976", resolution: "3840x2160", audioSampleRateHz: 48000 },
      { frameRate: "29.97", resolution: "1920x1080", audioSampleRateHz: 48000 },
      { frameRate: "30", resolution: "1920x1080", audioSampleRateHz: 48000 },
      { frameRate: "25", resolution: "3840x2160", audioSampleRateHz: 48000 },
      { frameRate: "29.97", resolution: "3840x2160", audioSampleRateHz: 48000 },
      { frameRate: "30", resolution: "3840x2160", audioSampleRateHz: 48000 },
    ]) {
      await expect(service.patchSetting(projectId, owner, patch(1, "videoFormat", format)))
        .rejects.toMatchObject({ code: "invalid_request", status: 400 });
      expect(await service.getSettings(projectId, owner)).toEqual(before);
    }
    const history = await db.query<{ settings_revision: string }>(
      "SELECT settings_revision::text FROM stt_settings_revisions WHERE project_id=$1", [projectId]);
    expect(history.rows).toEqual([{ settings_revision: "1" }]);
  });

  it("fails closed on damaged head or missing positive history", async () => {
    const { service, db, projectId, owner } = await setup();
    await service.patchSetting(projectId, owner, patch(0, "hideEncodedBars", false));
    await service.patchSetting(projectId, owner, patch(1, "hideEncodedBars", true));
    // Synthetic missing history via a read fault, not a weakened immutable trigger.
    const pool: SqlPool = { connect: (): Promise<SqlClient> => Promise.resolve({
      query: async <R>(sql: string, params?: readonly unknown[]) =>
        sql.includes("FROM stt_settings_revisions WHERE project_id=$1 AND settings_revision=$2")
          ? { rows: [] as R[] } : db.query<R>(sql, params ? [...params] : []),
    }) };
    const damaged = new ProjectDocumentService(pool, new ProjectAuthorizationService(pool));
    await expect(damaged.patchSetting(projectId, owner, patch(1, "imageBackground", null)))
      .rejects.toMatchObject({ status: 503 });
    await db.query("UPDATE stt_project_settings SET settings_json='{}' WHERE project_id=$1", [projectId]);
    await expect(service.getSettings(projectId, owner)).rejects.toMatchObject({ status: 503 });
    await expect(service.patchSetting(projectId, owner, patch(2, "imageBackground", null)))
      .rejects.toMatchObject({ status: 503 });
  });

  it("retries only the first head PK collision in a fresh authorized transaction", async () => {
    const { service, db, projectId, owner } = await setup();
    const winner = patch(0, "hideEncodedBars", false);
    let constraint = "stt_project_settings_pkey";
    let injections = 0;
    let locks = 0;
    let rollbacks = 0;
    const pool: SqlPool = { connect: (): Promise<SqlClient> => Promise.resolve({
      query: async <R>(sql: string, params?: readonly unknown[]) => {
        if (sql.includes("FROM stt_project_settings WHERE project_id=$1 FOR UPDATE")) locks++;
        if (sql.startsWith("INSERT INTO stt_project_settings(") && injections++ === 0) {
          throw Object.assign(new Error("synthetic collision"), { code: "23505", constraint });
        }
        const result = await db.query<R>(sql, params ? [...params] : []);
        if (sql === "ROLLBACK") {
          rollbacks++;
          if (constraint === "stt_project_settings_pkey") await service.patchSetting(projectId, owner, winner);
        }
        return result;
      },
    }) };
    const racing = new ProjectDocumentService(pool, new ProjectAuthorizationService(pool));
    expect((await racing.patchSetting(projectId, owner, patch(0, "imageBackground", { mode: "black" })))
      .settingsRevision).toBe(2);
    expect(locks).toBe(2);
    expect(rollbacks).toBe(1);
    expect((await service.getSettings(projectId, owner)).settings).toMatchObject({ hideEncodedBars: false,
      imageBackground: { mode: "black" } });
    const other = initialProject();
    await service.createProject(owner, other);
    constraint = "stt_project_settings_settings_id_key";
    injections = 0;
    locks = 0;
    await expect(racing.patchSetting(other.projectId, owner, patch(0, "hideEncodedBars", false)))
      .rejects.toMatchObject({ code: "already_exists" });
    expect(locks).toBe(1);
    expect((await service.getSettings(other.projectId, owner)).settingsRevision).toBe(0);
  });
});

describe("durable countdown reference boundary", () => {
  it("checks create, PUT and PATCH; retains old revisions, handles replacement and authorized replay", async () => {
    const { db, pool, auth, owner, editor, projectId } = await setup();
    const descriptor = {
      assetId: randomUUID(), folderName: "countdown", contentHash: "sha256:" + "c".repeat(64),
      projectRelativeLocator: "countdowns/" + randomUUID(), frameCount: 3, width: 16, height: 9,
    };
    const replacement = { ...descriptor, assetId: randomUUID(), contentHash: "sha256:" + "d".repeat(64) };
    const verify = vi.fn((id: string, actor: string | undefined, value: typeof descriptor) => {
      const asset = { ...value } as typeof descriptor & { thumbnailFrame?: number };
      delete asset.thumbnailFrame;
      return id === projectId && (actor === undefined || actor === owner.principalId) &&
        [descriptor, replacement].some(candidate => fingerprint(candidate) === fingerprint(asset));
    });
    const service = new ProjectDocumentService(pool, auth, undefined, { verify });
    const withoutStore = new ProjectDocumentService(pool, auth);
    await expect(withoutStore.patchSetting(projectId, owner, patch(0, "wallOfTextCountdown", descriptor)))
      .rejects.toMatchObject({ status: 400 });
    const other = initialProject();
    const createSettings = { ...settingsFor(other.projectId), schemaVersion: "authoring-project-settings/v2" as const,
      wallOfTextCountdown: descriptor };
    await expect(service.createProject(owner, { ...other, settings: createSettings })).rejects.toMatchObject({ status: 400 });
    const forged = { ...descriptor, frameCount: 4 };
    const settings = { ...settingsFor(projectId), schemaVersion: "authoring-project-settings/v2" as const,
      wallOfTextCountdown: forged };
    await expect(service.putSettings(projectId, owner, { expectedSettingsRevision: 0, clientMutationId: randomUUID(), settings }))
      .rejects.toMatchObject({ status: 400 });
    await expect(service.patchSetting(projectId, owner, patch(0, "wallOfTextCountdown", forged)))
      .rejects.toMatchObject({ status: 400 });
    await auth.changeMembership(projectId, owner, editor.principalId, "producer");
    await expect(service.patchSetting(projectId, editor, patch(0, "wallOfTextCountdown", descriptor)))
      .rejects.toMatchObject({ status: 400 });
    const select = patch(0, "wallOfTextCountdown", descriptor);
    const receipt = await service.patchSetting(projectId, owner, select);
    expect(receipt.value).toEqual(descriptor);
    expect((await service.getSettings(projectId, owner)).effective.wallOfTextCountdown).toEqual(descriptor);
    verify.mockClear();
    await withoutStore.patchSetting(projectId, owner, patch(0, "hideEncodedBars", true));
    expect(verify).not.toHaveBeenCalled();
    const thumbnail = { ...descriptor, thumbnailFrame: 2 };
    await service.patchSetting(projectId, editor, patch(2, "wallOfTextCountdown", thumbnail));
    expect(verify).toHaveBeenLastCalledWith(projectId, undefined, thumbnail);
    await expect(service.patchSetting(projectId, owner, patch(1, "wallOfTextCountdown", replacement)))
      .rejects.toMatchObject({ code: "setting_conflict" });
    const current = (await service.getSettings(projectId, owner)).settings!;
    await service.putSettings(projectId, owner, { expectedSettingsRevision: 3, clientMutationId: randomUUID(),
      settings: { ...current, wallOfTextCountdown: replacement } });
    expect((await service.getSettings(projectId, owner)).effective.wallOfTextCountdown).toEqual(replacement);
    expect(await service.patchSetting(projectId, owner, select)).toEqual({ ...receipt, duplicateDelivery: true });
    await auth.changeMembership(projectId, owner, editor.principalId, "viewer");
    await expect(service.patchSetting(projectId, editor, patch(4, "wallOfTextCountdown", null)))
      .rejects.toMatchObject({ status: 403 });
    await service.patchSetting(projectId, owner, patch(4, "wallOfTextCountdown", null));
    expect((await service.getSettings(projectId, owner)).effective.wallOfTextCountdown).toBeNull();
    const history = await db.query<{ settings_json: string }>(
      "SELECT settings_json FROM stt_settings_revisions WHERE project_id=$1 AND settings_revision=1", [projectId]);
    expect(JSON.parse(history.rows[0]!.settings_json)).toMatchObject({ wallOfTextCountdown: descriptor });
  });
});
