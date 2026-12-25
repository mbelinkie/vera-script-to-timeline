import { authorColor } from "./author-presentation.js";
import { instantiate } from "./z10-presence.generated.js";
import { readScriptPresenceAccess } from "./read-project.js";

// Only the Script socket roster identifies peers. Awareness carries positions,
// never names, roles or proof of an accepted edit.
export function presenceModel(snapshot, rows) {
  const peers = new Map(snapshot.roster.map(peer => [peer.actorId, peer]));
  peers.delete(snapshot.actorId);
  if (!peers.size) return null;
  const activities = new Map(snapshot.presence.map(item => [item.actorId, item]));
  const messages = [];
  for (const [id, member] of peers) {
    const activity = activities.get(id);
    const row = rows.get(activity?.selectedRowId);
    const name = "Member " + id.slice(0, 8);
    if (!row) messages.push(name + " is present");
    else if (member.canEdit && activity.recentEdit) messages.push(name + " edited row " + row.number + " · just now");
    else if (member.canEdit && Number.isInteger(activity.cursor)) messages.push(name + " is editing row " + row.number);
    else {
      const card = row.cards.indexOf(activity.selectedCardId);
      messages.push(name + " selected " + (card < 0 ? "" : "visual " + (card + 1) + " in ") + "row " + row.number);
    }
  }
  const first = peers.keys().next().value;
  return { initials: first.slice(0, 2).toUpperCase(), additionalPeers: peers.size - 1,
    label: messages.join(" · "), color: authorColor(first) };
}

export function createPresenceStatus(host) {
  const doc = host.ownerDocument;
  let status, avatar, label, count, tip, timer;
  const dismiss = () => { clearTimeout(timer); tip?.remove(); tip = undefined; };
  function measure() {
    if (!status?.isConnected) return false;
    const clipped = label.scrollWidth > label.clientWidth;
    label.toggleAttribute("data-clipped", clipped);
    status.tabIndex = clipped ? 0 : -1;
    if (!clipped) dismiss();
    return clipped;
  }
  function reveal() {
    clearTimeout(timer);
    if (!measure() || tip) return;
    tip = doc.createElement("span");
    tip.dataset.r36tip = "pres";
    tip.setAttribute("role", "tooltip");
    tip.setAttribute("aria-hidden", "true");
    const text = doc.createElement("span");
    text.textContent = label.textContent;
    tip.append(text);
    status.append(tip);
  }
  function leave() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!status.matches(":hover, :focus")) dismiss();
    }, 150);
  }
  function escape(event) {
    if (event.key === "Escape" && tip) {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }
  }
  const resize = new ResizeObserver(measure);
  function clear() {
    dismiss();
    resize.disconnect();
    doc.removeEventListener("keydown", escape, true);
    status?.remove();
    status = undefined;
    count = undefined;
  }
  function update(model) {
    if (!model) return clear();
    if (!status?.isConnected) {
      clear();
      const row = host.querySelector("[data-topline1]");
      status = instantiate(doc, row.dataset.dfVariant, {
        "0:data-r32pres": "1", "0:aria-label": model.label, "0.0.0.0:text": model.initials,
        "0.0.1:data-r35pres-label": "1", "0.0.1.0.0:text": model.label,
      });
      label = status.querySelector("[data-r35pres-label]");
      avatar = label.previousElementSibling;
      status.addEventListener("mouseenter", reveal);
      status.addEventListener("focus", reveal);
      status.addEventListener("mouseleave", leave);
      status.addEventListener("blur", leave);
      doc.addEventListener("keydown", escape, true);
      row.querySelector("[data-chip-pad]").before(status);
      resize.observe(label);
    } else if (status.getAttribute("aria-label") !== model.label) {
      status.setAttribute("aria-label", model.label);
      label.firstElementChild.textContent = model.label;
      if (tip) tip.firstElementChild.textContent = model.label;
    }
    if (avatar.textContent !== model.initials) avatar.textContent = model.initials;
    // r36 only specifies a single peer. Preserve that template and use a
    // bounded, decorative +N for additional verified peers; the status and
    // its reveal already name each member and their activity.
    if (model.additionalPeers > 0) {
      if (!count) {
        count = doc.createElement("span");
        count.setAttribute("data-presence-more", "");
        count.setAttribute("aria-hidden", "true");
        label.before(count);
      }
      const more = "+" + model.additionalPeers;
      if (count.textContent !== more) count.textContent = more;
    } else {
      count?.remove();
      count = undefined;
    }
    if (model.color) avatar.style.backgroundColor = model.color;
    else avatar.style.removeProperty("background-color");
    measure();
  }
  return { update, clear };
}

// `openPresence` (#1979) lends the connection the page's live script already has.
export function mountScriptPresence(host, receipt, media, refreshHeaderAccess, openPresence) {
  if (receipt.headerContext?.mode !== "account" || !receipt.actorId || !receipt.membershipVersion) return () => {};
  const doc = host.ownerDocument, win = doc.defaultView;
  const status = createPresenceStatus(host);
  let access = { projectId: receipt.project.projectId, actorId: receipt.actorId,
    role: receipt.headerContext.role, membershipVersion: receipt.membershipVersion,
    admissionGeneration: receipt.admissionGeneration,
    archived: receipt.headerContext.archived,
    csrfToken: receipt.requestHeaders["X-VERA-CSRF"] };
  let lifetime, invalidatedVersion = 0, invalidatedAdmission;
  let suspended = false, disposed = false, denied = false;
  function stop() {
    const previous = lifetime;
    lifetime = undefined;
    previous?.abort();
    status.clear();
  }
  async function start(refresh = false) {
    if (suspended || disposed || denied) return;
    stop();
    const epoch = lifetime = new AbortController();
    const { signal } = epoch;
    const current = () => lifetime === epoch && !signal.aborted && !suspended && !disposed && !denied;
    try {
      if (refresh) {
        const fresh = await readScriptPresenceAccess(access.projectId, access.actorId, fetch, signal);
        if (!current()) return;
        // The ended client's ticket can never be used again. Even a normal
        // bfcache resume must not roll back to an older membership receipt.
        // Archiving a project and bringing it back (Research #286) keep the number. Only the
        // server's own word for that counts: any other answer under an old number is stale.
        const same = !!fresh?.archived === !!access.archived;
        if (!fresh || (same && fresh.membershipVersion <= invalidatedVersion &&
            fresh.admissionGeneration === invalidatedAdmission) ||
            fresh.membershipVersion < access.membershipVersion ||
            (access.admissionGeneration !== undefined && (fresh.admissionGeneration === undefined ||
              BigInt(fresh.admissionGeneration) < BigInt(access.admissionGeneration)))) {
          denied = true;
          stop();
          openPresence?.denied?.();
          receipt.accessEnded?.();
          return;
        }
        await refreshHeaderAccess(fresh, current, signal);
        if (!current()) return;
        access = fresh;
        // Verified as of now. From here the checks above against `access` keep an older receipt out.
        invalidatedVersion = 0;
        invalidatedAdmission = undefined;
      }
      const open = openPresence ?? (await import("/live-authoring.js")).openLiveAuthoring;
      if (!current()) return;
      const binding = await open(access, 0, { signal, onAccessEnded: terminal => {
        if (!current()) return;
        if (terminal) { denied = true; receipt.accessEnded?.(); }
        else { invalidatedVersion = access.membershipVersion; invalidatedAdmission = access.admissionGeneration; }
        stop();
        if (!terminal) void start(true);
      } });
      if (!current()) return;
      // Rows come and go while the script is open (#1979): number them as they are now.
      const readRows = () => {
        const rows = new Map();
        for (const row of doc.querySelectorAll("#next-page-scroller [data-rowband]")) {
          rows.set(row.dataset.rowband, { number: rows.size + 1,
            cards: Array.from(row.querySelectorAll("[data-next-card-slot]"), card => card.dataset.nextCardSlot) });
        }
        return rows;
      };
      const render = () => {
        if (current()) status.update(presenceModel(binding.readPresence(), readRows()));
      };
      binding.subscribe(render);
      media.addEventListener("change", render, { signal });
      render();
      // Account documents here are saved snapshots. Publish selections only,
      // never an editing cursor, even for an Editor or Producer.
      function select(target) {
        if (!current()) return;
        const id = target?.closest?.("[data-rowband]")?.dataset.rowband;
        const card = target?.closest?.("[data-next-card-slot]")?.dataset.nextCardSlot;
        binding.setPresence(!doc.hidden && readRows().has(id) ?
          { selectedRowId: id, ...(card && { selectedCardId: card }) } : {});
      }
      for (const event of ["click", "focusin"]) doc.addEventListener(event, e => select(e.target), { signal });
      doc.addEventListener("focusout", e => select(e.relatedTarget), { signal });
      doc.addEventListener("visibilitychange", () => select(doc.activeElement), { signal });
      win.addEventListener("blur", () => select(null), { signal });
      win.addEventListener("focus", () => select(doc.activeElement), { signal });
      if (doc.hasFocus()) select(doc.activeElement);
    } catch {
      // A missing collaboration service must not take down the saved script.
      if (current()) stop();
    }
  }
  const suspend = () => { suspended = true; stop(); };
  const resume = event => {
    if (!event.persisted || !suspended) return;
    suspended = false;
    void start(true);
  };
  win.addEventListener("pagehide", suspend);
  win.addEventListener("pageshow", resume);
  void start();
  return () => {
    disposed = true;
    win.removeEventListener("pagehide", suspend);
    win.removeEventListener("pageshow", resume);
    stop();
  };
}
