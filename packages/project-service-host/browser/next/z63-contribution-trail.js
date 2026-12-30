// r36 S07 to S11: who changed what, said where it is. A row, card, Stash item or comment
// carries a small tag, and a removed row stands where it was (decision 75). Everything here
// is a note beside the script: nothing is written inside the editable words, which are saved
// from what they show.
const words = text => text.trim().split(/\s+/u).filter(Boolean);
const quoted = text => {
  const own = words(text);
  return own.length ? "“" + own.slice(0, 5).join(" ").replace(/[.,;:]+$/u, "") + (own.length > 5 ? "…" : "") + "”" : "";
};
/** Someone whose name isn't known is named as the header names them, never by a whole ID. */
export const personName = person => person.displayName === person.actorId ? "Member " + person.actorId.slice(0, 8) : person.displayName;
export const contributorName = (projection, actorId) => {
  const person = projection.contributors.find(item => item.actorId === actorId), name = person ? personName(person) : "Someone";
  return actorId === projection.selfActorId ? "You (" + name + ")" : name;
};
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** r36 cxFmt, in the reader's own time: 30 Oct 08:40. */
export function contributionTime(value) {
  const at = new Date(value), two = number => String(number).padStart(2, "0");
  return at.getDate() + " " + months[at.getMonth()] + " " + two(at.getHours()) + ":" + two(at.getMinutes());
}

// A removed card's kind, in r36's own words and colors (KIND_NAME, TYPE_THEME).
const kinds = {
  on_camera: ["On Camera", "camera"], clip: ["Footage", "footage"], image: ["Still Image", "still"], capture: ["Web Capture", "still"],
  graphic: ["Graphic", "graphic"], wall_of_text: ["Wall of text", "still"], unresolved_visual: ["Need to find", "open"],
  intentional_placeholder: ["Placeholder", "open"], undefined: ["Visual not chosen", "open"],
};
const isRow = part => part.collection === "row";
const isCard = part => part.collection === "visual" || part.collection === "overlay";
const isWord = part => part.part.startsWith("word:");
const recordOf = (ref, part) => ref.records.find(record => record.semanticId === part.semanticId &&
  (record.evidence.kind === "comment" ? part.collection === "comment" :
    (record.evidence.after ?? record.evidence.before)?.collection === part.collection));
const rowOf = part => isRow(part) ? part.semanticId : isCard(part) ? part.location?.parentId ?? null : null;
const verb = (part, record) => part.part === "entity" ? "Added" : part.part === "location" ? "Moved" :
  part.collection === "comment" ? { reply: "New reply", edit: "Reply edited", resolve: "Resolved", reopen: "Reopened", reattach: "Moved" }[record.changeKind] ?? "New comment" :
  "Edited";
const rank = { Added: 0, Edited: 1, Moved: 2 };

/** One move puts every row it passed out of order too. Name the rows that went furthest. */
function movedFurthest(ref, part) {
  const distance = record => record?.evidence.kind === "entity" && record.evidence.before && record.evidence.after ?
    record.evidence.before.surface !== record.evidence.after.surface || record.evidence.before.parentId !== record.evidence.after.parentId ?
      Infinity : Math.abs(record.evidence.after.index - record.evidence.before.index) : 0;
  const own = distance(recordOf(ref, part));
  return ref.parts.every(other => other.part !== "location" || other.collection !== part.collection || distance(recordOf(ref, other)) <= own);
}

/** What to draw, from the projection alone. */
export function contributionMarks(projection) {
  const tags = new Map(), former = [], dropped = new Map(), typed = new Set();
  const name = actorId => contributorName(projection, actorId);
  const tag = (kind, id, what, record, ref, priority) => {
    const key = kind + ":" + id, text = what + " by " + name(record.actorId) + " · " + contributionTime(record.occurredAt);
    const prior = tags.get(key);
    if (!prior || priority < prior.priority || priority === prior.priority && record.occurredAt >= prior.at) {
      tags.set(key, { kind, id, text, priority, at: record.occurredAt, reference: ref.referenceId });
    }
  };
  const value = (text, token) => text.value.slice(token.startOffset, token.endOffset);
  // A word still being typed: "ho" became "hol" in the same place.
  const growing = (record, part, word) => {
    const next = record.evidence.afterText?.tokens.find(token => "word:" + token.id === part.part);
    const now = next && value(record.evidence.afterText, next);
    return !!now && (now.startsWith(word) || word.startsWith(now));
  };
  for (const record of [...projection.visibleReferences, ...projection.overwrittenSummaries].flatMap(item => item.records)) {
    if (record.evidence.kind !== "entity" || !record.evidence.afterText) continue;
    const { beforeText, afterText } = record.evidence;
    const before = new Set((beforeText?.tokens ?? []).map(token => token.id + " " + value(beforeText, token)));
    for (const token of afterText.tokens) {
      if (!before.has(token.id + " " + value(afterText, token))) typed.add(JSON.stringify([record.actorId, record.semanticId, "word:" + token.id, value(afterText, token)]));
    }
  }
  const inOrder = [...projection.visibleReferences].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  for (const ref of inOrder) {
    for (const part of ref.parts) {
      const record = recordOf(ref, part);
      if (!record) continue;
      if (part.state === "removed" && record.evidence.kind === "entity") {
        const { before, beforeText } = record.evidence;
        if (isRow(part) && part.part === "entity" && before?.surface === "script") {
          const card = ref.records.find(item => item.evidence.beforeKind && item.evidence.before?.parentId === part.semanticId);
          former.push({ id: part.semanticId, index: before.index, place: part.former ?? null, text: beforeText?.value ?? "", kind: kinds[card?.evidence.beforeKind] ?? null,
            by: name(record.actorId) + " · " + contributionTime(record.occurredAt), who: name(record.actorId), reference: ref.referenceId });
        } else if (isRow(part) && isWord(part) && part.interval && beforeText) {
          // Half-typed words replaced as their writer went on typing were never part of the script.
          const word = beforeText.value.slice(part.interval.startOffset, part.interval.endOffset);
          if (growing(record, part, word) || typed.has(JSON.stringify([record.actorId, part.semanticId, part.part, word]))) continue;
          const row = dropped.get(part.semanticId) ?? [];
          dropped.set(part.semanticId, row);
          const last = row.at(-1);
          if (last?.record === record && !beforeText.value.slice(last.end, part.interval.startOffset).trim()) {
            last.end = part.interval.endOffset;
          } else {
            row.push({ record, start: part.interval.startOffset, end: part.interval.endOffset, reference: ref.referenceId });
          }
        }
        continue;
      }
      if (part.state !== "current") continue;
      if (part.part === "location" && !movedFurthest(ref, part)) continue;
      const what = verb(part, record), priority = rank[what] ?? 0;
      if (part.collection === "comment") { tag("comment", part.semanticId, what, record, ref, 0); continue; }
      if (part.location?.surface === "stash") { tag("stash", part.semanticId, what, record, ref, priority); continue; }
      if (isRow(part)) tag("row", part.semanticId, what, record, ref, priority);
      else if (isCard(part)) {
        tag("card", part.semanticId, what, record, ref, priority);
        if (part.location?.parentId) tag("row", part.location.parentId, "Visual " + what.toLowerCase(), record, ref, 10 + priority);
      }
    }
  }
  // Several can stand after one row. Draw them in the order they stood.
  former.sort((a, b) => (a.place?.order ?? 0) - (b.place?.order ?? 0));
  return { tags: [...tags.values()], former, dropped: [...dropped].flatMap(([id, items]) => items.map(({ record, start, end, reference }) => ({
    id, reference, text: record.evidence.beforeText.value.slice(start, end), by: name(record.actorId) + " · " + contributionTime(record.occurredAt), who: name(record.actorId) }))) };
}

export function mountContributionTrail({ frame, locateTarget, changed = () => {} }) {
  const doc = frame.ownerDocument, drawn = new Map();
  const script = () => frame.querySelector("#z20-script");
  const rows = () => [...script()?.children ?? []].filter(node => node.hasAttribute("data-z20-block"));
  const bands = () => rows().filter(node => node.hasAttribute("data-rowband"));
  const own = (root, attr, id) => [...root?.querySelectorAll("[" + attr + "]") ?? []].filter(node => node.getAttribute(attr) === id);
  const element = (tag, className, text = "") => {
    const node = doc.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };
  let marks = null;

  function hostOf(tag) {
    if (tag.kind === "row") return own(script(), "data-rowstrip", tag.id)[0];
    if (tag.kind === "card") return locateTarget("script", tag.id, { collection: "visual", part: "entity", semanticId: tag.id, location: { parentId: rowOfCard(tag.id) } });
    const side = frame.querySelector("#next-side-panel");
    if (tag.kind === "comment") return own(side, "data-cmt-item", tag.id)[0];
    const item = own(side, "data-sitem", tag.id)[0] ?? own(side, "data-z44-research-id", tag.id)[0];
    return item && (own(item, "data-sbox", tag.id)[0] ?? item);
  }
  const cards = ["data-z32-occurrence", "data-z31-placement", "data-z30-comment-slot", "data-z33-card"];
  const rowOfCard = id => bands().find(row => cards.some(attr => own(row, attr, id).length))?.getAttribute("data-z20-block") ?? null;

  function formerNode(item) {
    const node = element("div", "contribution-former");
    node.dataset.cxformer = item.id;
    node.inert = true;
    node.setAttribute("role", "note");
    node.setAttribute("aria-label", "Removed row, by " + item.who + ": " + item.text);
    const head = element("div", "contribution-former__head");
    head.append(element("span", "", "REMOVED · 1 ROW"), element("span", "contribution-former__by", item.by));
    const body = element("div", "contribution-former__body");
    body.append(element("span", "contribution-former__text", item.text || "No words"));
    if (item.kind) {
      const chip = element("span", "contribution-former__visual", item.kind[0]);
      chip.dataset.kind = item.kind[1];
      body.append(chip);
    }
    node.append(head, body);
    return node;
  }
  function wanted() {
    const list = [];
    if (!marks || !script()) return list;
    for (const tag of marks.tags) {
      const host = hostOf(tag);
      if (!host) continue;
      list.push({ key: tag.kind + ":" + tag.id, host, first: tag.kind !== "comment", sig: tag.text, reference: tag.reference, make() {
        const node = element("span", "contribution-tag", tag.text);
        node.title = tag.text;
        node.dataset["cx" + { row: "row", card: "card", stash: "st", comment: "disc" }[tag.kind]] = tag.id;
        return node;
      } });
    }
    const all = bands();
    for (const item of marks.former) {
      if (!all.length) break;
      // It stands after the row it followed. The first row stood above them all.
      const blocks = rows(), followed = item.place?.after ? blocks.findIndex(node => node.getAttribute("data-z20-block") === item.place.after) : -1;
      const end = item.place?.after === null ? 0 : followed < 0 ? item.index : followed + 1;
      const at = blocks.slice(0, end).reverse().find(node => node.hasAttribute("data-rowband"));
      list.push({ key: "former:" + item.id, host: at ?? all[0], sig: JSON.stringify([item, !at]), reference: item.reference, make() {
        const node = formerNode(item);
        node.classList.toggle("contribution-former--first", !at);
        return node;
      } });
    }
    for (const [index, item] of marks.dropped.entries()) {
      const host = own(script(), "data-leftcell", item.id)[0];
      if (host) list.push({ key: "dropped:" + index, host, sig: JSON.stringify(item), reference: item.reference, make() {
        const node = element("p", "contribution-dropped");
        node.dataset.cxdel = item.id;
        node.setAttribute("role", "note");
        node.setAttribute("aria-label", "Removed by " + item.who + ": " + item.text);
        node.append(element("del", "", item.text), element("span", "", item.by));
        return node;
      } });
    }
    return list;
  }

  function refresh() {
    let moved = false;
    const next = new Map(wanted().map(item => [item.key, item]));
    for (const [key, old] of drawn) {
      const item = next.get(key);
      if (item?.host === old.host && item.sig === old.sig && old.node.parentNode === old.host) { old.reference = item.reference; next.delete(key); continue; }
      old.node.remove(); drawn.delete(key); moved = true;
    }
    for (const item of next.values()) {
      const node = item.make();
      node.setAttribute("data-cx-note", "");
      if (item.first) item.host.prepend(node); else item.host.append(node);
      drawn.set(item.key, { node, host: item.host, sig: item.sig, reference: item.reference });
      moved = true;
    }
    if (moved) changed();
  }
  return {
    refresh,
    /** null draws nothing. */
    update(projection) { marks = projection && contributionMarks(projection); refresh(); },
    /** The notes that are part of the script, in page order, each with its change. */
    inScript: () => [...drawn.values()].filter(({ node }) => script()?.contains(node) && !node.dataset.cxcard)
      .sort((a, b) => a.node.compareDocumentPosition(b.node) & 4 ? -1 : 1),
    noteOf: reference => [...drawn.values()].find(item => item.reference === reference)?.node ?? null,
    dispose() { marks = null; refresh(); },
  };
}

/** Is this DOM change only our own notes coming and going? */
export const onlyNotes = record => record.type === "childList" && [...record.addedNodes, ...record.removedNodes].every(node => node.nodeType === 1 && node.hasAttribute("data-cx-note"));

/** r36 cxDest: where the change is, in words. */
export function contributionPlace(ref, rowText) {
  const part = ref.parts.find(item => item.state === "current") ?? ref.parts[0];
  if (!part) return "";
  if (part.collection === "comment") return "In Comments";
  const record = recordOf(ref, part), before = record?.evidence.before;
  if (part.state === "removed" && part.part === "entity") {
    return before?.surface === "stash" ? "Removed from Stash" : isRow(part) ? "In script · former row" : "In script · removed visual";
  }
  if (part.state === "unknown") return "Its place isn’t known";
  if ((part.location ?? before)?.surface === "stash") return "In Stash";
  const row = rowOf(part), text = row && rowText(row);
  return text ? "In script · " + quoted(text) : "In script";
}

/** r36 cxTrail: down the script, then Stash, then Comments. */
export function contributionOrder(ref, rowIndex) {
  const part = ref.parts.find(item => item.state === "current") ?? ref.parts[0];
  if (!part) return Infinity;
  if (part.collection === "comment") return 2e6;
  const record = recordOf(ref, part), at = part.location ?? record?.evidence.before;
  if (at?.surface === "stash") return 1e6;
  if (part.state === "removed" && isRow(part) && part.part === "entity") {
    // Between the row it followed and the next one.
    const { after, order } = part.former ?? {}, followed = after ? rowIndex(after) : -1;
    return after === null || followed >= 0 ? followed + 0.5 + order / 1e5 : (at?.index ?? 0) - 0.5;
  }
  const row = rowOf(part), index = row ? rowIndex(row) : -1;
  return index < 0 ? 5e5 : index;
}

/** r36 decision 71. Only what the reader's own later edit is proven to have replaced. */
export function replacedLine(projection, actorId, rowText) {
  const lost = projection.overwrittenSummaries.filter(item => item.actorId === actorId && item.replacedBySelf);
  if (!lost.length) return "";
  const row = lost.flatMap(item => item.records).find(record => record.evidence.after?.collection === "row");
  const text = row && quoted(rowText(row.semanticId) ?? "");
  return "Your later edit" + (lost.length === 1 ? " replaced 1 unreviewed change" : "s replaced " + lost.length + " unreviewed changes") +
    " by " + contributorName(projection, actorId) + (text ? " in " + text : "") + ".";
}
