import { randomUUID } from "node:crypto";
import {
  type AcceptedSourceAuthority, AGENT_PROTOCOL_VERSION, ProjectAgentAuthenticationService, ProjectAgentPairingService, ProjectBuildStatusService,
} from "@vera/project-builds";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { sha256 } from "@vera/project-documents";
import type { Locator, Page } from "playwright";
import { expect, it } from "vitest";
import { accountFixture } from "./account-fixture.js";
import { caret, savedTexts, studio, type Fixture } from "./next-live-studio.js";

const note = "Please check the ending.";
const videoUrl = "https://example.invalid/synthetic-video";
const unread = "/authoring/account?build-requests=unread";
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const dialog = (page: Page) => page.getByRole("dialog");
const lock = (page: Page) => page.getByRole("checkbox", { name: "Lock script for Editors", exact: true });
const phase = (page: Page) => dialog(page).locator('[aria-current="step"]');
const message = (page: Page) => page.locator(".handoff-banner:visible");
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
  return (await response.json() as { request: { id: string; jobId: string | null; sourceRevision: number; sourceDigest: string;
    status: string; jobStatus: string | null; reasonCode: string | null; reusesTimeline: boolean } | null }).request;
}

async function unreadRequests(h: Fixture, actor: string) {
  const response = await h.request(unread, actor);
  expect(response.status).toBe(200);
  return (await response.json() as { requests: unknown[] }).requests;
}

/** The host's fake evidence port exercises the real agent lease and verification gates. */
async function startFakeAgent(h: Fixture, sources?: AcceptedSourceAuthority) {
  const job = (await readRequest(h))!;
  const pairing = new ProjectAgentPairingService(h.pool, h.auth);
  const offer = await pairing.createOffer(h.projectId, h.actors.owner!,
    { agentLabel: "Fake local agent", protocolVersion: AGENT_PROTOCOL_VERSION });
  const agent = await pairing.consumeOffer({ projectId: h.projectId, offerToken: offer.offerToken,
    protocolVersion: AGENT_PROTOCOL_VERSION, capabilities: ["studio_readback_v1"] });
  const status = new ProjectBuildStatusService(h.pool, h.auth, new ProjectAgentAuthenticationService(h.pool, h.auth),
    sources, undefined, { inspect: (_db, _project, _job, stageKey, receiptDigest) => Promise.resolve({
      kind: "native_readback", stageKey, receiptDigest,
      outputDigest: sha256("synthetic output"), verificationDigest: sha256("synthetic inspector"),
    }) });
  const jobId = job.jobId!;
  const { leaseEpoch } = await status.claim(agent, jobId);
  await status.appendProgress(agent, jobId, { leaseEpoch, status: "running",
    stageKey: "compiling", receiptDigest: null, reasonCode: null });
  return {
    job,
    frozen: () => status.frozenForAgent(agent, jobId, leaseEpoch),
    verify: async () => {
      const stageKey = "verifying_timeline", receiptDigest = sha256("synthetic timeline readback");
      await status.appendProgress(agent, jobId, { leaseEpoch, status: "running",
        stageKey, receiptDigest, reasonCode: null });
      await status.inspectEvidence(agent, jobId, leaseEpoch, stageKey, receiptDigest);
    },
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
  const h = await buildFixture();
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
    await press(button(alex, "Build in Resolve"));
    await says(phase(dana), "Building");
    const { job: first, verify } = await startFakeAgent(h);
    await verify();
    await says(phase(dana), "Exporting");
    await says(dialog(alex), "Export the rough cut.");
    await says(dialog(alex), note);
    await deliver(alex);
    await says(phase(dana), "Ready to watch");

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
    await press(button(dana, "Needs changes"));
    await says(dialog(dana), "What should change?");
    await send(dana, "Rough cut", false, "Keep the cut. Turn the music down.");
    expect(await readRequest(h)).toMatchObject({ reusesTimeline: true, jobId: first.jobId, sourceRevision: first.sourceRevision });

    await alex.keyboard.press("Escape");
    await press(button(alex, "Open request"));
    await says(dialog(alex), "Keep the cut. Turn the music down.");
    await press(button(alex, "Continue in Resolve"));
    await deliver(alex);
    await says(phase(dana), "Ready to watch");
    await press(button(dana, "Looks good"));
    await says(dialog(dana), "The request is closed and the script is unlocked.");
    expect(await readRequest(h)).toBeNull();
  }, h);
}, 90_000);

it("takes back a finished video, reports a source block, and lets Dana edit after Alex starts", async () => {
  let fileAvailable = false;
  const missingFile = { sourceId: randomUUID(), revision: "v1", sha256: sha256("synthetic source") };
  const acceptedSources: AcceptedSourceAuthority = {
    verifySelected: (_db, _project, pins) => Promise.resolve(fileAvailable ? pins : null),
  };
  const h = await buildFixture({ acceptedSources });
  await studio(["First line."], async ({ open, rows }) => {
    await settings(h);
    const dana = await open("owner", "", at1024), alex = await open("editor", "", at1024);
    await press(button(dana, "Build"));
    await press(button(dana, "Ask someone to build"));
    await send(dana, "Finished video", true);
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
    // Inject a synthetic source selection, which the real server refuses before
    // a fake agent can claim the job. This does not emulate a Mac inventory.
    await alex.route(/\/build-requests\/[^/]+\/start$/u, async route => {
      const request = JSON.parse(route.request().postData()!) as Record<string, unknown>;
      await route.continue({ postData: JSON.stringify({ ...request, selectedSources: [missingFile] }) });
    });
    await press(button(alex, "Open request"));
    await expect.poll(() => new URL(alex.url()).searchParams.get("project")).toBe(h.projectId);
    await says(dialog(alex), note);
    await expect.poll(() => message(alex).isVisible()).toBe(false);
    await expect.poll(() => unreadRequests(h, "editor")).toEqual([]);
    await press(button(alex, "Build in Resolve"));
    await says(dialog(alex), "A required file is unavailable.");
    await says(dialog(alex), note);
    const blocked = await readRequest(h);
    expect(blocked).toMatchObject({ status: "building", jobStatus: "blocked", reasonCode: "source_unverified" });
    expect(blocked?.jobId).toBeTruthy();
    fileAvailable = true;
    await press(button(alex, "Try build again"));
    await expect.poll(() => readRequest(h)).toMatchObject({
      jobId: blocked!.jobId, status: "building", jobStatus: "queued", reasonCode: null,
    });
    await expect.poll(async () => await button(alex, "Try build again").count()).toBe(0);
    await says(phase(dana), "Building");

    // The same source check runs when the fake agent claims the retried build.
    const agent = await startFakeAgent(h, acceptedSources);
    await dana.keyboard.press("Escape");
    await press(button(dana, "Edit script"));
    await says(dialog(dana), "Alex keeps working from the version you sent.");
    await press(button(dana, "Edit anyway"));
    await says(alex.locator("#next-script-lock"), "You can edit this script.");
    await caret(dana, rows[0]!, 11);
    await dana.keyboard.type(" Changed.");
    await expect.poll(() => savedTexts(h)).toEqual(["First line. Changed."]);
    expect(await readRequest(h)).toMatchObject({
      jobId: blocked!.jobId, sourceRevision: blocked!.sourceRevision, sourceDigest: blocked!.sourceDigest,
      status: "building", jobStatus: "running",
    });
    await press(lock(dana), "Space");
    await says(alex.locator("#next-script-lock"), "Locked by Dana");

    const frozen = await agent.frozen();
    expect(frozen).toMatchObject({ documentRevision: blocked!.sourceRevision, documentDigest: blocked!.sourceDigest,
      selectedSources: [missingFile] });
    expect((JSON.parse(frozen.documentJson) as ScriptDocumentV2).activeDraft.blocks[0]).toMatchObject({ text: "First line." });
    await agent.verify();
    await says(dialog(alex), "Polish it in Resolve");
    await dana.goto(h.origin);
    await deliver(alex);
    await says(message(dana), "Your video is ready to watch");
    await press(message(dana).getByRole("button", { name: "Watch video" }));
    await press(button(dana, "Looks good"));
    await says(alex.locator("#next-script-lock"), "You can edit this script.");
    expect(await readRequest(h)).toBeNull();
  }, h);
}, 120_000);
