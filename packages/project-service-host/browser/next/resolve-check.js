// One read-only diagnostic per project session, shared by all three Settings cards.
const outcomes = new Set(["checked", "not_running", "not_found", "no_connection", "busy"]);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const nonblank = value => typeof value === "string" && value.trim().length > 0;
const utc = value => typeof value === "string" && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const edition = value => value === "studio" || value === "free";
const invalid = () => { throw new Error("Invalid Resolve status"); };

export function latestResolveAttempt(raw) {
  if (!record(raw) || !Array.isArray(raw.computers)) return invalid();
  const candidates = [], ids = new Set();
  for (const c of raw.computers) {
    if (!record(c) || !nonblank(c.computerId) || ids.has(c.computerId) || !nonblank(c.name)) return invalid();
    ids.add(c.computerId);
    const a = c.lastAttempt, last = c.lastCheck;
    if (last !== null && (!record(last) || !utc(last.at) || !edition(last.edition) || !nonblank(last.version))) return invalid();
    if (a === null) {
      if (last !== null) return invalid();
      continue;
    }
    if (!record(a) || !utc(a.at) || !outcomes.has(a.outcome) ||
        (last && last.at > a.at) || (a.outcome === "checked" && last?.at !== a.at)) return invalid();
    candidates.push({ computerId: c.computerId, computer: c.name, checkedAt: a.at, outcome: a.outcome,
      lastCheck: last && { at: last.at, edition: last.edition, version: last.version } });
  }
  candidates.sort((a, b) => b.checkedAt.localeCompare(a.checkedAt) || a.computerId.localeCompare(b.computerId, "en"));
  return candidates[0] ?? null;
}

export function freshResolveAttempt(raw, projectId) {
  if (!record(raw) || raw.projectId !== projectId || !nonblank(raw.computer) || raw.computer.length > 255 ||
      /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(raw.computer) || !utc(raw.checkedAt) || !outcomes.has(raw.outcome)) return invalid();
  const { computer, checkedAt, outcome } = raw;
  if (outcome === "checked" ? (!edition(raw.edition) || typeof raw.version !== "string" ||
      !/^\d{1,6}(?:\.\d{1,6}){3}$/u.test(raw.version) || Object.keys(raw).length !== 6) : Object.keys(raw).length !== 4) return invalid();
  // A native hostname is not the paired inventory's stable computer ID.
  // Do not attribute another agent's previous success to this receipt.
  return { computerId: null, computer, checkedAt, outcome,
    lastCheck: outcome === "checked" ? { at: checkedAt, edition: raw.edition, version: raw.version } : null };
}

export function resolveTime(at) {
  const date = new Date(at);
  const today = new Date();
  return new Intl.DateTimeFormat(undefined, {
    ...(date.toDateString() !== today.toDateString() && { year: "numeric", month: "short", day: "numeric" }),
    hour: "numeric", minute: "2-digit",
  }).format(date);
}

export function resolveStatusText(attempt, formatTime = resolveTime) {
  if (!attempt) return { title: "Resolve has not been checked yet.", detail: "", warning: false };
  const { computer, checkedAt, outcome, lastCheck } = attempt;
  const time = formatTime(checkedAt);
  if (outcome === "checked") return {
    title: "Checked " + time + " on " + computer + " · DaVinci Resolve" +
      (lastCheck.edition === "studio" ? " Studio" : "") + " " + lastCheck.version, detail: "", warning: false,
  };
  const failure = {
    not_running: "DaVinci Resolve isn’t running on ",
    not_found: "DaVinci Resolve wasn’t found on ",
    no_connection: "VERA couldn’t connect to DaVinci Resolve on ",
    busy: "Resolve is busy on ",
  }[outcome];
  return { title: failure + computer, warning: true,
    detail: "Attempted " + time + ". " +
      (lastCheck ? "Last successful check: " + formatTime(lastCheck.at) + ". " : "") +
      "Saved lists are unchanged. Check Resolve again when it’s ready." };
}

export function createResolveCheck({ projectId, request, canCheck, canRead }) {
  const listeners = new Set();
  let disposed = false, active, loaded = false, fresh = false;
  let state = { attempt: null, loading: false, pending: false, error: "" };
  const emit = patch => {
    if (disposed) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener(state);
  };
  const start = () => {
    active?.abort();
    active = new AbortController();
    return active;
  };
  const current = owner => !disposed && active === owner && !owner.signal.aborted;
  async function open() {
    if (disposed || !canRead() || loaded || state.loading || state.pending || fresh) return;
    const owner = start();
    emit({ loading: true, error: "" });
    try {
      const raw = await request("/resolve-inventory", "GET", owner.signal);
      if (!current(owner) || !canRead()) return;
      const attempt = latestResolveAttempt(raw);
      loaded = true;
      emit({ attempt });
    } catch {
      if (current(owner)) { loaded = true; emit({ error: "Could not read the previous Resolve check." }); }
    } finally {
      if (current(owner)) { active = undefined; emit({ loading: false }); }
    }
  }
  async function check() {
    if (disposed || !canCheck() || state.pending || state.loading) return;
    const owner = start();
    emit({ pending: true, loading: false, error: "" });
    try {
      const raw = await request("/resolve-check", "POST", owner.signal);
      if (!current(owner) || !canCheck()) return;
      const attempt = freshResolveAttempt(raw, projectId);
      fresh = true;
      emit({ attempt });
    } catch (error) {
      if (current(owner) && canCheck()) emit({
        error: error?.status === 401 || error?.status === 403 || error?.status === 409 ?
          "You can’t check Resolve with the current project access." :
          "Could not make a fresh Resolve check. The checker may be unavailable. Try again.",
      });
    } finally {
      if (current(owner)) { active = undefined; emit({ pending: false }); }
    }
  }
  return {
    state: () => state,
    subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener); },
    open, check,
    accessChanged() {
      active?.abort(); active = undefined;
      if (!canRead()) { loaded = fresh = false; emit({ attempt: null, loading: false, pending: false, error: "" }); }
      else emit({ loading: false, pending: false, error: "" });
    },
    dispose() { disposed = true; active?.abort(); listeners.clear(); },
  };
}
