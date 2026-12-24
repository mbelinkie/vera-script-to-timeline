// TL#1929: the page's one read of the saved recording status, shared by the Recording
// tab's count and its list. It never works out an answer; the server does.
const isStatus = value => Array.isArray(value?.entries) && Array.isArray(value.sections) && Number.isSafeInteger(value.script?.revision);

export function startRecordingRead(get, projectId) {
  const path = `/authoring/projects/${projectId}/presenter-recordings/status`;
  const listeners = new Set();
  let status = null, failed = false, reading = null, again = false;
  const publish = () => { for (const listener of [...listeners]) if (listeners.has(listener)) listener(); };
  async function read(request) {
    try {
      const response = await request(path);
      if (!response.ok) { await response.body?.cancel(); throw new Error("Recording status unavailable"); }
      const next = await response.json();
      if (!isStatus(next)) throw new Error("Invalid recording status");
      // A read that was slower than a later save must not bring the older list back.
      if (!status || next.script.revision >= status.script.revision) status = next;
      failed = false;
    } catch { failed = true; }
  }
  const handle = {
    get status() { return status; },
    get failed() { return failed; },
    get count() { return status?.entries.length ?? null; },
    get revision() { return status?.script.revision ?? null; },
    /** One read at a time. A request made during one asks once more after it. */
    refresh(request = get) {
      if (reading) { again = true; return reading; }
      reading = (async () => {
        do { again = false; await read(request); } while (again);
      })().finally(() => { reading = null; publish(); });
      return reading;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  void handle.refresh();
  return handle;
}
