import { randomUUID } from "node:crypto";
import {
  type AcceptedSourceAuthority, type BuildRequestEmail, AGENT_PROTOCOL_VERSION, ProjectAgentAuthenticationService, ProjectAgentPairingService, ProjectBuildStatusService,
} from "@vera/project-builds";
import { sha256 } from "@vera/project-documents";
import type { Locator, Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, savedTexts, studio, type Fixture } from "./next-live-studio.js";

const note = "Please check the ending.";
const videoUrl = "https://example.invalid/synthetic-video";
const accounts = { owner: "account-415@example.invalid", editor: "account-237@example.invalid" };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const dialog = (page: Page) => page.getByRole("dialog");
const lock = (page: Page) => page.getByRole("checkbox", { name: "Lock script for Editors", exact: true });
const phase = (page: Page) => dialog(page).locator('[aria-current="step"]');
const says = (locator: Locator, text: string) => expect.poll(() => locator.innerText()).toContain(text);
const at1024 = (page: Page) => page.setViewportSize({ width: 1024, height: 800 });
const noOverflow = async (page: Page) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024);
  const box = await dialog(page).boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(1024);
};

async function press(control: Locator, key = "Enter") {
  await control.focus();
  await control.press(key);
}

function buildFixture(acceptedSources?: Parameters<typeof accountFixture>[11]) {
  return accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined,
    { owner: "Dana", editor: "Alex" }, undefined, undefined, undefined, acceptedSources);
}

async function settings(h: Fixture) {
  await h.documents.putSettings(h.projectId, h.actors.owner!, { expectedSettingsRevision: 0, clientMutationId: randomUUID(),
    settings: { schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId: h.projectId, version: 1,
      settingsHash: sha256("handoff settings") } });
}

async function readRequest(h: Fixture) {
  const response = await h.request("/authoring/projects/" + h.projectId + "/build-requests");
  expect(response.status).toBe(200);
  return (await response.json() as { request: { id: string; jobId: string | null; sourceRevision: number;
    status: string; reusesTimeline: boolean } | null }).request;
}

/** The host's existing fake evidence port exercises the real agent lease and verification gates. */
async function verifyTimeline(h: Fixture, sources?: AcceptedSourceAuthority) {
  const job = await readRequest(h);
  const pairing = new ProjectAgentPairingService(h.pool, h.auth);
  const offer = await pairing.createOffer(h.projectId, h.actors.owner!,
    { agentLabel: "Fake local agent", protocolVersion: AGENT_PROTOCOL_VERSION });
  const paired = await pairing.consumeOffer({ projectId: h.projectId, offerToken: offer.offerToken,
    protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["studio_readback_v1"] });
  const agent = paired;
  const status = new ProjectBuildStatusService(h.pool, h.auth, new ProjectAgentAuthenticationService(h.pool, h.auth),
    sources, undefined, { inspect: (_db, _project, _job, stageKey, receiptDigest) => Promise.resolve({
      kind: "native_readback", stageKey, receiptDigest,
      outputDigest: sha256("synthetic output"), verificationDigest: sha256("synthetic inspector"),
    }) });
  const lease = await status.claim(agent, job!.jobId!);
  const stageKey = "verifying_timeline", receiptDigest = sha256("synthetic timeline readback");
  await status.appendProgress(agent, job!.jobId!, { leaseEpoch: lease.leaseEpoch, status: "running",
    stageKey, receiptDigest, reasonCode: null });
  await status.inspectEvidence(agent, job!.jobId!, lease.leaseEpoch, stageKey, receiptDigest);
  return job!;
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
    await says(alex.locator(".handoff-banner"), "Dana asked you for a rough cut");
    await press(button(alex, "Open request"));
    await noOverflow(alex);
    await says(dialog(alex), note);
    await expect.poll(() => emails).toMatchObject([{ to: accounts.editor, subject: "Dana asked you for a rough cut" }]);
    const scriptLink = emails[0]!.text.split("Open script: ")[1]!;
    await alex.goto(scriptLink);
    await says(dialog(alex), note);
    await press(button(alex, "Build in Resolve"));
    await says(phase(dana), "Building");
    const first = await verifyTimeline(h);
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

    await dana.goto(h.origin + "/?project=" + h.projectId);
    await says(dana.locator(".handoff-banner"), "Your rough cut is ready to watch");
    await press(button(dana, "Watch"));
    expect(await dana.getByRole("link", { name: "Watch video" }).getAttribute("href")).toBe(videoUrl);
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

it("takes back a finished video, reports a source block, and lets Dana edit after Alex starts", async () => {
  let fileAvailable = false;
  const acceptedSources: AcceptedSourceAuthority = {
    verifySelected: (_db, _project, pins) => Promise.resolve(fileAvailable ? pins : null),
  };
  const h = await buildFixture({ acceptedSources, buildRequestEmail: {
    accounts,
    sender: { send: () => Promise.reject(new Error("Synthetic email failure")) },
  } });
  await studio(["First line."], async ({ open, rows }) => {
    await settings(h);
    const dana = await open("owner", "", at1024), alex = await open("editor", "", at1024);
    await press(button(dana, "Build"));
    await press(button(dana, "Ask someone to build"));
    await send(dana, "Finished video", true);
    await says(dialog(dana), "Use Copy message");
    expect(await button(dana, "Copy message").isVisible()).toBe(true);
    await says(alex.locator("#next-script-lock"), "Locked by Dana");
    await press(button(dana, "Take back the request"));
    await press(dialog(dana).getByRole("button", { name: "Take back the request" }));
    await says(alex.locator("#next-script-lock"), "You can edit this script.");
    expect(await readRequest(h)).toBeNull();

    await press(button(dana, "Ask someone to build"));
    await send(dana, "Finished video", true);
    await dana.keyboard.press("Escape");
    await press(button(dana, "Edit script"));
    await says(dialog(dana), "Editing takes back your request and unlocks the script.");
    await press(button(dana, "Take it back and edit"));
    await says(alex.locator("#next-script-lock"), "You can edit this script.");
    expect(await readRequest(h)).toBeNull();

    await press(button(dana, "Build"));
    await press(button(dana, "Ask someone to build"));
    await send(dana, "Finished video", true);
    await alex.locator("[data-stash-btn]").press("Enter");
    await says(alex.locator(".handoff-banner"), "Dana asked you for a finished video");
    // Inject a synthetic source selection, which the real server refuses before
    // a fake agent can claim the job. This does not emulate a Mac inventory.
    await alex.route(/\/build-requests\/[^/]+\/start$/u, async route => {
      const request = JSON.parse(route.request().postData()!) as Record<string, unknown>;
      await route.continue({ postData: JSON.stringify({ ...request, selectedSources: [
        { sourceId: randomUUID(), revision: "v1", sha256: sha256("synthetic source") },
      ] }) });
    });
    await press(button(alex, "Open request"));
    await press(button(alex, "Build in Resolve"));
    await says(dialog(alex), "A required file is unavailable.");
    await says(dialog(alex), note);
    fileAvailable = true;
    await press(button(alex, "Try build again"));
    await expect.poll(async () => (await readRequest(h))?.status).toBe("building");
    await expect.poll(async () => await button(alex, "Try build again").count()).toBe(0);
    await says(phase(dana), "Building");

    await dana.keyboard.press("Escape");
    await press(button(dana, "Edit script"));
    await says(dialog(dana), "Alex keeps working from the version you sent.");
    await press(button(dana, "Edit anyway"));
    await says(alex.locator("#next-script-lock"), "You can edit this script.");
    await caret(dana, rows[0]!, 11);
    await dana.keyboard.type(" Changed.");
    await expect.poll(() => savedTexts(h)).toEqual(["First line. Changed."]);
    expect((await readRequest(h))?.status).toBe("building");
    await press(lock(dana), "Space");
    await says(alex.locator("#next-script-lock"), "Locked by Dana");

    // The synthetic pins are verified by our test source authority at submission/resume.
    // Claim checks them again, so use the same authority for the fake agent.
    await verifyTimeline(h, acceptedSources);
    await says(dialog(alex), "Polish it in Resolve");
    await deliver(alex);
    await press(button(dana, "Watch"));
    await press(button(dana, "Looks good"));
    await says(alex.locator("#next-script-lock"), "You can edit this script.");
    expect(await readRequest(h)).toBeNull();
  }, h);
}, 120_000);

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
    await says(alex.locator("#next-script-lock"), "You can edit this script.");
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
