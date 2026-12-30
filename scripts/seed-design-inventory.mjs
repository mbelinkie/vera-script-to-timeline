// DF-03 (#1111): the inventory check. Compares the seeded app with the design, item by
// item, as DESIGN-FIDELITY-PLAN.md 8.1 lists it. Reads the saved document through the
// app, the Library through Research, and the rendered page in the app itself.

const spoken = (row) => (row.tokens ?? []).filter((token) => token.spoken !== false).length;

// The known difference in card counts (named in the PR): s11's return to On Camera.
const RETURN_SLOT = "s11's return to On Camera is a return slot in the app, not a third card";

/** The cards one saved row shows: its pictures (On Camera included) and its overlays. */
export function rowCards(block) {
  if (block.type === "visual_only") return [block.payload, ...(block.additionalVisuals ?? []).map((item) => item.payload ?? item)];
  if (block.type !== "narration") return [];
  const slots = block.primaryVisualSequence.slots.filter((slot) => slot.kind === "content").map((slot) => slot.payload);
  return [...slots, ...block.overlayEvents.map((event) => event.payload)];
}

function cardKind(payload) {
  if (payload.kind === "on_camera") return "oc";
  if (payload.pictureKind === "clip" || payload.researchClip) return "clip";
  // A footage row whose Research clip has no Timeline media yet (the fixtures have no video files).
  if (/Research clip lacks/u.test(payload.source?.description ?? "")) return "clip (no media)";
  if (payload.pictureKind === "image") return "still";
  if (payload.pictureKind === "graphic") return "graphic";
  // A Still Image with no picture chosen yet (#1131) is still a Still Image card.
  if (payload.source?.wantedPictureKind === "image") return "still";
  if (payload.pictureKind === "unresolved_visual") return "need to find";
  return payload.pictureKind ?? payload.kind;
}

// The design names no role for its four people; all of them edit the script (the
// contributions), so each joins as an editor, the role the signed-in writer has too.
export const MEMBER_ROLE = "editor";

/** Distinct source videos among Research's clip items. Every Library item, clips included,
 * carries a sourceId (packages/contracts/src/research-library-records.ts), and Research keeps
 * one source per logged video. A clip without one breaks that contract, so it fails here. */
export function sourceVideos(clipItems) {
  for (const item of clipItems) {
    if (typeof item?.sourceId !== "string" || !item.sourceId) {
      throw new Error(`Research clip item ${item?.id} has no sourceId; the Library contract requires one on every item.`);
    }
  }
  return new Set(clipItems.map((item) => item.sourceId.toLowerCase())).size;
}

/** Design and app side by side; `status` is match, differs or missing. */
export async function inventory({ seed, document, research, page, comments, members, timed, rowKeys, audioVisualOnly = false }) {
  const lines = [];
  const check = (item, design, app, note = "") => {
    const same = JSON.stringify(design) === JSON.stringify(app);
    lines.push({ item, design, app, status: app === null || app === undefined ? "missing" : same ? "match" : "differs", note });
  };
  const blocks = document.activeDraft.blocks;
  const rows = blocks.filter((block) => block.type !== "section" && block.state !== "deleted");
  const designRows = seed.script.rows;
  check("Script title", seed.script.title, document.title);
  check("Sections", seed.script.sections.map((section) => section.title),
    blocks.filter((block) => block.type === "section").map((block) => block.title));
  check("Rows", designRows.length, rows.length);
  check("Spoken words", seed.script.spokenWords, rows.reduce((total, row) => total + spoken(row), 0));
  check("Words per row", designRows.map((row) => row.words ? row.words.split(/\s+/u).filter(Boolean).length : 0),
    rows.map((row) => row.tokens?.length ?? 0));
  check("Visual cards", seed.script.rendered.cards, rows.reduce((total, row) => total + rowCards(row).length, 0), RETURN_SLOT);
  check("Cards per row, by kind", designRows.map((row) => row.visuals.map((visual) => visual.kind).join(" ")),
    rows.map((row) => rowCards(row).map(cardKind).join(" ")), RETURN_SLOT);
  check("Row 1 On Camera framing", "tight", rows[0]?.primaryVisualSequence?.slots?.[0]?.payload?.framing ?? "wide");
  check("Footage-only rows", 5, rows.filter((row) => row.type === "visual_only" && row.payload.pictureKind === "clip").length,
    "Stand-in footage (DF-82 brings the Producer's files), bound through the research-media worker");
  // fpr1-fpr3 use the same clip at different in and out points. The app keeps each use inside
  // the clip's logged interval, which these go past, so each row keeps the whole logged clip.
  const keyOf = Object.fromEntries((rowKeys ?? []).map(([key, id]) => [id, key]));
  const seconds = (frames) => Math.round(frames * 1001 / 24_000 * 10) / 10;
  const ranged = designRows.filter((row) => row.visuals[0]?.media && row.id.startsWith("fpr"));
  check("Footage row source ranges (fpr1-fpr3)", ranged.map((row) => [row.visuals[0].media.in, row.visuals[0].media.out]),
    rowKeys ? ranged.map((row) => {
      const range = rows.find((block) => keyOf[block.id] === row.id)?.visualOnlyTiming?.selectedSourceRange;
      return range ? [seconds(range.startFrame), seconds(range.startFrame + range.durationFrames)] : null;
    }) : null, "The design's in and out points go past the clip's logged 2-6.8 s; the app keeps a use inside it");
  // The design draws "Blank slate sign" as a Still Image with no picture chosen.
  const blank = rows.flatMap(rowCards).find((payload) => payload.source?.description === "Blank slate sign");
  check("Picture-less Still Image (Blank slate sign)", "still, no picture",
    blank ? `${cardKind(blank)}, ${blank.pictureKind === "unresolved_visual" ? "no picture" : "picture"}` : null);
  // Read the saved document: s07's text must not be on any active row (it was written, then deleted).
  const s07Text = String(seed.script.notShown.s07.words).replace(/\*\*/gu, "");
  check("s07 deleted (Dana)", "absent", rows.some((row) => row.text === s07Text) ? "present" : "absent");
  check("Lower third on c3", 1, rows.flatMap((row) => row.overlayEvents ?? []).filter((event) => event.lowerThird).length,
    "The app's one lower third is the EV24 template");
  // Plan 8.1: one music bed, across rows s16-s18 (the design's bedRows), on Harbor Tide Bed.
  const beds = (document.rowAudioSpans ?? []).filter((span) => (span.role ?? "music") === "music");
  const bedRows = seed.script.music.bedRows;
  check("Music beds", audioVisualOnly ? 2 : 1, beds.length || null, "Stand-in tone tracks (DF-82 brings the Producer's music)");
  check("Music bed rows and track", [bedRows[0], bedRows.at(-1), seed.script.music.cues.M1.title],
    beds[0] ? [keyOf[beds[0].startRowId], keyOf[beds[0].timing?.timelineOut?.blockId ?? beds[0].endRowId],
      beds[0].source?.researchSelection?.title] : null,
    "The 2.5 s trim and 2 s fade need prepared timeline inputs (a build), which the test host has not");
  if (audioVisualOnly) {
    const second = beds.find(bed => bed.source?.researchSelection?.title === "Pier Morning Strings");
    check("Visual-only music bed rows and track", ["s02", "s03", "Pier Morning Strings"],
      second ? [keyOf[second.timing?.timelineIn?.blockId], keyOf[second.timing?.timelineOut?.blockId],
        second.source.researchSelection.title] : null);
  }
  if (research) {
    check("Library clips", seed.library.footage.length, research.clips);
    check("Library source videos", 9, research.videos);
    check("Library quotes", seed.library.quotes.length, research.quotes);
    check("Library stills", seed.stills.length, research.stills);
  }
  const outline = document.stashOutline ?? [];
  const stashRows = (document.stash ?? []).flatMap((bundle) => bundle.rows);
  const attached = stashRows.filter((row) => row.attachedFootage).length;
  check("Stash sections", seed.stash.sections.map((section) => section.title), (document.stashSections ?? []).map((section) => section.title));
  // "8 items: 5 notes and 3 clips": two clip cards and the clip attached to note sn2.
  check("Stash items (notes + clips)", [5, 3], [outline.filter((entry) => entry.kind === "note").length,
    outline.filter((entry) => entry.kind === "clip").length + attached]);
  check("Stash notes done", 1, stashRows.filter((row) => row.stashChecklist?.completed).length);
  check("Stash nesting (child notes and clips)", seed.stash.items.filter((item) => item.par).length,
    outline.filter((entry) => entry.parentRowId).length);
  if (comments) {
    const open = (thread) => !thread.resolved && thread.state !== "resolved" && thread.status !== "resolved";
    check("Comment threads (open, resolved)", [8, 2], [comments.threads.filter(open).length, comments.threads.filter((thread) => !open(thread)).length]);
    check("Comment anchors", seed.comments.threads.map((thread) => ({ text: "text", card: "card", gap: "between_blocks", row: "block" })[thread.kind]),
      comments.threads.map((thread) => thread.attachment?.anchor?.kind ?? thread.anchor?.kind));
    check("Comment messages", seed.comments.threads.reduce((total, thread) => total + thread.msgs.filter((item) => !item.sys).length, 0),
      comments.threads.reduce((total, thread) => total + (thread.messages?.length ?? 0), 0));
  } else check("Comment threads", seed.comments.threads.length, null, "Comments layer not seeded");
  check("People (members)", 4, members ? members.length : null, "Plus the signed-in owner");
  // Members are actor ids with a role; each name comes from the host account made for that person.
  const person = (name, role) => `${name}: ${role}`;
  check("People (names and roles)", Object.values(seed.people.members).map((name) => person(name, MEMBER_ROLE)).sort(),
    members ? members.map((member) => person(member.name, member.role)).sort() : null);
  if (timed) {
    // Every design contribution, found in the app's History (revision author and time) or,
    // for the comment reply, in the thread's own history (comment times are not served).
    const iso = (local) => new Date(`${local.length === 16 ? `${local}:00` : local}${local.endsWith("Z") ? "" : "Z"}`).toISOString();
    const found = (event) => {
      const actorId = timed.actors[event.who];
      if (event.kind === "reply") {
        return (comments?.threads ?? []).some((thread) => thread.history?.some((entry) => entry.kind === "reply" && entry.actorId === actorId));
      }
      return timed.revisions.some((revision) => revision.actorId === actorId && revision.createdAt === iso(event.at));
    };
    const events = seed.contributions.events;
    check("Contributions: author, time, kind", events.map((event) => `${event.who} ${iso(event.at)} ${event.label}`),
      events.filter(found).map((event) => `${event.who} ${iso(event.at)} ${event.label}`));
    // The design's review is Mira's (key …-mira): what others changed after her last visit.
    const lastVisit = iso(seed.contributions.lastVisit);
    const since = (event) => iso(event.at) > lastVisit && event.who !== "mira";
    check("Contributions since Mira's last visit", 6, events.filter((event) => since(event) && found(event)).length);
    check("Baseline revisions before every contribution", true,
      timed.revisions.filter((revision) => !Object.values(timed.actors).includes(revision.actorId))
        .every((revision) => revision.createdAt === timed.baseline || revision.createdAt > iso(events.at(-1).at)));
  } else check("Contributions (timed path F11)", 6, null, "Run with --timed");
  if (page) {
    check("Rendered rows", designRows.length, await page.locator("#next-page-scroller [data-rowband]").count());
    // A return to On Camera is drawn as a small "resumes" piece, not another card.
    const rendered = await page.locator("#next-page-scroller [data-rowband]").evaluateAll((rows) => rows.map((row) =>
      row.querySelectorAll("[data-next-card-slot]:not([data-z35-return])").length));
    check("Rendered cards", seed.script.rendered.cards, rendered.reduce((total, count) => total + count, 0), RETURN_SLOT);
    check("Rendered cards per row", designRows.map((row) => row.visuals.length), rendered, RETURN_SLOT);
    check("Rendered section headings", seed.script.sections.length, await page.locator("#next-page-scroller [data-sechead]").count());
  }
  return lines;
}

export function inventoryMarkdown(lines) {
  const cell = (value) => (typeof value === "string" ? value : JSON.stringify(value) ?? "—").replace(/\|/gu, "\\|").slice(0, 160);
  return ["| Item | Design | App | Status | Note |", "| --- | --- | --- | --- | --- |",
    ...lines.map((line) => `| ${line.item} | ${cell(line.design)} | ${cell(line.app)} | ${line.status} | ${line.note} |`)].join("\n");
}
