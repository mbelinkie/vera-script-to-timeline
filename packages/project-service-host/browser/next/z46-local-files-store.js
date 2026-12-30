// #85: one page-long owner of the Add file steps, so a script redraw never loses a chosen file.
// It asks the host to open the Mac's chooser. No file name, path or bytes go from here to the host.
const failed = "The file couldn’t be handled on this Mac. Nothing was added.";

// One project list backs both the Library and its placed script cards.
let store = null, owner = null;

export function releaseLocalFiles() {
  store?.dispose();
  store = owner = null;
}

export function localFileStore(saved) {
  if (!saved?.localFiles) return null;
  if (owner !== saved.localFiles) {
    releaseLocalFiles();
    owner = saved.localFiles;
    store = createLocalFiles({ projectId: saved.project.projectId, headers: saved.requestHeaders, files: owner });
  }
  return store;
}

export function createLocalFiles({ projectId, headers, files, request = fetch }) {
  const root = "/authoring/projects/" + projectId + "/local-files";
  const listeners = new Set(), pictures = new Map(), lifetime = new AbortController();
  // phase: idle, choosing, checking, ready, adding or finding (relink)
  let state = { phase: "idle", files, chosen: null, message: "", tone: "", fileId: null };
  let step = null;
  const emit = patch => { state = { ...state, ...patch }; for (const listener of listeners) listener(); };
  const idle = { phase: "idle", chosen: null, fileId: null };

  async function send(path, body, signal) {
    const response = await request(root + path, {
      method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal,
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok || !answer) throw Object.assign(new Error(answer?.message || failed), { told: true });
    return answer;
  }
  // The chooser and a large file's check take as long as they take: a person can cancel, a timer does not.
  async function run(work) {
    if (step || lifetime.signal.aborted) return;
    const mine = step = new AbortController();
    const signal = AbortSignal.any([mine.signal, lifetime.signal]);
    try { await work(signal, () => step === mine); }
    catch (error) { if (step === mine) emit({ ...idle, message: error.told ? error.message : failed, tone: "alert" }); }
    finally { if (step === mine) step = null; }
  }
  /** Ask again which originals are where they were. A failed read keeps the last answer. */
  async function refresh() {
    const answer = await send("", null, AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)])).catch(() => null);
    if (lifetime.signal.aborted) return state.files;
    if (answer?.available && Array.isArray(answer.files)) emit({ files: answer.files });
    askAgain();
    return state.files;
  }
  let timer = null;
  function askAgain() {
    clearTimeout(timer);
    if (state.files.some(file => file.original === "checking")) timer = setTimeout(refresh, 2_000);
  }
  askAgain();
  const replace = file => [file, ...state.files.filter(item => item.fileId !== file.fileId)];

  return {
    read: () => state,
    file: fileId => state.files.find(file => file.fileId === fileId),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    choose: () => run(async (signal, current) => {
      emit({ ...idle, phase: "choosing", message: "Choose a file in the window that opened on this Mac.", tone: "" });
      const picked = await send("/choose", {}, signal);
      if (!current()) return;
      if (picked.cancelled) { emit({ ...idle, message: "" }); return; }
      emit({ phase: "checking", chosen: picked, message: "Checking the file…" });
      const checked = await send("/check", { token: picked.token }, signal);
      if (current()) emit({ phase: "ready", chosen: checked, message: "Checked. VERA can use this file." });
    }),
    add: researchProjectId => run(async (signal, current) => {
      const { chosen } = state;
      if (state.phase !== "ready") return;
      emit({ phase: "adding", message: "Adding to the Library…" });
      try {
        const { file, alreadyAdded } = await send("/add", { token: chosen.token, researchProjectId }, signal);
        if (current()) emit({ ...idle, files: replace(file), tone: "",
          message: alreadyAdded ? file.name + " was already in the Library." : file.name + " is in the Library." });
      } catch (error) {
        // The check is still good: Research may answer the next try.
        if (current()) emit({ phase: "ready", message: error.told ? error.message : failed, tone: "alert" });
      }
    }),
    find: fileId => run(async (signal, current) => {
      emit({ ...idle, phase: "finding", fileId, message: "Choose the original in the window that opened on this Mac.", tone: "" });
      const { cancelled, file } = await send("/" + fileId + "/relink", {}, signal);
      if (current()) emit(cancelled ? { ...idle, message: "" } : { ...idle, tone: "", message: "Found the original of " + file.name + ".",
        files: state.files.map(item => item.fileId === fileId ? file : item) });
    }),
    cancel() {
      if (!["choosing", "checking", "ready", "finding"].includes(state.phase)) return;
      const token = state.chosen?.token;
      const mine = step;
      step = null;
      mine?.abort();
      emit({ ...idle, message: "", tone: "" });
      if (token) void send("/discard", { token }, lifetime.signal).catch(() => {});
    },
    refresh,

    say(message, tone = "alert") { if (state.phase === "idle") emit({ message, tone }); },
    /** The host's small picture, as a data: URL like the other card pictures, or null. */
    picture(fileId) {
      if (!pictures.has(fileId)) pictures.set(fileId, (async () => {
        try {
          const response = await request(root + "/" + fileId + "/thumbnail", { method: "GET", headers: { ...headers },
            credentials: "same-origin", cache: "no-store", redirect: "error", signal: lifetime.signal });
          const type = response.headers.get("Content-Type");
          if (!response.ok || !["image/png", "image/jpeg"].includes(type)) return null;
          let binary = "";
          for (const byte of new Uint8Array(await response.arrayBuffer())) binary += String.fromCharCode(byte);
          return "data:" + type + ";base64," + btoa(binary);
        } catch { return null; }
      })());
      return pictures.get(fileId);
    },
    dispose() { clearTimeout(timer); lifetime.abort(); listeners.clear(); },
  };
}
