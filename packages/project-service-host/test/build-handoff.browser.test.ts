import { randomUUID } from "node:crypto";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type BuildRequestEmail, AGENT_PROTOCOL_VERSION, ProjectAgentAuthenticationService, ProjectAgentPairingService, ProjectBuildStatusService,
} from "@vera/project-builds";
import { EV24_TABLE_SETTING_HASH } from "@vera/contracts/ev24-table";
import type { OverlayEventV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import { sha256 } from "@vera/project-documents";
import type { Locator, Page } from "playwright";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { CountdownStore } from "../src/countdown-store.js";
import { accountFixture } from "./account-fixture.js";
import { wordAnchor } from "../../contracts/test/support/generate-v2.js";
import { caret, narration, opened, savedTexts, studio, type Fixture } from "./next-live-studio.js";

const note = "Please check the ending.";
const videoUrl = "https://example.invalid/synthetic-video";
const accounts = { owner: "account-415@example.invalid", editor: "account-237@example.invalid" };
const unread = "/authoring/account?build-requests=unread";
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const dialog = (page: Page) => page.getByRole("dialog");
const lock = (page: Page) => page.getByRole("checkbox", { name: "Lock script for Editors", exact: true });
const phase = (page: Page) => dialog(page).locator('[aria-current="step"]');
const message = (page: Page) => page.locator(".handoff-banner:visible");
// Build status on the other browser arrives through the 2.5-second comments refresh.
const says = (locator: Locator, text: string) => expect.poll(() => locator.innerText(), { timeout: 5_000 }).toContain(text);
const at1024 = (page: Page) => page.setViewportSize({ width: 1024, height: 800 });
const noOverflow = async (page: Page) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024);
  const box = await dialog(page).boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(1024);
};

async function press(control: Locator, key = "Enter") {
  await expect.poll(() => control.isEnabled()).toBe(true);
  await control.focus();
  await control.press(key);
}

function buildFixture(infrastructure?: Parameters<typeof accountFixture>[11], countdownRoot?: string) {
  return accountFixture(false, undefined, undefined, undefined, undefined, undefined, countdownRoot,
    { owner: "Dana", editor: "Alex" }, false, undefined, undefined, infrastructure);
}

async function settings(h: Fixture) {
  await h.documents.putSettings(h.projectId, h.actors.owner!, { expectedSettingsRevision: 0, clientMutationId: randomUUID(),
    settings: { schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId: h.projectId, version: 1,
      settingsHash: sha256("handoff settings") } });
}

async function seedCountdown(h: Fixture, root: string) {
  const store = new CountdownStore(root), actor = h.actors.owner!;
  const frameBytes = PNG.sync.write(new PNG({ width: 16, height: 9 }));
  const { assetId } = store.begin(h.projectId, actor.principalId, "countdown", 1);
  store.append(h.projectId, actor.principalId, assetId, 1, "frame1.png", frameBytes.length, 0, frameBytes);
  const descriptor = store.finish(h.projectId, actor.principalId, assetId, { width: 16, height: 9 });
  const wall: VisualOnlyBlockV2 = { type: "visual_only", id: randomUUID(), orderKey: "wall", version: 1,
    payload: { kind: "visual", payloadId: randomUUID(), pictureKind: "wall_of_text",
      source: { kind: "wall_of_text", text: "Read this." }, audioPolicy: "mute" },
    visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 2000 } };
  const saved = await h.documents.getDocument(h.projectId, actor);
  const document = { ...saved.document, activeDraft: { ...saved.document.activeDraft, blocks: [narration("First line."), wall] } };
  await h.documents.putDocument(h.projectId, actor, { expectedRevision: saved.revision, clientMutationId: randomUUID(), document });
  const savedSetting = await h.request(`/authoring/projects/${h.projectId}/settings`, "owner", {
    method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseSettingsRevision: 0, setting: "wallOfTextCountdown", value: descriptor, clientMutationId: randomUUID() }),
  });
  expect(savedSetting.status).toBe(200);
  return { frameBytes, frame: join(root, h.projectId, descriptor.projectRelativeLocator, "0000000000000001.png") };
}

async function readRequest(h: Fixture) {
  const response = await h.request("/authoring/projects/" + h.projectId + "/build-requests");
  expect(response.status).toBe(200);
  return (await response.json() as { request: { id: string; jobId: string | null; sourceRevision: number; sourceDigest: string;
    status: string; jobStatus: string | null; reasonCode: string | null; reusesTimeline: boolean } | null }).request;
}

async function unreadRequests(h: Fixture, actor: string) {
  const response = await h.request(unread, actor);
  expect(response.status).toBe(200);
  return (await response.json() as { requests: unknown[] }).requests;
}

/** The host's fake evidence port exercises the real agent lease and verification gates. */
async function fakeAgent(h: Fixture, jobId: string) {
  const pairing = new ProjectAgentPairingService(h.pool, h.auth);
  const offer = await pairing.createOffer(h.projectId, h.actors.owner!,
    { agentLabel: "Fake local agent", protocolVersion: AGENT_PROTOCOL_VERSION });
  const agent = await pairing.consumeOffer({ projectId: h.projectId, offerToken: offer.offerToken,
    protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["studio_readback_v1"] });
  const status = new ProjectBuildStatusService(h.pool, h.auth, new ProjectAgentAuthenticationService(h.pool, h.auth),
    undefined, undefined, { inspect: (_db, _project, _job, stageKey, receiptDigest) => Promise.resolve({
      kind: "native_readback", stageKey, receiptDigest,
      outputDigest: sha256("synthetic output"), verificationDigest: sha256("synthetic inspector"),
    }) });
  return async () => {
    const { leaseEpoch } = await status.claim(agent, jobId);
    const lease = `${h.origin}/v1/agent/projects/${h.projectId}/jobs/${jobId}/leases/${leaseEpoch}`;
    const headers = { authorization: `Bearer ${agent.agentToken}`, "x-agent-credential-version": String(agent.credentialVersion) };
    return {
      frozen: () => status.frozenForAgent(agent, jobId, leaseEpoch),
      frame: async () => {
        const response = await fetch(lease + "/countdown/1", { headers });
        if (response.ok) return Buffer.from(await response.arrayBuffer());
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: "countdown_unavailable" });
        const reported = await fetch(lease + "/progress", { method: "POST", headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ status: "needs_action", stageKey: "transport", receiptDigest: null, reasonCode: "countdown_unavailable" }) });
        expect(reported.status).toBe(202);
        return null;
      },
      start: () => status.appendProgress(agent, jobId, { leaseEpoch, status: "running",
        stageKey: "compiling", receiptDigest: null, reasonCode: null }),
      verify: async () => {
        const stageKey = "verifying_timeline", receiptDigest = sha256("synthetic timeline readback");
        await status.appendProgress(agent, jobId, { leaseEpoch, status: "running",
          stageKey, receiptDigest, reasonCode: null });
        await status.inspectEvidence(agent, jobId, leaseEpoch, stageKey, receiptDigest);
      },
    };
  };
}

async function send(dana: Page, kind: "Rough cut" | "Finished video", locked: boolean, message = note) {
  const choice = dana.getByRole("radio", { name: kind });
  await press(choice, "Space");
  await expect.poll(() => dialog(dana).getByRole("checkbox").isChecked()).toBe(locked);
  const who = dana.getByLabel("Who", { exact: true });
  await expect.poll(() => who.locator("option").count()).toBe(1);
  // The request form follows the radio group with the Editor, note and lock.
  await dana.keyboard.press("Tab");
  expect(await who.evaluate(element => element === document.activeElement)).toBe(true);
  await dana.keyboard.press("Tab");
  await dana.keyboard.insertText(message);
  expect(await dana.getByLabel("Note", { exact: true }).inputValue()).toBe(message);
  await press(button(dana, "Send request"));
  await says(phase(dana), "Sent");
}

async function deliver(alex: Page) {
  await alex.getByLabel("Video link").focus();
  await alex.keyboard.insertText(videoUrl);
  await press(button(alex, "Send to Dana"));
  await says(dialog(alex), "Sent to Dana");
}

it("hands off a rough cut by keyboard at 1024 and reuses the timeline for note-only changes", async () => {
  const emails: BuildRequestEmail[] = [];
  let failVideoEmail = false;
  let failedVideoEmail: BuildRequestEmail | undefined;
  const h: Fixture = await buildFixture({ buildRequestEmail: {
    accounts,
    sender: { async send(message) {
      await Promise.resolve();
      if (failVideoEmail && message.eventId.endsWith("/video_ready")) {
        failedVideoEmail = message;
        throw new Error("Synthetic email failure");
      }
      emails.push(message);
    } },
  } });
  await studio(["First line."], async ({ open }) => {
    await settings(h);
    const dana = await open("owner", "", at1024), alex = await open("editor", "", at1024);
    await press(button(alex, "Build"));
    await says(dialog(alex), "A Producer needs to ask for a build first.");
    expect(await button(alex, "Build in Resolve").isDisabled()).toBe(true);

    await press(button(dana, "Build"));
    await press(button(dana, "Ask someone to build"));
    await noOverflow(dana);
    await send(dana, "Rough cut", false);
    expect(await lock(dana).isChecked()).toBe(false);
    await alex.keyboard.press("Escape");
    await says(message(alex), "Dana asked you for a rough cut");
    await press(button(alex, "Open request"));
    await noOverflow(alex);
    await says(dialog(alex), note);
    await expect.poll(() => emails).toMatchObject([{ to: accounts.editor, subject: "Dana asked you for a rough cut" }]);
    const scriptLink = emails[0]!.text.split("Open script: ")[1]!;
    await alex.goto(scriptLink);
    await says(dialog(alex), note);
    await press(button(alex, "Build in Resolve"));
    await says(phase(dana), "Building");
    const first = (await readRequest(h))!;
    const claim = await fakeAgent(h, first.jobId!);
    const build = await claim();
    await build.start();
    await build.verify();
    await says(phase(dana), "Exporting");
    await says(dialog(alex), "Export the rough cut.");
    await says(dialog(alex), note);
    await deliver(alex);
    expect(await button(alex, "Copy message").isVisible()).toBe(true);
    expect(await dialog(alex).innerText()).not.toContain("Use Copy message");
    await says(phase(dana), "Ready to watch");
    const ready = { eventId: `${h.projectId}/${first.id}/video_ready`, to: accounts.owner,
      subject: "Your video is ready to watch",
      text: "Your video is ready to watch\n\nWatch in VERA: " + scriptLink };
    await expect.poll(() => emails[1]).toEqual(ready);
    const replayVideo = () => h.request(`/authoring/projects/${h.projectId}/build-requests/${first.id}/deliver`, "editor",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ videoUrl }) });
    expect((await replayVideo()).status).toBe(200);
    expect(emails).toHaveLength(2);
    await expect.poll(async () => {
      const db = await h.pool.connect();
      try { return (await db.query<{ video_email: string }>("SELECT video_email FROM stt_build_requests WHERE id=$1",
        [first.id])).rows[0]?.video_email; } finally { db.release?.(); }
    }).toBe("sent");
    await h.restart();
    expect(await readRequest(h)).toMatchObject({ id: first.id, status: "ready_to_watch" });
    expect((await replayVideo()).status).toBe(200);
    expect(emails.filter(email => email.eventId === ready.eventId)).toEqual([ready]);

    const signedOut = await dana.context().browser()!.newPage();
    try {
      await signedOut.goto(scriptLink);
      await says(signedOut.locator("#next-status"), "You’re signed out");
      expect(await signedOut.locator("a[href='" + videoUrl + "']").count()).toBe(0);
    } finally { await signedOut.close(); }

    await dana.keyboard.press("Escape");
    await says(message(dana), "Your rough cut is ready to watch");
    const otherProject = randomUUID();
    const document = { ...h.document, id: randomUUID(), projectId: otherProject, title: "A different project" };
    await h.documents.createProject(h.actors.owner!, { projectId: otherProject, title: document.title,
      clientRequestId: randomUUID(), document });
    await dana.goto(h.origin + "/?project=" + otherProject);
    await dana.locator('#next-frame[data-state="ready"]').waitFor();
    await says(message(dana), "Your rough cut is ready to watch");
    expect(await message(dana).getAttribute("data-tone")).toBe("ready");
    await press(message(dana).getByRole("button", { name: "Watch video" }));
    await expect.poll(() => new URL(dana.url()).searchParams.get("project")).toBe(h.projectId);
    expect(await dana.getByRole("link", { name: "Watch video" }).getAttribute("href")).toBe(videoUrl);
    await expect.poll(() => unreadRequests(h, "owner")).toEqual([]);
    await dana.goto(ready.text.split("Watch in VERA: ")[1]!);
    await expect.poll(() => dana.getByRole("link", { name: "Watch video" }).getAttribute("href")).toBe(videoUrl);
    await press(button(dana, "Needs changes"));
    await says(dialog(dana), "What should change?");
    await send(dana, "Rough cut", false, "Keep the cut. Turn the music down.");
    expect(await readRequest(h)).toMatchObject({ reusesTimeline: true, jobId: first.jobId, sourceRevision: first.sourceRevision });

    await alex.goto(h.origin + "/?project=" + h.projectId);
    await press(button(alex, "Open request"));
    await says(dialog(alex), "Keep the cut. Turn the music down.");
    await press(button(alex, "Continue in Resolve"));
    failVideoEmail = true;
    await deliver(alex);
    await says(dialog(alex), "Use Copy message");
    await alex.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await press(button(alex, "Copy message"));
    await says(button(alex, "Copied"), "Copied");
    const copy = await alex.evaluate(() => navigator.clipboard.readText());
    expect(copy).toContain("Your video is ready to watch in VERA.");
    expect(copy).not.toContain(videoUrl);
    await says(phase(dana), "Ready to watch");
    await press(button(dana, "Looks good"));
    await says(dialog(dana), "The request is closed and the script is unlocked.");
    expect(await readRequest(h)).toBeNull();
    const approvedLink = failedVideoEmail!.text.split("Watch in VERA: ")[1]!;
    expect(copy).toContain(approvedLink);
    await dana.goto(approvedLink);
    await says(dialog(dana), "This request is closed.");
    expect(await dana.getByRole("link", { name: "Watch video" }).getAttribute("href")).toBe(videoUrl);
    expect(await button(dana, "Looks good").count()).toBe(0);
    expect(await button(dana, "Needs changes").count()).toBe(0);
    await dana.goto(ready.text.split("Watch in VERA: ")[1]!);
    await says(dialog(dana), "This request is closed.");
    expect(await dana.getByRole("link", { name: "Watch video" }).getAttribute("href")).toBe(videoUrl);
    expect(emails.filter(email => email.eventId === ready.eventId)).toEqual([ready]);
  }, h);
}, 120_000);

it("opens an unread request from the same project after collaboration reconnects", async () => {
  const h = await buildFixture();
  await studio(["First line."], async ({ open }) => {
    await settings(h);
    const dana = await open("owner");
    await press(button(dana, "Build"));
    await press(button(dana, "Ask someone to build"));
    await send(dana, "Finished video", true);

    const client = "**/collaboration-client.js";
    const alex = await open("editor");
    await alex.route(client, route => route.abort());
    await alex.goto(h.origin + "/?project=" + h.projectId);
    await alex.locator('#next-frame[data-state="ready"]').waitFor();
    expect(await alex.locator("#r32-build").count()).toBe(0);
    await says(message(alex), "Dana asked you for a finished video");
    expect(await unreadRequests(h, "editor")).toHaveLength(1);
    await alex.unroute(client);
    await press(button(alex, "Open request"));
    await dialog(alex).waitFor();
    await says(dialog(alex), note);
    await expect.poll(() => unreadRequests(h, "editor")).toEqual([]);
  }, h);
}, 60_000);

it.each(["quote", "table", "table with the effect off"] as const)("shows the unavailable background message for Tables only (%s)", async kind => {
  const h = await buildFixture();
  await studio(["The harbor bell rings twice at noon."], async ({ open }) => {
    await settings(h);
    const saved = await h.documents.getDocument(h.projectId, h.actors.owner!), document = structuredClone(saved.document);
    const row = document.activeDraft.blocks[0]!;
    if (row.type !== "narration") throw new Error("Expected narration");
    row.overlayEvents.push({ id: randomUUID(), version: 1,
      payload: { kind: "visual", payloadId: randomUUID(), pictureKind: "graphic", source: { kind: "graphic_revision", graphicId: randomUUID(), revisionId: randomUUID() },
        sourceUsage: null, framingPolicy: "native", audioPolicy: "mute" },
      timing: { kind: "timed", start: { kind: "word", anchor: wordAnchor(row, 1) }, end: { kind: "audible_word_end", anchor: { ...wordAnchor(row, 4), affinity: "after" } } },
      ...(kind === "quote" ? { quoteBox: { researchQuoteId: randomUUID(), displayText: "It rang twice.", speakerName: "Ada", speakerTitle: "Keeper", citationText: "Log, p. 4",
        italicSpan: null, templateRevision: sha256("quote"), backgroundPayloadId: randomUUID() } } : {
        table: { templateRevision: EV24_TABLE_SETTING_HASH, values: { title: "Harbor schedule", tableData: [["Time"], ["Noon"]],
          layout: "auto", highlightRows: [], tableTextSize: 60, shrinkToFit: false } } satisfies NonNullable<OverlayEventV2["table"]>,
      }),
      backgroundEffect: { enabled: kind !== "table with the effect off", blur: .015, darken: .4 } });
    await h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: saved.revision, clientMutationId: randomUUID(), document });
    const words = "The blurred and darkened background behind 1 graphic isn’t available in Resolve yet. The build leaves the background as it is.";
    const shown = async (page: Page) => {
      await expect.poll(() => button(page, "Build in Resolve").isEnabled()).toBe(true);
      expect((await dialog(page).innerText()).includes(words)).toBe(kind === "table");
    };
    const dana = await open("owner"), alex = await open("editor");
    await press(button(dana, "Build"));
    await shown(dana);
    await press(button(dana, "Ask someone to build"));
    await send(dana, "Rough cut", false);
    await press(button(alex, "Open request"));
    await shown(alex);
  }, h);
}, 45_000);

it("enables the first keyboard Build after the notice acknowledgement settles", async () => {
  const h = await buildFixture();
  await studio(["First line."], async ({ open }) => {
    await settings(h);
    const dana = await open("owner");
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    const alex = await open("editor", "", async page => {
      await page.route("**/build-requests/*/seen", async route => {
        await held;
        await route.continue();
      });
    });
    try {
      await press(button(dana, "Build"));
      await press(button(dana, "Ask someone to build"));
      await send(dana, "Finished video", true);

      const acknowledging = alex.waitForRequest("**/build-requests/*/seen");
      await press(button(alex, "Open request"));
      await acknowledging;
      await says(dialog(alex), note);
      const build = button(alex, "Build in Resolve");
      expect(await build.isDisabled()).toBe(true);
      expect(await button(alex, "Close").isEnabled()).toBe(true);
      expect(await readRequest(h)).toMatchObject({ status: "sent", jobId: null });
      release();

      await expect.poll(() => build.isEnabled()).toBe(true);
      const started = alex.waitForResponse("**/build-requests/*/start");
      await press(build);
      expect((await started).status()).toBe(202);
      await expect.poll(() => readRequest(h)).toMatchObject({ status: "building", jobStatus: "queued" });
    } finally {
      release();
    }
  }, h);
}, 45_000);

it("takes back a finished video, reports a source block, and lets Dana edit after Alex starts", async () => {
  const root = await mkdtemp(join(tmpdir(), "vera-handoff-countdown-"));
  try {
    const h = await buildFixture({ buildRequestEmail: {
      accounts,
      sender: { send: () => Promise.reject(new Error("Synthetic email failure")) },
    } }, root);
    const { frameBytes, frame } = await seedCountdown(h, root).catch(async (error: unknown) => {
      await h.stop();
      throw error;
    });
    await finishedVideo(h, frameBytes, frame);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);

async function finishedVideo(h: Fixture, frameBytes: Buffer, frame: string) {
  await opened(h, async ({ open, rows }) => {
    const dana = await open("owner", "", at1024), alex = await open("editor", "", at1024);
    await press(button(dana, "Build"));
    await press(button(dana, "Ask someone to build"));
    await send(dana, "Finished video", true);
    await says(dialog(dana), "Use Copy message");
    expect(await button(dana, "Copy message").isVisible()).toBe(true);
    await says(alex.locator("#next-script-lock"), "Locked by Dana");
    await press(button(dana, "Take back the request"));
    await press(dialog(dana).getByRole("button", { name: "Take back the request" }));
    await expect.poll(() => alex.locator("#next-script-lock").count()).toBe(0);
    expect(await readRequest(h)).toBeNull();

    await press(button(dana, "Ask someone to build"));
    await send(dana, "Finished video", true);
    await dana.keyboard.press("Escape");
    await press(button(dana, "Edit script"));
    await says(dialog(dana), "Editing takes back your request and unlocks the script.");
    await press(button(dana, "Take it back and edit"));
    await expect.poll(() => alex.locator("#next-script-lock").count()).toBe(0);
    expect(await readRequest(h)).toBeNull();

    await alex.goto(h.origin);
    await press(button(dana, "Build"));
    await press(button(dana, "Ask someone to build"));
    await send(dana, "Finished video", true);
    await says(message(alex), "Dana asked you for a finished video");
    expect(await message(alex).getAttribute("data-tone")).toBe("incoming");
    await alex.goto(h.origin + "/classic?project=" + h.projectId);
    await says(message(alex), "Dana asked you for a finished video");
    await alex.goto(h.origin + "/next/");
    await says(message(alex), "Dana asked you for a finished video");
    for (const who of ["viewer", "outsider"]) {
      expect(await unreadRequests(h, who)).toEqual([]);
    }
    await press(button(alex, "Open request"));
    await expect.poll(() => new URL(alex.url()).searchParams.get("project")).toBe(h.projectId);
    await says(dialog(alex), note);
    await expect.poll(() => message(alex).isVisible()).toBe(false);
    await expect.poll(() => unreadRequests(h, "editor")).toEqual([]);
    await rename(frame, frame + ".missing");
    const starting = alex.waitForResponse("**/build-requests/*/start");
    await press(button(alex, "Build in Resolve"));
    expect((await starting).status()).toBe(202);
    const submitted = (await readRequest(h))!;
    expect(submitted).toMatchObject({ status: "building", jobStatus: "queued" });
    const claim = await fakeAgent(h, submitted.jobId!);
    expect(await (await claim()).frame()).toBeNull();
    await says(dialog(alex), "A required file is unavailable.");
    await says(dialog(alex), note);
    const blocked = await readRequest(h);
    expect(blocked).toMatchObject({ jobId: submitted.jobId, status: "building", jobStatus: "blocked", reasonCode: "countdown_unavailable" });
    await rename(frame + ".missing", frame);
    await press(button(alex, "Try build again"));
    await expect.poll(() => readRequest(h)).toMatchObject({
      jobId: blocked!.jobId, status: "building", jobStatus: "queued", reasonCode: null,
    });
    await expect.poll(async () => await button(alex, "Try build again").count()).toBe(0);
    await says(phase(dana), "Building");

    const agent = await claim();
    expect(await agent.frame()).toEqual(frameBytes);
    await agent.start();
    await dana.keyboard.press("Escape");
    await press(button(dana, "Edit script"));
    await says(dialog(dana), "Alex keeps working from the version you sent.");
    await press(button(dana, "Edit anyway"));
    await expect.poll(() => alex.locator("#next-script-lock").count()).toBe(0);
    await caret(dana, rows[0]!, 11);
    await dana.keyboard.type(" Changed.");
    await expect.poll(() => savedTexts(h), { timeout: 5_000 }).toEqual(["First line. Changed.", "visual_only"]);
    expect(await readRequest(h)).toMatchObject({
      jobId: blocked!.jobId, sourceRevision: blocked!.sourceRevision, sourceDigest: blocked!.sourceDigest,
      status: "building", jobStatus: "running",
    });
    await press(lock(dana), "Space");
    await says(alex.locator("#next-script-lock"), "Locked by Dana");

    const frozen = await agent.frozen();
    expect(frozen).toMatchObject({ documentRevision: blocked!.sourceRevision, documentDigest: blocked!.sourceDigest });
    expect((JSON.parse(frozen.documentJson) as ScriptDocumentV2).activeDraft.blocks[0]).toMatchObject({ text: "First line." });
    await agent.verify();
    await says(dialog(alex), "Polish it in Resolve");
    await dana.goto(h.origin);
    await deliver(alex);
    await says(message(dana), "Your video is ready to watch");
    await press(message(dana).getByRole("button", { name: "Watch video" }));
    await press(button(dana, "Looks good"));
    await expect.poll(() => alex.locator("#next-script-lock").count()).toBe(0);
    expect(await readRequest(h)).toBeNull();
  });
}

it("publishes a locked handoff to both browsers while its sender is still waiting", async () => {
  let start!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const release = new Promise<void>(resolve => { finish = resolve; });
  const h = await buildFixture({ buildRequestEmail: { accounts, sender: { async send() {
    start();
    await release;
    throw new Error("Synthetic email failure");
  } } } });
  await studio(["First line."], async ({ open }) => {
    const dana = await open("owner"), alex = await open("editor");
    await expect.poll(() => alex.locator("#next-script-lock").count()).toBe(0);
    await press(button(dana, "Build"));
    await press(button(dana, "Ask someone to build"));
    try {
      await send(dana, "Finished video", true);
      await started;
      await says(alex.locator("#next-script-lock"), "Locked by Dana");
      expect(await dialog(dana).innerText()).not.toContain("Use Copy message");
    } finally { finish(); }
    await says(dialog(dana), "Use Copy message");
  }, h);
}, 120_000);

it("opens the saved status with Copy message when the create response is lost", async () => {
  const h = await buildFixture({ buildRequestEmail: {
    accounts, sender: { send: () => Promise.reject(new Error("Synthetic email failure")) },
  } });
  await studio(["First line."], async ({ open }) => {
    const dana = await open("owner");
    let serverStatus: number | undefined;
    await dana.route(/\/build-requests$/u, async route => {
      if (route.request().method() !== "POST") return await route.continue();
      const response = await route.fetch({ headers: { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin" } });
      serverStatus = response.status();
      await route.abort("connectionclosed");
    });
    await press(button(dana, "Build"));
    await press(button(dana, "Ask someone to build"));
    await send(dana, "Rough cut", false);
    expect(serverStatus).toBe(201);
    await says(dialog(dana), "Use Copy message");
    expect(await button(dana, "Copy message").isVisible()).toBe(true);
    expect(await dialog(dana).innerText()).not.toContain("VERA couldn’t complete that action");
  }, h);
}, 120_000);
