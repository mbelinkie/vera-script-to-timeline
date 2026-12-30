// The Authoring home page: start a script, or open a saved one. The editor is
// at /?project=<id>, and this page only sends the person there.
import { mountBuildMessages } from "./next/build-messages.js";

const element = (id) => document.getElementById(id);
const homeStatus = element("home-status");
const newForm = element("new-project-form");
const newTitle = element("new-project-title");
const openForm = element("open-project-form");
const openLink = element("open-script-link");
const account = element("account-panel");
const accountStatus = element("account-status");
const signIn = element("account-sign-in");
const signOut = element("account-sign-out");

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const browserRequired = "Open the private link printed by VERA Authoring to connect this browser.";
const sessionKey = "vera.authoring.sessionProof";
let sessionProof = "";
let accountMode = false;
let csrfToken = "";
let pendingCreate;
// A created script whose editor page has not replaced this one yet.
let createdScript;
let opening = false;
let openRequest;

const projectLink = (projectId) => `/?project=${projectId}`;

function readProjectId(text) {
  let candidate = text.trim();
  if (!uuid.test(candidate)) {
    try {
      const url = new URL(candidate, location.origin);
      // Links copied from the old editor still name the same script.
      candidate = url.origin === location.origin && ["/", "/classic", "/next", "/next/"].includes(url.pathname) ?
        url.searchParams.get("project") ?? url.searchParams.get("open") ?? "" : "";
    } catch { return null; }
  }
  return uuid.test(candidate) ? candidate.toLowerCase() : null;
}

class ApiError extends Error {
  constructor(status) {
    super("Project request failed.");
    this.status = status;
  }
}

async function api(path, method = "GET", data) {
  await connecting;
  try { sessionProof = localStorage.getItem(sessionKey) ?? sessionProof; } catch { /* Keep the current proof. */ }
  const response = await fetch(`/authoring/projects${path}`, {
    method, body: data && JSON.stringify(data), signal: AbortSignal.timeout(12_000),
    headers: { "X-VERA-Authoring": "1", "X-VERA-Session": sessionProof,
      ...(accountMode && { "X-VERA-CSRF": csrfToken }), ...(data && { "Content-Type": "application/json" }) },
  });
  if (!response.ok) throw new ApiError(response.status);
  return await response.json();
}

async function accountRequest(path = "", method = "GET") {
  return await fetch(`/authoring/account${path}`, { method, headers: {
    "X-VERA-Authoring": "1", "X-VERA-CSRF": csrfToken,
  }, signal: AbortSignal.timeout(12_000) });
}

/** No identity credential is stored here. */
async function connectAccount() {
  try {
    const response = await accountRequest();
    if (response.status === 404) return;
    accountMode = true;
    account.hidden = false;
    const result = await response.json();
    if (!response.ok) {
      accountStatus.textContent = response.status === 401 ? "Signed out" : "Account sign-in unavailable";
      signIn.hidden = response.status !== 401;
      return;
    }
    csrfToken = result.csrfToken;
    accountStatus.textContent = "Signed in";
    element("account-member-code").textContent = `Member code: ${result.actorId}`;
    signOut.hidden = false;
  } catch {
    accountMode = true;
    account.hidden = false;
    accountStatus.textContent = "Account service unavailable";
  }
}

signIn.addEventListener("click", async () => {
  signIn.disabled = true;
  try {
    const response = await accountRequest("/sign-in", "POST");
    // The trusted host supplies a bounded same-origin or HTTPS login destination.
    const result = await response.json();
    const destination = new URL(result.url, location.origin);
    if (!response.ok || destination.username || destination.password ||
        (destination.origin !== location.origin && destination.protocol !== "https:")) throw new Error();
    location.assign(destination.href);
  } catch { accountStatus.textContent = "Sign-in is unavailable. Try again later."; }
  finally { signIn.disabled = false; }
});
signOut.addEventListener("click", async () => {
  try {
    const response = await accountRequest("/sign-out", "POST");
    if (!response.ok) throw new Error();
    csrfToken = "";
    location.assign("/");
  } catch { accountStatus.textContent = "Couldn’t sign out. Try again."; }
});

async function connectBrowser() {
  await connectAccount();
  if (accountMode) {
    mountBuildMessages(document.body);
    return;
  }
  try { sessionProof = localStorage.getItem(sessionKey) ?? ""; } catch { /* The current page can still connect. */ }
  const launchCode = new URLSearchParams(location.hash.slice(1)).get("launch");
  if (!launchCode) return;
  history.replaceState(null, "", location.pathname + location.search);
  try {
    const response = await fetch("/authoring/session", {
      method: "POST", headers: { "X-VERA-Authoring": "1", "X-VERA-Launch": launchCode },
      signal: AbortSignal.timeout(12_000),
    });
    if (response.ok) {
      ({ sessionProof } = await response.json());
      try { localStorage.setItem(sessionKey, sessionProof); } catch { /* Keep the proof in this page. */ }
      return;
    }
  } catch { /* Show the same recovery for an unavailable host. */ }
  if (!sessionProof) homeStatus.textContent = browserRequired;
}

function showOpenError(error) {
  homeStatus.textContent = error instanceof ApiError && error.status === 401 ?
    accountMode ? "Sign in, then open the script again." : browserRequired :
    error instanceof ApiError && [403, 404].includes(error.status) ?
      "Couldn’t open that script. Check the link or project ID." :
      "Couldn’t load the script. Check that VERA Authoring is running and try again.";
}

async function openScript(projectId) {
  if (opening && (!openRequest || openRequest.projectId === projectId)) return;
  opening = true;
  const request = openRequest = { projectId };
  homeStatus.textContent = "Opening script…";
  try {
    // Asked here so a refusal is explained on this page. The editor reads the script itself.
    await api(`/${projectId}`);
    if (openRequest === request) {
      homeStatus.textContent = "Opening script… If it doesn’t open, press Open script again.";
      location.assign(projectLink(projectId));
    }
  } catch (error) { if (openRequest === request) showOpenError(error); }
  finally {
    if (openRequest === request) {
      openRequest = undefined;
      opening = false;
    }
  }
}

function newScript(title) {
  const projectId = crypto.randomUUID();
  return {
    projectId, title, clientRequestId: crypto.randomUUID(),
    document: {
      schemaVersion: "script-document/v2", id: crypto.randomUUID(), projectId, title,
      activeDraft: { blocks: [], supportingItems: [] }, ideaOutline: [], extras: [],
      liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"0".repeat(64)}`,
    },
  };
}

newForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (opening) return;
  const title = newTitle.value.trim();
  if (!title) {
    homeStatus.textContent = "Enter a name for the new script.";
    return;
  }
  // This page stays usable until the editor's page arrives. Pressing Start again opens
  // the script just made; it never makes a second one.
  if (createdScript?.title === title) { location.assign(projectLink(createdScript.projectId)); return; }
  opening = true;
  newTitle.readOnly = true;
  homeStatus.textContent = "Saving new script…";
  // Sent again after a failure, the same request makes the same script.
  if (pendingCreate?.title !== title) pendingCreate = newScript(title);
  try {
    await api("", "POST", pendingCreate);
    createdScript = { projectId: pendingCreate.projectId, title };
    pendingCreate = undefined;
    homeStatus.textContent = "Script saved. Opening it… If it doesn’t open, press Start script again.";
    location.assign(projectLink(createdScript.projectId));
  } catch (error) {
    homeStatus.textContent = error instanceof ApiError && error.status === 401 ?
      accountMode ? "Sign in, then press Start script again." : browserRequired :
      "Couldn’t save the new script. Its name is still here. Try Start script again.";
  } finally {
    newTitle.readOnly = false;
    opening = false;
  }
});

openForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const id = readProjectId(openLink.value);
  if (id) void openScript(id);
  else homeStatus.textContent = "Enter a saved script link or project ID.";
});

window.addEventListener("beforeunload", (event) => {
  // A script whose first save failed exists only here.
  if (pendingCreate) { event.preventDefault(); event.returnValue = ""; }
});
// A browser that keeps this page for Back restores it as it was left: start afresh.
window.addEventListener("pageshow", (event) => {
  if (!event.persisted || !createdScript) return;
  createdScript = undefined;
  newTitle.value = homeStatus.textContent = "";
});

const launchOnArrival = new URLSearchParams(location.hash.slice(1)).has("launch");
const connecting = connectBrowser();
const entryParams = new URLSearchParams(location.search);
const selectedProject = readProjectId(entryParams.get("open") ?? "");
if (selectedProject && !openLink.value) openLink.value = selectedProject;
// The host sends a real project link to the editor, so one that arrives here is malformed.
const malformed = entryParams.get("project");
if (malformed !== null) {
  openLink.value = malformed;
  homeStatus.textContent = "Enter a saved script link or project ID.";
}
// The editor hands a private launch link here to connect the browser, then its script opens.
if (selectedProject && launchOnArrival) {
  void connecting.then(() => { if (sessionProof) void openScript(selectedProject); });
}
// A button pressed before its handler exists would do nothing, so both start disabled.
for (const form of [newForm, openForm]) form.querySelector("button[type=submit]").disabled = false;
