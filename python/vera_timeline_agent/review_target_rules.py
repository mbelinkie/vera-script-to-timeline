"""Inbound Resolve review and #137 design comparisons.

Production callers supply verified #102 inputs. The scenario runner also
exercises outbound prototypes and can supply review history and future facts.
Rule numbers (T1, T2 ...) match the TL#1403 target-rules write-up.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Iterable, Mapping, Sequence
from typing import Any

from .review_gap_row import GAP_ROW_CONFLICT, _wordless, gap_row_state
from .review_narration import (
    UNVERIFIED_AUDIO,
    narration_changes,
    still_playing,
    unexplained_speech,
)
from .review_presenter import PRESENTER_UNCLEAR, on_camera, presenter_visibility
from .review_transitions import (
    KEEP_OR_DEFER,
    NEIGHBOR_UNPROVED,
    beside_resolve_transitions,
    boundary_id,
    inbound_transition_cards,
    outbound_transition_cards,
    resolve_transitions,
    root_track,
    script_transition_changes,
    unproved_neighbors,
)
from .row_order import RESOLVE_FIRST as RESOLVE_FIRST
from .row_order import _runs as _runs
from .row_order import _stable_order as _stable_order

Json = dict[str, Any]

KEEP = "Keep current script"
DECIDE = ["Accept Resolve", KEEP, "Defer"]
COMBINE = ["Accept Resolve", "Keep current script", "Combine both changes", "Defer"]
IMAGE_PREFIXES = ("still-", "gfx-", "ph-")
CROSS_HEADING = "One script visual cannot cross a section heading."
OFFLINE = "Media for this change is offline."
UNREADABLE_CLIP = "Resolve did not fully report a clip in this row."
DRAG_UNCLEAR = (
    "A clip was dragged out of its row, and VERA can't tell which row it belongs "
    "to now."
)
TURNED_OFF = (
    "A clip in this row is turned off in Resolve. Turn it on or delete it there, "
    "then review again."
)
ENABLED_UNREAD = (
    "This read of Resolve doesn't say which clips are turned off. Read Resolve "
    "again to accept its changes."
)
CLIP_IN_GAP = (
    "A clip in this row lies in a gap between words, and a script can't hold that "
    "gap. Close the gap in Resolve, then review again."
)
MERGE_MOVED = (
    "A new visual joins rows that were also moved in Resolve. Accepting both at "
    "once is not supported yet."
)
RESTORE_DUPLICATE = (
    "This row or some of its words already exist elsewhere in the script. "
    "Accepting Resolve would bring them back a second time."
)
UNBOUNDED = (
    "VERA can't bound the conflict. Review the affected Resolve changes before "
    "reconciling the script."
)


# --------------------------------------------------------------------------
# Shared helpers


def _blocks(document: Mapping[str, Any]) -> list[Json]:
    blocks: list[Json] = document["activeDraft"]["blocks"]
    return blocks


def _row_ids(document: Mapping[str, Any]) -> list[str]:
    return [b["id"] for b in _blocks(document) if b["type"] != "section"]


def _section_of(document: Mapping[str, Any]) -> dict[str, str | None]:
    """Each row's section heading id."""
    current: str | None = None
    out: dict[str, str | None] = {}
    for block in _blocks(document):
        if block["type"] == "section":
            current = block["id"]
        else:
            out[block["id"]] = current
    return out


def _trades(
    lost: Mapping[str, set[str]], gained: Mapping[str, set[str]], order: Sequence[str]
) -> list[list[str]]:
    """T13: two rows that each took a clip the other gave up are one change (C13)."""
    return [
        [a, b]
        for i, a in enumerate(order)
        for b in order[i + 1 :]
        if (to_b := lost.get(a, set()) & gained.get(b, set()))
        and (to_a := lost.get(b, set()) & gained.get(a, set()))
        # The same media on both sides is not an exchange.
        and to_a != to_b
    ]


# --------------------------------------------------------------------------
# Script side: what the script changed since the last agreed version


def _is_bed(event: Mapping[str, Any]) -> bool:
    """A placed sound (A5-A8), which can span rows and never sets a row's length."""
    return bool(
        event["kind"] in {"music", "row_audio"}
        or (event["kind"] == "resolve_clip" and event["trackRole"] == "music")
    )


def _events_by_row(manifest: Mapping[str, Any]) -> dict[str, list[Json]]:
    out: dict[str, list[Json]] = {}
    for event in manifest["events"]:
        if event["kind"] != "script_marker" and not _is_bed(event):
            out.setdefault(event["provenance"].get("blockId"), []).append(event)
    return out


def _row_shape(events: Sequence[Mapping[str, Any]]) -> dict[str, tuple[Any, ...]]:
    """Each clip relative to its row start, so a ripple leaves the shape alone."""
    if not events:
        return {}
    start = min(e["recordRange"]["startFrame"] for e in events)
    return {
        e["eventId"]: (
            e["kind"],
            e["trackId"],
            e["recordRange"]["startFrame"] - start,
            e["recordRange"]["endFrame"] - e["recordRange"]["startFrame"],
            # Placeholders have no source range.
            (e.get("sourceRange") or {}).get("startFrame"),
            (e.get("sourceRange") or {}).get("endFrame"),
            e.get("resolveClip"),
            e["provenance"].get("deliveredSourceHash"),
            repr(e.get("pictureTreatment")),
            repr(e.get("youtubePageComposite")),
            repr(e.get("pageSpotlight")),
        )
        for e in events
    }


def _music_shape(
    manifest: Mapping[str, Any], row_starts: Mapping[str, int]
) -> dict[str, tuple[Any, ...]]:
    """T6: a music bed is described by its rows, offset, gain and length rule."""
    out: dict[str, tuple[Any, ...]] = {}
    for e in manifest["events"]:
        if not _is_bed(e):
            continue
        if e["kind"] == "resolve_clip":
            out[e["eventId"]] = (e["provenance"]["blockId"], e["resolveClip"])
            continue
        music = e["music"]
        start, end = e["recordRange"]["startFrame"], e["recordRange"]["endFrame"]
        fills = end == music["requestedEndFrame"]
        out[e["eventId"]] = (
            music["startRowId"],
            music["endRowId"],
            music["gainDb"],
            start - row_starts.get(music["startRowId"], start),
            "fill" if fills else end - start,
            e["provenance"]["deliveredSourceHash"],
        )
    return out


def _row_starts(manifest: Mapping[str, Any]) -> dict[str, int]:
    return {
        row: min(e["recordRange"]["startFrame"] for e in events)
        for row, events in _events_by_row(manifest).items()
    }


def _sources(events: Sequence[Mapping[str, Any]]) -> set[str]:
    """The media a row's own clips show. A prepared file is cut per use."""
    return {
        str(source)
        for e in events
        if e["kind"] != "narration"
        and (
            source := e["provenance"].get("originalSourceHash")
            or e["provenance"].get("sourceId")
            or (e.get("resolveClip") or {}).get("mediaId")
        )
    }


def _plain_words(text: str | None) -> list[str]:
    """The words alone, so a changed capital or full stop doesn't hide a move."""
    marks = ".,;:!?\"'()\u201c\u201d\u2018\u2019\u2026\u2013\u2014-"
    words = (w.strip(marks) for w in (text or "").lower().split())
    return [w for w in words if w]


def _lost_and_gained(old: Sequence[str], new: Sequence[str]) -> list[set[str]]:
    """The words that left their place and the words put in, reading both in order.

    A word that stays put is neither, even if another like it arrives. The app's
    ``lostAndGained`` walks the same way, so both make the same choice on a tie.
    """
    kept = [[0] * (len(new) + 1) for _ in range(len(old) + 1)]
    for i in reversed(range(len(old))):
        for j in reversed(range(len(new))):
            kept[i][j] = (
                kept[i + 1][j + 1] + 1
                if old[i] == new[j]
                else max(kept[i + 1][j], kept[i][j + 1])
            )
    i = j = 0
    lost, gained = set(), set()
    while i < len(old) and j < len(new):
        if old[i] == new[j]:
            i, j = i + 1, j + 1
        elif kept[i + 1][j] >= kept[i][j + 1]:
            lost.add(old[i])
            i += 1
        else:
            gained.add(new[j])
            j += 1
    return [lost | {*old[i:]}, gained | {*new[j:]}]


def _shared_words(
    before: Sequence[str],
    after: Sequence[str],
    old: Mapping[str, str | None],
    new: Mapping[str, str | None],
) -> list[tuple[str, str]]:
    """Rows one script edit moved words between: a join or a split, whole or part.

    Rows beside each other are linked by any word that left one and was put in the
    other, even if another like it took its place.
    Single words turn up anywhere, so rows further apart need three in a row.
    """
    rows = [*before, *(r for r in after if r not in before)]
    was = {r: _plain_words(old.get(r)) if r in before else [] for r in rows}
    now = {r: _plain_words(new.get(r)) if r in after else [] for r in rows}

    def runs(words: Sequence[str]) -> set[tuple[str, ...]]:
        return {tuple(words[i : i + 3]) for i in range(len(words) - 2)}

    beside: set[tuple[str, str]] = set()
    for order, other in ((before, after), (after, before)):
        for row in order:
            kept = [r for r in order if r == row or r in other]
            at = kept.index(row)
            near = [*kept[max(0, at - 1) : at], *kept[at + 1 : at + 2]]
            beside |= {pair for r in near for pair in ((row, r), (r, row))}
    changed = [r for r in rows if was[r] != now[r]]
    moved = {r: _lost_and_gained(was[r], now[r]) for r in changed}
    lost_runs = {r: runs(was[r]) - runs(now[r]) for r in changed}
    gained_runs = {r: runs(now[r]) - runs(was[r]) for r in changed}
    return [
        (a, b)
        for a in changed
        for b in changed
        if a != b
        and (
            lost_runs[a] & gained_runs[b]
            or ((a, b) in beside and moved[a][0] & moved[b][1])
        )
    ]


def script_changes(fixture: Mapping[str, Any]) -> Json:
    """The script's own edits, row by row (T1-T7)."""
    b_doc, c_doc = fixture["baselineDocument"], fixture["currentDocument"]
    b_man, c_man = fixture["baselineManifest"], fixture["currentManifest"]
    b_rows, c_rows = _row_ids(b_doc), _row_ids(c_doc)
    b_text = {b["id"]: b.get("text") for b in _blocks(b_doc)}
    c_text = {b["id"]: b.get("text") for b in _blocks(c_doc)}
    b_events, c_events = _events_by_row(b_man), _events_by_row(c_man)

    added = [r for r in c_rows if r not in b_rows]
    removed = [r for r in b_rows if r not in c_rows]
    moved = _stable_order(b_rows, c_rows)
    changed: dict[str, set[str]] = {}
    for row in b_rows:
        if row in removed:
            continue
        before, after = (
            _row_shape(b_events.get(row, [])),
            _row_shape(c_events.get(row, [])),
        )
        touched = {
            e for e in before.keys() | after.keys() if before.get(e) != after.get(e)
        }
        if b_text.get(row) != c_text.get(row):
            touched.add(f"{row}:text")
        if touched:
            changed[row] = touched

    used = {r: _sources(b_events.get(r, [])) for r in changed}
    uses = {r: _sources(c_events.get(r, [])) for r in changed}
    trades = _trades(
        {r: used[r] - uses[r] for r in changed},
        {r: uses[r] - used[r] for r in changed},
        [r for r in b_rows if r in changed],
    )

    # T5: a removed row whose words now sit in the row before it was merged.
    merged: dict[str, str] = {}
    for row in removed:
        index = b_rows.index(row)
        words = b_text.get(row) or ""
        for neighbour in b_rows[max(0, index - 1) : index]:
            if words and words in (c_text.get(neighbour) or ""):
                merged[row] = neighbour

    b_music = _music_shape(b_man, _row_starts(b_man))
    c_music = _music_shape(c_man, _row_starts(c_man))
    music: dict[str, str] = {}
    for bed in b_music.keys() | c_music.keys():
        if b_music.get(bed) != c_music.get(bed):
            owner = (b_music.get(bed) or c_music[bed])[0]
            music[bed] = owner

    # T8: section headings are markers with their own cards.
    def headings(doc: Mapping[str, Any]) -> dict[str, tuple[str, str | None]]:
        out: dict[str, tuple[str, str | None]] = {}
        following: str | None = None
        for block in reversed(_blocks(doc)):
            if block["type"] == "section":
                out[block["id"]] = (block.get("title", ""), following)
            else:
                following = block["id"]
        return out

    b_head, c_head = headings(b_doc), headings(c_doc)
    markers = sorted(
        s for s in b_head.keys() | c_head.keys() if b_head.get(s) != c_head.get(s)
    )
    return {
        "added": added,
        "removed": removed,
        "merged": merged,
        "shared": _shared_words(b_rows, c_rows, b_text, c_text),
        "moved": sorted(moved, key=c_rows.index),
        "changed": changed,
        "trades": trades,
        "music": music,
        "markers": markers,
        "baselineRows": b_rows,
        "currentRows": c_rows,
    }


def _unsafe_restorations(
    fixture: Mapping[str, Any], changes: Mapping[str, Any]
) -> set[str]:
    """Removed rows that are still owned by the active draft or Stash."""
    current = fixture["currentDocument"]
    saved_rows = [row for bundle in current.get("stash", []) for row in bundle["rows"]]
    saved_ids = {row["id"] for row in saved_rows}
    live_tokens = {
        token["id"]
        for row in [*_blocks(current), *saved_rows]
        for token in row.get("tokens", [])
        if token.get("id")
    }
    # Use T5 only when the removed row has no word identities. Repeated
    # independently authored text is not evidence of shared ownership.
    unsafe: set[str] = set()
    removed = set(changes["removed"])
    for row in _blocks(fixture["baselineDocument"]):
        if row["id"] not in removed:
            continue
        token_ids = {token["id"] for token in row.get("tokens", []) if token.get("id")}
        if (
            row["id"] in saved_ids
            or token_ids.intersection(live_tokens)
            or (not token_ids and row["id"] in changes["merged"])
        ):
            unsafe.add(row["id"])
    return unsafe


def _script_rows(changes: Mapping[str, Any]) -> dict[str, set[str]]:
    """Row -> what the script touched there (event ids, or a whole-row edit)."""
    out: dict[str, set[str]] = {r: set(t) for r, t in changes["changed"].items()}
    for row in changes["added"] + changes["removed"] + changes["moved"]:
        out.setdefault(row, set()).add(f"{row}:row")
    for bed, owner in changes["music"].items():
        out.setdefault(owner, set()).add(bed)
    return out


# --------------------------------------------------------------------------
# Resolve side: what the editor changed since the last agreed version


def _kinds(manifest: Mapping[str, Any]) -> dict[str, str]:
    return {
        e["eventId"]: "music" if _is_bed(e) else e["kind"] for e in manifest["events"]
    }


def resolve_changes(fixture: Mapping[str, Any], future: Mapping[str, Any]) -> Json:
    """The editor's edits, with ripple consequences removed (T1-T3, T9-T12)."""
    # The saved map lists rows by id; the timeline order is by start frame.
    saved = sorted(fixture["baselineMap"]["rows"], key=lambda row: row["startFrame"])
    observation = fixture["observation"]["rows"]
    kinds = _kinds(fixture["baselineManifest"])
    sections = _section_of(fixture["baselineDocument"])
    order = [row["rowId"] for row in saved]
    base_items = {
        item["resolveItemId"]: (row["rowId"], item)
        for row in saved
        for item in row["items"]
    }
    observed = {
        item["resolveItemId"]: item
        for row in observation
        for item in row["items"]
        if "added" not in item["status"]
    }

    def now(item_id: str) -> tuple[int, int] | None:
        _, base = base_items[item_id]
        seen = observed.get(item_id, {})
        if "removed" in seen.get("status", []) and not seen.get("offline"):
            return None
        changes = seen.get("changes", {})
        start = changes.get("startFrame", {}).get("after", base["startFrame"])
        length = changes.get("durationFrames", {}).get("after", base["durationFrames"])
        return start, length

    music_tracks = {
        item["trackIndex"]
        for row in saved
        for item in row["items"]
        if kinds.get(item["eventId"]) == "music"
    }

    def is_music(item: Mapping[str, Any]) -> bool:
        if "eventId" in item:
            return kinds.get(item["eventId"]) == "music"
        return (
            item.get("trackKind") == "audio" and item.get("trackIndex") in music_tracks
        )

    # Rows as they sit in Resolve now (non-music clips only).
    spans: dict[str, tuple[int, int]] = {}
    removed_rows: list[str] = []
    slides: dict[str, int] = {}
    edited: dict[str, set[str]] = {}
    for row in saved:
        clips = [i for i in row["items"] if not is_music(i)]
        placed = [(i, now(i["resolveItemId"])) for i in clips]
        alive = [(i, p) for i, p in placed if p is not None]
        if clips and not alive:
            removed_rows.append(row["rowId"])
            continue
        # A cutaway can extend past either edge without moving its row. A row is
        # where its words are, however many of its pictures moved. Without words,
        # use the common displacement, preferring its own sound on ties.
        alive.sort(key=lambda pair: pair[0]["trackKind"] != "audio")
        deltas = Counter(p[0] - i["startFrame"] for i, p in alive)
        words = [(i, p) for i, p in alive if kinds.get(i["eventId"]) == "narration"]
        if alive:
            slide = slides[row["rowId"]] = (
                words[0][1][0] - words[0][0]["startFrame"]
                if words
                else deltas.most_common(1)[0][0]
            )
            anchors = [p for i, p in alive if p[0] - i["startFrame"] == slide]
            spans[row["rowId"]] = (
                min(p[0] for p in anchors),
                max(p[0] + p[1] for p in anchors),
            )
        # T1: a row whose clips all slid by the same amount is not a change.
        touched = {
            i["eventId"]
            for i, p in placed
            if p is None
            or p[1] != i["durationFrames"]
            or set(observed.get(i["resolveItemId"], {}).get("changes", {}))
            - {"startFrame"}
        }
        if len(deltas) > 1:
            touched |= {
                i["eventId"] for i, p in alive if p[0] - i["startFrame"] != slide
            }
        if touched:
            edited[row["rowId"]] = touched or {f"{row['rowId']}:row"}

    in_place = [r for r in order if r in spans]
    now_order = sorted(in_place, key=lambda r: spans[r][0])
    own = _own_places(saved, now, kinds, spans, now_order)
    # A row whose words were deleted has no place, only pictures left somewhere.
    # It must not make its neighbours look moved.
    spoken = [
        r["rowId"]
        for r in saved
        if r["rowId"] in spans
        and all(
            now(i["resolveItemId"])
            for i in r["items"]
            if kinds.get(i["eventId"]) == "narration"
        )
    ]
    moved = _stable_order(spoken, [r for r in now_order if r in spoken])
    # A moved row's own slide is the move, not an edit inside it.
    for row in moved:
        edited.setdefault(row, set()).add(f"{row}:row")

    # T13: which row gave up which media, and which row has it now.
    lost: dict[str, set[str]] = {}
    gained: dict[str, set[str]] = {}
    dragged: dict[str, tuple[str, str]] = {}
    for item_id, (owner, item) in base_items.items():
        place = now(item_id)
        if is_music(item) or kinds.get(item["eventId"]) == "narration" or not place:
            continue
        before = item.get("mediaId")
        media = observed.get(item_id, {}).get("changes", {}).get("mediaId", {})
        after = media.get("after", before)
        holder = next((r for r in own if own[r][0] <= place[0] < own[r][1]), "")
        if before and after and (before, owner) != (after, holder):
            lost.setdefault(owner, set()).add(before)
            gained.setdefault(holder, set()).add(after)
            if holder != owner and place[0] - item["startFrame"] != slides[owner]:
                dragged[item_id] = (owner, holder)
    trades = _trades(lost, gained, order)

    # Clips dragged across a trade belong to the row they are in now (C13).
    handed = {
        item_id: rows[1]
        for item_id, rows in dragged.items()
        if any(set(rows) == set(pair) for pair in trades)
    }
    given, unsettled = _dragged_away(
        {k: v for k, v in base_items.items() if k not in handed and not is_music(v[1])},
        now,
        kinds,
        own,
        slides,
        now_order,
        {row["rowId"]: _built_length(row, kinds) for row in saved},
    )
    for rows in unsettled:
        for row in rows:
            edited.setdefault(row, set()).add(f"{row}:row")

    # T6: music beds belong to the row they start in.
    music: dict[str, str] = {}
    for item_id, (owner, item) in base_items.items():
        if not is_music(item):
            continue
        place = now(item_id)
        row_delta = (
            (spans[owner][0] - _base_start(saved, owner)) if owner in spans else 0
        )
        if (
            place is None
            or place[1] != item["durationFrames"]
            or (place[0] - item["startFrame"] != row_delta)
            or any(
                change.get("after") is not None
                and change.get("after") != item.get(field)
                for field, change in observed.get(item_id, {})
                .get("changes", {})
                .items()
                if field in {"mediaId", "sourceStartFrame", "sourceEndFrame"}
            )
        ):
            music[item["eventId"]] = owner

    # T3, T5, T6, T10-T12: clips the editor added. What a row says decides which
    # row a clip is over, not a picture that runs past its words.
    said = {
        row["rowId"]: _said(row, now, kinds) or spans[row["rowId"]]
        for row in saved
        if row["rowId"] in spans
    }
    # T10 applies to changed existing pictures too. Keep these separate from
    # added clips: they already belong to a built row and must not be imported.
    crossing: list[list[str]] = []
    for item_id, (owner, item) in base_items.items():
        if item["trackKind"] != "video" or is_music(item):
            continue
        place = now(item_id)
        if place is None or place == (item["startFrame"], item["durationFrames"]):
            continue
        start, end = place[0], place[0] + place[1]
        covered = [r for r in now_order if said[r][0] < end and start < said[r][1]]
        if len({sections.get(r) for r in covered}) > 1:
            # T1: an existing crossing that merely followed its row's ripple
            # is not a new crossing edit. Check the built word spans as well.
            if (
                place[1] == item["durationFrames"]
                and start - item["startFrame"] == slides[owner]
            ):
                built_sections = set()
                for row in saved:
                    built_clips = [i for i in row["items"] if not is_music(i)]
                    built_words = [
                        i for i in built_clips if kinds.get(i["eventId"]) == "narration"
                    ]
                    built_anchors = built_words or built_clips
                    if (
                        built_anchors
                        and min(i["startFrame"] for i in built_anchors) < _end(item)
                        and item["startFrame"] < max(map(_end, built_anchors))
                    ):
                        built_sections.add(sections.get(row["rowId"]))
                if len(built_sections) > 1:
                    continue
            # T13: the original row's edit belongs to the same blocked card,
            # even if the picture was dragged completely away from that row.
            crossing.append([owner, *(r for r in covered if r != owner)])

    added: list[Json] = []
    unplaced: list[str] = []
    for row in observation:
        for item in row["items"]:
            if "added" not in item["status"]:
                continue
            if item.get("startFrame") is None or item.get("durationFrames") is None:
                unplaced.append(item["resolveItemId"])
                continue
            start, end = item["startFrame"], item["startFrame"] + item["durationFrames"]
            covered = [r for r in now_order if said[r][0] < end and start < said[r][1]]
            earlier = [r for r in now_order if said[r][1] <= start]
            entry = {
                "item": item,
                "row": row["rowId"],
                "covers": covered,
                "hides": [],
                # The row a clip in a gap follows, or none before the first row.
                "after": earlier[-1] if earlier and not covered else None,
            }
            if is_music(item):
                entry["kind"] = "music"
                entry["owner"] = covered[0] if covered else row["rowId"]
            elif len(covered) == 1 or (item.get("trackKind") != "video" and covered):
                entry["kind"] = "inside"
                entry["owner"] = covered[0]
                entry.update(_cover(item, covered[0], saved, spans, kinds, fixture))
            elif not covered:
                entry["kind"] = "new-row"
                entry["owner"] = f"{earlier[-1]}b" if earlier else "r0b"
            elif len({sections.get(r) for r in covered}) > 1:
                entry["kind"] = "crosses-heading"
                entry["owner"] = covered[0]
            else:
                entry["kind"] = "merge"
                entry["owner"] = covered[0]
            added.append(entry)

    # A clip dragged into another row is that row's now, as if it were added there.
    for item_id, (owner, holder) in given.items():
        item = dict(base_items[item_id][1])
        for field, change in observed.get(item_id, {}).get("changes", {}).items():
            item[field] = change["after"]
        if framing := future.get("framing", {}).get(item_id):
            item["framing"] = framing["after"]
        added.append(
            {
                "item": item,
                "row": holder,
                "covers": [holder],
                "hides": [],
                "after": None,
                "kind": "inside",
                "owner": holder,
                "from": owner,
                **_cover(item, holder, saved, spans, kinds, fixture),
            }
        )

    # Track enumeration is not chronological. Reserve existing IDs too.
    # Clips that overlap or touch end to end in one gap are one row (#1895).
    occupied = set(order)
    named: list[list[Any]] = []
    added.sort(key=lambda e: (e["item"]["startFrame"], e["item"]["resolveItemId"]))
    for entry in added:
        if entry["kind"] != "new-row":
            continue
        item = entry["item"]
        start, end = item["startFrame"], item["startFrame"] + item["durationFrames"]
        # Clips come in start order, so a row grows until a clip leaves a space.
        same = next(
            (row for row in named if row[0] == entry["owner"] and start <= row[1]), None
        )
        if same:
            entry["owner"], same[1] = same[2], max(same[1], end)
            continue
        base = entry["owner"]
        stem = entry["owner"][:-1]
        suffix = 2
        while entry["owner"] in occupied:
            suffix += 1
            number, letters = suffix, ""
            while number:
                number, digit = divmod(number - 1, 26)
                letters = chr(ord("a") + digit) + letters
            entry["owner"] = stem + letters
        occupied.add(entry["owner"])
        named.append([base, end, entry["owner"]])

    gaps = _clips_in_gaps(saved, now, kinds, said, own, added, given)
    for row_id in gaps & edited.keys():
        edited[row_id].add(f"{row_id}:row")

    # C02: which words an edit to the narration took out, or that nobody can tell.
    narration = narration_changes(fixture, observed, list(spans))
    speech = {e["owner"] for e in unexplained_speech(fixture, added)}
    unverified = {r for r, c in narration.items() if not c["verified"]} | speech
    cut = [r for r, c in narration.items() if c.get("tokenIds")]
    for row_id in still_playing(fixture, cut, added):
        narration[row_id] = {"verified": False}
        unverified.add(row_id)
    for row_id in unverified & spans.keys():
        edited.setdefault(row_id, set()).add(f"{row_id}:text")
    for row_id, change in narration.items():
        if change["verified"] and change["tokenIds"]:
            # Both sides changing one row's words can't be combined.
            edited.setdefault(row_id, set()).add(f"{row_id}:text")

    # What Resolve withheld although the build recorded it. Without a clip's place
    # nobody can say which rows an edit reaches; without the rest, only its own.
    nowhere: list[str] = []
    unreadable: set[str] = set()
    for item_id, (owner, item) in base_items.items():
        withheld = observed.get(item_id, {}).get("cannotRead", [])
        blind = {f for f in withheld if item.get(f) is not None}
        if blind & {"startFrame", "durationFrames", "trackKind", "trackIndex"}:
            nowhere.append(item_id)
        elif blind & {"mediaId", "sourceStartFrame", "sourceEndFrame"}:
            unreadable.add(owner)
            edited.setdefault(owner, set()).add(item["eventId"])
    # A clip turned off keeps its frames, so nothing above noticed it (#2100).
    # Narration has its own reason. A read that never recorded it says nothing.
    turned_off: set[str] = set()
    states = [
        (owner, item["eventId"], observed.get(item_id, {}))
        for item_id, (owner, item) in base_items.items()
        if kinds.get(item["eventId"]) != "narration"
    ] + [(e["owner"], e["item"]["resolveItemId"], e["item"]) for e in added]
    for owner, touched_id, seen_item in states:
        enabled = seen_item.get("enabled", True)
        if enabled is True or (
            enabled is None and fixture["observation"].get("enabledUnread")
        ):
            continue  # An older read offers no Accept at all.
        (unreadable if enabled is None else turned_off).add(owner)
        if owner in spans:
            edited.setdefault(owner, set()).add(touched_id)
    for entry in added:
        # A dragged clip was checked above, against what its build recorded.
        if "from" not in entry and any(
            entry["item"].get(f) is None
            for f in ("mediaId", "trackIndex", "sourceStartFrame", "sourceEndFrame")
        ):
            unreadable.add(entry["owner"])
    presenter = presenter_visibility(
        fixture,
        spans,
        observed,
        added,
        future.get("presenter", {}),
        IMAGE_PREFIXES,
    )

    for item_id in future.get("framing", {}):
        owner, item = base_items[item_id]
        edited.setdefault(owner, set()).add(item["eventId"])

    return {
        "order": order,
        "removed": removed_rows,
        "nowOrder": now_order,
        # Clips in a gap sit between rows, so they sort after the row they follow.
        "places": {
            **{r: float(i) for i, r in enumerate(now_order)},
            **{
                e["owner"]: (now_order.index(e["after"]) if e["after"] else -1) + 0.5
                for e in added
                if e["kind"] == "new-row"
            },
        },
        # The compiler starts a row at its words, whatever its pictures overhang.
        "starts": {key: place[0] for key, place in own.items()},
        "inGap": gaps & (edited.keys() | {e["owner"] for e in added}),
        "slides": slides,
        "narration": narration,
        "unverifiedAudio": unverified,
        "moved": sorted(moved, key=now_order.index),
        "edited": edited,
        "trades": trades,
        "handed": handed,
        "given": given,
        "unsettled": unsettled,
        "music": music,
        "added": added,
        "crossing": crossing,
        "unplaced": sorted(unplaced + nowhere),
        "unreadable": unreadable,
        "turnedOff": turned_off,
        "presenter": presenter,
        "sections": sections,
        "transitions": resolve_transitions(
            fixture["observation"],
            fixture["baselineManifest"],
            now_order,
            {
                row: _picture_edges(
                    fixture["baselineManifest"],
                    saved,
                    row,
                    lambda item_id: None if item_id in given else now(item_id),
                    added,
                    spans[row],
                )
                for row in now_order
            },
            [
                (e["item"]["startFrame"], _end(e["item"]))
                for e in added
                if e["kind"] == "new-row"
            ],
        ),
    }


def _overlap(a: tuple[int, int], b: tuple[int, int]) -> int:
    return max(0, min(a[1], b[1]) - max(a[0], b[0]))


def _built_length(row: Mapping[str, Any], kinds: Mapping[str, str]) -> int:
    """How long a row's words were built, or its clips if it has none."""
    clips = [i for i in row["items"] if kinds.get(i["eventId"]) != "music"]
    words = [i for i in clips if kinds.get(i["eventId"]) == "narration"] or clips
    if not words:
        return 0
    return max(map(_end, words)) - min(int(i["startFrame"]) for i in words)


def _own_places(
    saved: Sequence[Mapping[str, Any]],
    now: Callable[[str], tuple[int, int] | None],
    kinds: Mapping[str, str],
    spans: Mapping[str, tuple[int, int]],
    now_order: Sequence[str],
) -> dict[str, tuple[int, int]]:
    """The part of the timeline each row holds now, without its overhang (#2100).

    That is its words, and as much after them as it was built with, up to the next
    row. A
    picture running past them (an L cut) doesn't make the next row's words its own.
    A row with no words is where its clips are.
    """
    own: dict[str, tuple[int, int]] = {}
    for row in saved:
        key = row["rowId"]
        if key not in spans:
            continue
        clips = [i for i in row["items"] if kinds.get(i["eventId"]) != "music"]
        words = [
            (i, place)
            for i in clips
            if kinds.get(i["eventId"]) == "narration"
            and (place := now(i["resolveItemId"]))
        ]
        if not words:
            own[key] = spans[key]
            continue
        start, end = min(p[0] for _, p in words), max(sum(p) for _, p in words)
        built = max(map(_end, clips)) - min(int(i["startFrame"]) for i, _ in words)
        following = [spans[r][0] for r in now_order if spans[r][0] >= end]
        own[key] = (start, min([max(end, start + built), *following]))
    return own


def _said(
    row: Mapping[str, Any],
    now: Callable[[str], tuple[int, int] | None],
    kinds: Mapping[str, str],
) -> tuple[int, int] | None:
    """Where a row's words are now, or None if it has none."""
    places = [
        place
        for i in row["items"]
        if kinds.get(i["eventId"]) == "narration" and (place := now(i["resolveItemId"]))
    ]
    if not places:
        return None
    return min(p[0] for p in places), max(p[0] + p[1] for p in places)


def _clips_in_gaps(
    saved: Sequence[Mapping[str, Any]],
    now: Callable[[str], tuple[int, int] | None],
    kinds: Mapping[str, str],
    said: Mapping[str, tuple[int, int]],
    own: Mapping[str, tuple[int, int]],
    added: Sequence[Mapping[str, Any]],
    given: Mapping[str, Any],
) -> set[str]:
    """Rows with a clip lying in a gap no row fills (#2100).

    A build puts every row straight after the one before, so it closes the gap and
    the clip ends up over other words. New rows fill a gap. Nothing follows the
    last row, so the space after it is not one. A row's own clip may still run on
    where its words were cut short, if it ends before the next words.
    """
    filled = [
        *said.values(),
        *(
            (e["item"]["startFrame"], _end(e["item"]))
            for e in added
            if e["kind"] == "new-row"
        ),
    ]
    reached = min((int(row["startFrame"]) for row in saved), default=0)
    gaps = []
    for start, end in sorted(filled):
        if start > reached:
            gaps.append((reached, start))
        reached = max(reached, end)
    clips = [
        (row["rowId"], (place[0], place[0] + place[1]))
        for row in saved
        for i in row["items"]
        if kinds.get(i["eventId"]) not in ("music", "narration")
        and i["resolveItemId"] not in given
        and (place := now(i["resolveItemId"]))
    ] + [
        (e["owner"], (e["item"]["startFrame"], _end(e["item"])))
        for e in added
        if e["kind"] not in ("new-row", "music")
    ]

    def in_gap(row: str, clip: tuple[int, int], gap: tuple[int, int]) -> bool:
        start, end = own.get(row, (0, 0))
        own_tail = end if start < gap[0] and clip[1] <= gap[1] else 0
        return _overlap(clip, (max(gap[0], own_tail), gap[1])) > 0

    return {row for row, clip in clips if any(in_gap(row, clip, g) for g in gaps)}


def _dragged_away(
    items: Mapping[str, tuple[str, Mapping[str, Any]]],
    now: Callable[[str], tuple[int, int] | None],
    kinds: Mapping[str, str],
    own: Mapping[str, tuple[int, int]],
    slides: Mapping[str, int],
    now_order: Sequence[str],
    built: Mapping[str, int],
) -> tuple[dict[str, tuple[str, str]], list[list[str]]]:
    """Clips dragged clear of their own row, with nothing traded back (#2100).

    The first result gives each one's old and new row. The second lists rows VERA
    can't sort out: a clip over several rows, a clip in a gap, which a script has
    no place for, or a whole row laid over others. A clip that still touches its
    row stays with it.
    """
    given: dict[str, tuple[str, str]] = {}
    unsettled: list[list[str]] = []
    for item_id, (owner, item) in items.items():
        place = now(item_id)
        if place is None or place[0] - item["startFrame"] == slides[owner]:
            continue
        here = (place[0], place[0] + place[1])
        if _overlap(here, own[owner]):
            continue
        covered = [r for r in now_order if _overlap(here, own[r])]
        if len(covered) == 1:
            given[item_id] = (owner, covered[0])
        else:
            unsettled.append([owner, *covered])
    # A clip made longer can cover its neighbour. That is no drag, so compare rows
    # by the length they were built with.
    laid = {r: (start, min(end, start + built[r])) for r, (start, end) in own.items()}
    for row in now_order:
        under = [
            r
            for r in now_order
            if slides[r] != slides[row] and _overlap(laid[row], laid[r])
        ]
        length = laid[row][1] - laid[row][0]
        if under and sum(_overlap(laid[row], laid[r]) for r in under) >= length:
            unsettled.append([row, *under])
    return given, unsettled


def _end(item: Mapping[str, Any]) -> int:
    return int(item["startFrame"] + item["durationFrames"])


def _picture_edges(
    manifest: Mapping[str, Any],
    saved: Sequence[Mapping[str, Any]],
    row_id: str,
    now: Callable[[str], tuple[int, int] | None],
    added: Sequence[Mapping[str, Any]],
    span: tuple[int, int],
) -> tuple[int, int]:
    """Where a row's main pictures start and end. A transition sits on their cut,
    which narration moved on its own does not touch."""
    track = root_track(manifest)
    places = [
        place
        for row in saved
        if row["rowId"] == row_id
        for i in row["items"]
        if i["trackKind"] == "video" and i["trackIndex"] == track
        if (place := now(i["resolveItemId"]))
    ] + [
        (e["item"]["startFrame"], e["item"]["durationFrames"])
        for e in added
        if e["owner"] == row_id
        and e["item"].get("trackKind") == "video"
        and e["item"].get("trackIndex") == track
    ]
    if not places:
        return span
    return min(s for s, _ in places), max(s + d for s, d in places)


def _base_start(saved: Sequence[Mapping[str, Any]], row_id: str) -> int:
    for row in saved:
        if row["rowId"] == row_id:
            start: int = row["startFrame"]
            return start
    return 0


def _cover(
    item: Mapping[str, Any],
    row_id: str,
    saved: Sequence[Mapping[str, Any]],
    spans: Mapping[str, tuple[int, int]],
    kinds: Mapping[str, str],
    fixture: Mapping[str, Any],
) -> Json:
    """T11/T12: does an added full-row picture hide what is under it?"""
    span = spans.get(row_id)
    name = item.get("name") or ""
    full = (
        span is not None
        and item["startFrame"] <= span[0]
        and (item["startFrame"] + item["durationFrames"] >= span[1])
    )
    opaque = item.get("trackKind", "video") == "video" and not name.startswith(
        IMAGE_PREFIXES
    )
    if not (full and opaque):
        return {}
    if item.get("trackIndex", 1) is None:
        return {}  # Nobody can say what it covers. Its card is Blocked.
    level = int(item.get("trackIndex", 1))
    hidden = [
        i
        for row in saved
        if row["rowId"] == row_id
        for i in row["items"]
        if i.get("trackKind") == "video" and i.get("trackIndex", 1) < level
    ]
    if not hidden:
        return {}
    hides = [i["resolveItemId"] for i in hidden]
    events = {e["eventId"]: e for e in fixture["baselineManifest"]["events"]}
    if all(
        kinds.get(i["eventId"]) == "placeholder" and not on_camera(events[i["eventId"]])
        for i in hidden
    ):
        return {"fulfils": True, "hides": hides}
    return {"dormant": True, "hides": hides}


# --------------------------------------------------------------------------
# Cards


def _card(direction: str, rows: Sequence[str], **fields: Any) -> Json:
    return {"direction": direction, "rows": list(rows), **fields}


def _merge_cards(cards: list[Json]) -> list[Json]:
    """T13: changes that touch the same row are one card."""
    merged: list[Json] = []
    for card in cards:
        # Existing groups are disjoint. One new visual can join several.
        matches = [m for m in merged if set(card["rows"]).intersection(m["rows"])]
        if not matches:
            merged.append(card)
            continue
        first = matches[0]
        for other in [*matches[1:], card]:
            first["rows"].extend(r for r in other["rows"] if r not in first["rows"])
            first["kinds"] = sorted(set(first["kinds"]) | set(other["kinds"]))
            for key in ("blockedReason", "dormant", "fulfils", "transitionReason"):
                if other.get(key):
                    first[key] = other[key]
        for absorbed in matches[1:]:
            merged.remove(absorbed)
    return merged


def _merge_reference_block_reason(
    fixture: Mapping[str, Any], rows: Sequence[str], order: Sequence[str]
) -> str | None:
    """Do not accept a merge that would move a live pin inside a row."""
    if len(rows) < 2:
        return None
    ordered = sorted(rows, key=order.index)
    owner, last = ordered[0], ordered[-1]
    covered = set(ordered)
    removed_starts = covered - {owner}
    removed_ends = covered - {last}
    document = fixture["currentDocument"]
    for transition in document.get("rowTransitions", []):
        start_row = transition.get("toRowId")
        end_row = transition.get("fromRowId")
        if start_row in removed_starts or end_row in removed_ends:
            return "A transition targets a row boundary removed by this merge."
        if start_row == owner and end_row == last and len(ordered) > 1:
            return "A transition would become a self-transition after this merge."

    def word_pin(point: Mapping[str, Any], row_id: Any) -> bool:
        anchor = point.get("anchor", {})
        return point.get("kind") == "word" and anchor.get("blockId") == row_id

    def lost_row_edge(point: Mapping[str, Any]) -> bool:
        if point.get("kind") != "row_edge":
            return False
        row_id = point.get("blockId")
        return (point.get("edge") == "start" and row_id in removed_starts) or (
            point.get("edge") == "end" and row_id in removed_ends
        )

    for span in document.get("rowAudioSpans", []):
        timing = span.get("timing", {})
        timeline_in = timing.get("timelineIn", {})
        timeline_out = timing.get("timelineOut", {})
        role = span.get("role") or "music"
        if span.get("startRowId") in removed_starts and not (
            role != "music" and word_pin(timeline_in, span.get("startRowId"))
        ):
            return "An audio span starts at a row boundary removed by this merge."
        if span.get("endRowId") in removed_ends and not (
            role != "music" and word_pin(timeline_out, span.get("endRowId"))
        ):
            return "An audio span ends at a row boundary removed by this merge."
        review = span.get("review", {})
        if review.get("previousEndRowId") in removed_ends:
            return "An audio review points to a row boundary removed by this merge."
        if lost_row_edge(timeline_in) or lost_row_edge(timeline_out):
            return "An audio pin targets a row boundary removed by this merge."

    def lost_supporting_gap(value: Any) -> bool:
        if isinstance(value, Mapping):
            if value.get("afterBlockId") in removed_starts:
                return True
            if value.get("beforeBlockId") in removed_ends:
                return True
            return any(lost_supporting_gap(child) for child in value.values())
        if isinstance(value, list):
            return any(lost_supporting_gap(child) for child in value)
        return False

    for item in document.get("activeDraft", {}).get("supportingItems", []):
        if lost_supporting_gap(item.get("placement")) or lost_supporting_gap(
            item.get("displayAttachment")
        ):
            return (
                "A supporting item is pinned to a row boundary removed by this merge."
            )
    for reference in document.get("rowReferences", []):
        message = (
            "A comment or reference is pinned to a row boundary removed by this merge."
        )
        if lost_supporting_gap(reference.get("anchor")):
            return message
        if lost_row_edge(reference.get("anchor", {})):
            return message
    return None


def inbound_review(
    case: Mapping[str, Any],
    history: Mapping[str, Any] | None = None,
    answers: Mapping[str, str] | None = None,
) -> Json:
    """Report offline native identities independently of editorial decisions."""
    offline = sorted(
        item["resolveItemId"]
        for row in case["observation"]["rows"]
        for item in row["items"]
        if item.get("offline")
    )
    cards = inbound_cards(case, history or {})
    pending = dict(answers or {})
    decisions = []
    for card in cards:
        # The first row identifies the entire decision, including passage moves.
        key = card["rows"][0]
        if card["blocked"]:
            card["decision"] = None
            continue
        if key in pending and pending[key] not in card["choices"]:
            raise ValueError(f"Invalid choice for {key}")
        card["decision"] = pending.pop(key, "Undecided")
        decisions.append(card["decision"])
    if pending:
        raise ValueError(f"No decidable card for {sorted(pending)}")
    resolve = resolve_changes(case, history or {})
    transitions = resolve["transitions"]
    unplaced = resolve["unplaced"] + transitions["unplaced"]
    unchecked = [
        f"the angle of the Edge Wipe at {k}" for k in transitions["unreadAngles"]
    ]
    if transitions["unread"]:
        unchecked.append("transitions")
    return {
        "cards": cards,
        "offline": offline,
        # Added clips whose timing Resolve could not report. They have no card,
        # so reconciling now would silently leave them out of the script.
        "cannotTell": unplaced,
        **({"unbounded": UNBOUNDED} if unplaced else {}),
        **({"notChecked": unchecked} if unchecked else {}),
        # Blocked cards never hold Reconcile back (I01 has only those).
        "canReconcile": bool(cards) and "Undecided" not in decisions and not unplaced,
    }


def inbound_cards(fixture: Mapping[str, Any], future: Mapping[str, Any]) -> list[Json]:
    """The #123 review: one card per editor change (T1-T17)."""
    resolve = resolve_changes(fixture, future)
    script_delta = script_changes(fixture)
    script = _script_rows(script_delta)
    unsafe_restorations = _unsafe_restorations(fixture, script_delta)
    order = resolve["order"]
    raw: list[Json] = []
    for run in _runs(resolve["removed"], order):
        raw.append(_card("inbound", run, kinds=["rows-removed"]))
    # A passage must remain contiguous and in order at its destination.
    original = {row: i for i, row in enumerate(order)}
    for run in _runs(resolve["moved"], resolve["nowOrder"]):
        previous: str | None = None
        for row in run:
            if previous is None or original[row] != original[previous] + 1:
                raw.append(_card("inbound", [row], kinds=["rows-moved"]))
            else:
                raw[-1]["rows"].append(row)
            previous = row
    for pair in resolve["trades"]:
        raw.append(_card("inbound", pair, kinds=["clips-traded"]))
    # A dragged clip leaves one row and joins another: one decision too.
    for given in resolve["given"].values():
        rows = sorted(given, key=order.index)
        raw.append(_card("inbound", rows, kinds=["inside"]))
    for row in order:
        if row in resolve["edited"] and row not in resolve["moved"]:
            raw.append(_card("inbound", [row], kinds=["row-edited"]))
    for owner in sorted(set(resolve["music"].values()), key=order.index):
        raw.append(_card("inbound", [owner], kinds=["music"]))
    for entry in resolve["added"]:
        if entry["kind"] == "merge":
            raw.append(_card("inbound", entry["covers"], kinds=["merge"]))
        elif entry["kind"] == "crosses-heading":
            raw.append(
                _card(
                    "inbound",
                    entry["covers"],
                    kinds=["crosses-heading"],
                    blockedReason=CROSS_HEADING,
                )
            )
        else:
            raw.append(
                _card(
                    "inbound",
                    [entry["owner"]],
                    kinds=[entry["kind"]],
                    dormant=entry.get("dormant", False),
                    fulfils=entry.get("fulfils", False),
                )
            )
    for row in sorted(resolve["inGap"]):
        raw.append(
            _card(
                "inbound",
                [row],
                kinds=["clip-in-gap"],
                blockedReason=CLIP_IN_GAP,
            )
        )
    for rows in resolve["unsettled"]:
        raw.append(
            _card("inbound", rows, kinds=["clip-dragged"], blockedReason=DRAG_UNCLEAR)
        )
    for rows in resolve["crossing"]:
        raw.append(
            _card(
                "inbound", rows, kinds=["crosses-heading"], blockedReason=CROSS_HEADING
            )
        )
    unclear = [row for row, shown in resolve["presenter"].items() if shown is None]
    # The last reason wins where a row has several: the words matter most.
    for kind, rows, reason in (
        ("clip-unreadable", resolve["unreadable"], UNREADABLE_CLIP),
        ("clip-turned-off", resolve["turnedOff"], TURNED_OFF),
        ("presenter-unclear", unclear, PRESENTER_UNCLEAR),
        ("narration-unverified", resolve["unverifiedAudio"], UNVERIFIED_AUDIO),
    ):
        for row in sorted(rows):
            raw.append(_card("inbound", [row], kinds=[kind], blockedReason=reason))
    cards = _merge_cards(raw)
    deferred = set(future.get("deferred", []))
    for card in cards:
        rows = card["rows"]
        if "merge" in card["kinds"] and not card.get("blockedReason"):
            card["blockedReason"] = _merge_reference_block_reason(
                fixture, rows, resolve["nowOrder"]
            )
            # Merging would also join the row the clip only left or came to.
            if any({*pair} & {*rows} for pair in resolve["given"].values()):
                card["blockedReason"] = DRAG_UNCLEAR
            elif not card["blockedReason"] and "rows-moved" in card["kinds"]:
                card["blockedReason"] = MERGE_MOVED
        resolve_touch = _resolve_touch(resolve, rows)
        script_touch = set().union(*(script.get(r, set()) for r in rows))
        if card.get("blockedReason"):
            card.update(state="resolve_changed", blocked=True, choices=[])
        elif script_touch:
            compatible = not (script_touch & resolve_touch) and not any(
                t.endswith(":row") for t in script_touch | resolve_touch
            )
            card.update(
                state="both_compatible" if compatible else "both_conflict",
                blocked=False,
                choices=COMBINE if compatible else DECIDE,
            )
        else:
            card.update(state="resolve_changed", blocked=False, choices=DECIDE)
        if not card["blocked"] and fixture["observation"].get("enabledUnread"):
            card.update(choices=KEEP_OR_DEFER, cannotAccept=ENABLED_UNREAD)
        elif not card["blocked"] and set(card["kinds"]) == {"new-row"}:
            entries = [e for e in resolve["added"] if e["owner"] == rows[0]]
            proposed = _wordless(fixture, entries)
            if (
                gap_row_state(_blocks(fixture["currentDocument"]), proposed)
                == "conflict"
            ):
                card.update(
                    state="both_conflict",
                    choices=KEEP_OR_DEFER,
                    cannotAccept=GAP_ROW_CONFLICT,
                )
        # The writer handles a native removal by deleting, not restoring. A
        # merge takes precedence over that route and can restore covered rows.
        # Check every covered row before reducing a merge to its decision key.
        if (
            not card["blocked"]
            and ("merge" in card["kinds"] or "rows-removed" not in card["kinds"])
            and unsafe_restorations.intersection(rows)
        ):
            card.update(choices=KEEP_OR_DEFER, cannotAccept=RESTORE_DUPLICATE)
        card["carriedOver"] = bool(deferred & set(rows))
        if card["carriedOver"]:
            card["badge"] = "Deferred last review"
        if card["blocked"]:
            rows.sort(key=lambda r: resolve["places"].get(r, -1.0))
        elif "merge" in card["kinds"]:
            # Keep the full set for the writer, but make the surviving row the
            # sole card key so the UI and decision map still show one choice.
            card["coveredRows"] = sorted(rows, key=resolve["nowOrder"].index)
            card["rows"] = [card["coveredRows"][0]]
        shown = [resolve["presenter"].get(r) for r in rows]
        if not card["blocked"] and any(s is not None for s in shown):
            card["presenterVisible"] = any(shown)
        cut = [
            {"rowId": row, "tokenIds": change["tokenIds"], "text": change["text"]}
            for row in (card.get("coveredRows") or card["rows"])
            if (change := resolve["narration"].get(row, {})).get("tokenIds")
        ]
        if cut and not card["blocked"]:
            card["cutWords"] = cut
        parted = [
            key
            for key in resolve["transitions"]["parted"]
            if set(key.split("|")) & {*rows, *card["rows"]}
        ]
        if parted:
            # Its rows no longer meet, so the new dividers start as Cut (T5).
            card["partedTransitions"] = parted
    for card in inbound_transition_cards(
        resolve["transitions"],
        resolve["nowOrder"],
        set(
            script_transition_changes(
                fixture["baselineManifest"], fixture["currentManifest"]
            )
        ),
        DECIDE,
    ):
        card["carriedOver"] = bool(deferred & set(card["rows"]))
        if card["carriedOver"]:
            card["badge"] = "Deferred last review"
        cards.append(card)
    return cards


def _resolve_touch(resolve: Mapping[str, Any], rows: Sequence[str]) -> set[str]:
    touch: set[str] = set()
    for row in rows:
        touch |= resolve["edited"].get(row, set())
        if row in resolve["removed"] or row in resolve["moved"]:
            touch.add(f"{row}:row")
    touch |= {bed for bed, owner in resolve["music"].items() if owner in rows}
    touch |= {
        e["item"]["resolveItemId"]
        for e in resolve["added"]
        if e.get("owner") in rows or set(e["covers"]) & set(rows)
    }
    return touch


def _newer_rows(opened: Mapping[str, Any], latest: Mapping[str, Any]) -> set[str]:
    """T22 compares the open review to the live script, not the build baseline."""
    if any(opened.get(k) != latest.get(k) for k in ("projectId", "id")):
        raise ValueError("Newer script belongs to another project or document")

    def contents(doc: Mapping[str, Any]) -> Json:
        rows: Json = {b["id"]: (b, []) for b in _blocks(doc)}
        for span in doc.get("rowAudioSpans", []):
            rows[span["startRowId"]][1].append(span)
        return rows

    before, after = contents(opened), contents(latest)
    changed = {r for r in before.keys() | after.keys() if before.get(r) != after.get(r)}
    changed |= _stable_order(list(before), list(after))

    def transitions(doc: Mapping[str, Any]) -> Json:
        return {
            boundary_id(p.get("fromRowId"), p["toRowId"]): p
            for p in doc.get("rowTransitions", [])
        }

    old, new = transitions(opened), transitions(latest)
    return changed | {k for k in old.keys() | new.keys() if old.get(k) != new.get(k)}


def outbound_resolve_rows(fixture: Mapping[str, Any]) -> set[str]:
    # Framing read back from Resolve belongs to the inbound review only.
    resolve = resolve_changes(fixture, {})
    if resolve["unplaced"] or resolve["transitions"]["unplaced"]:
        raise ValueError("Cannot place added clip without readable timing")
    resolve_rows = (
        set(resolve["edited"]) | set(resolve["removed"]) | set(resolve["moved"])
    )
    resolve_rows |= set(resolve["music"].values())
    resolve_rows |= {
        r for e in resolve["added"] for r in [e.get("owner"), *e["covers"]] if r
    }
    for key, change in resolve["transitions"]["changes"].items():
        resolve_rows.add(key)
        if (change["after"] or {}).get("cannotAccept"):
            # Nothing may be written beside an effect VERA can't read (T8).
            resolve_rows.update(key.split("|"))
    return resolve_rows - {""}


def outbound_refused_rows(fixture: Mapping[str, Any]) -> dict[str, str]:
    """Rows and dividers beside a transition only Resolve has, and why they wait."""
    changes = script_changes(fixture)
    return beside_resolve_transitions(
        fixture,
        resolve_changes(fixture, {}),
        changes["currentRows"],
        [*changes["added"], *changes["moved"]],
    )


def _send_together(
    cards: Sequence[Json],
    pairs: Iterable[tuple[str, str]],
    seeds: Mapping[str, str],
    placed: set[str],
) -> None:
    """Block what can't be sent without a Blocked change (#2100).

    One script edit can change several rows: a join, a split or a moved passage.
    Sending part of it would lose or repeat words, so if any part waits, all of it
    does. ``seeds`` are rows that wait, with or without a card of their own.
    """
    rowed = [c for c in cards if set(c["kinds"]) - {"marker", "music"}]
    links = [set(c["rows"]) for c in rowed] + [set(p) for p in pairs]
    groups: list[set[str]] = []
    for link in links:
        joined = [g for g in groups if g & link]
        groups = [g for g in groups if not g & link] + [link.union(*joined)]
    reasons = [*seeds.items()] + [
        (row, c["blockedReason"]) for c in rowed for row in c["rows"]
    ]
    waits: dict[str, str] = {}
    for group in groups:
        found = {reason for row, reason in reasons if row in group and reason}
        if found:
            first = min(found, key=lambda r: (r != RESOLVE_FIRST, r != OFFLINE, r))
            waits.update(dict.fromkeys(group, first))
    for card in rowed:
        near = card["rows"]
        if set(card["kinds"]) & {"transition-added", "transition-changed"}:
            # Nor can a transition go beside a new or moved row that waits.
            ends = near[0].split("|")
            near = [*near, *(row for row in ends if row in placed)]
        reason = next((waits[row] for row in near if row in waits), None)
        if reason and card["disposition"] == "selected":
            card.update(disposition="blocked", blockedReason=reason)


def outbound_cards(
    fixture: Mapping[str, Any],
    future: Mapping[str, Any],
    *,
    latest_document: Mapping[str, Any] | None = None,
) -> tuple[list[Json], Json]:
    """The S05 review: one card per script change (T1-T8, T13, T18-T22)."""
    changes = script_changes(fixture)
    order = changes["currentRows"]
    b_order = changes["baselineRows"]
    raw: list[Json] = []
    for run in _runs(changes["added"], order):
        raw.append(_card("outbound", run, kinds=["rows-added"]))
    removed = [r for r in changes["removed"] if r not in changes["merged"]]
    for run in _runs(removed, b_order):
        raw.append(_card("outbound", run, kinds=["rows-removed"]))
    for run in _runs(changes["moved"], order):
        raw.append(_card("outbound", run, kinds=["rows-moved"]))
    for pair in changes["trades"]:
        raw.append(_card("outbound", pair, kinds=["clips-traded"]))
    for row in b_order:
        if row in changes["changed"] and row not in changes["moved"]:
            raw.append(_card("outbound", [row], kinds=["row-edited"]))
    owners = set(changes["music"].values())
    baseline_rows = set(b_order)
    owner_order = [*b_order, *(row for row in order if row not in baseline_rows)]
    unknown = owners.difference(owner_order)
    if unknown:
        raise ValueError(
            "Music review owner is absent from both snapshots: " + sorted(unknown)[0]
        )
    for owner in owner_order:
        if owner in owners:
            raw.append(_card("outbound", [owner], kinds=["music"]))
    corrections = future.get("corrections", [])
    cards = _merge_cards(raw)
    for marker in changes["markers"]:
        cards.append(_card("outbound", [marker], kinds=["marker"], marker=True))
    unproved, parted = unproved_neighbors(
        fixture, order, [*changes["added"], *changes["moved"]]
    )
    refused = {
        **dict.fromkeys(unproved, NEIGHBOR_UNPROVED),
        **outbound_refused_rows(fixture),
    }
    cards.extend(outbound_transition_cards(fixture, order, parted))
    # Kept over Resolve's edit: the row goes back to the script on Update.
    cards = _merge_cards(
        cards
        + [
            _card(
                "outbound",
                c["rows"],
                kinds=["resolve-correction"],
                transitionReason=c["cannotUpdate"],
            )
            for c in corrections
        ]
    )

    offline = set(future.get("offline", []))
    source_rows = {
        e["provenance"]["blockId"]
        for e in fixture["currentManifest"]["events"]
        if e["provenance"].get("sourceId") in offline
    }
    # A moved bed is still reviewed at its baseline owner, even though its
    # current event and source provenance have moved to another row.
    source_rows.update(
        changes["music"][e["eventId"]]
        for e in fixture["currentManifest"]["events"]
        if e["eventId"] in changes["music"]
        and _is_bed(e)
        and e["provenance"].get("sourceId") in offline
    )
    resolve_rows = outbound_resolve_rows(fixture)
    resolve_rows -= {row for c in corrections for row in c["rows"]}
    for card in cards:
        rows = set(card["rows"])
        if rows & resolve_rows:
            card.update(disposition="blocked", blockedReason=RESOLVE_FIRST)
        elif rows & source_rows:
            card.update(disposition="blocked", blockedReason=OFFLINE)
        elif reason := card.pop("transitionReason", None):
            card.update(disposition="blocked", blockedReason=reason)
        elif (reasons := [refused[r] for r in card["rows"] if r in refused]) and (
            set(card["kinds"]) - {"marker", "music"}
        ):
            card.update(disposition="blocked", blockedReason=reasons[0])
        else:
            card.update(disposition="selected", blockedReason=None)
    _send_together(
        cards,
        [*changes["shared"], *changes["merged"].items()],
        {
            **refused,
            **dict.fromkeys(source_rows, OFFLINE),
            **dict.fromkeys(resolve_rows, RESOLVE_FIRST),
        },
        {*changes["added"], *changes["moved"]},
    )
    skipped = set(future.get("skipped", []))
    for card in cards:
        if skipped & set(card["rows"]):
            card["skippedLastUpdate"] = True
    newer = (
        _newer_rows(fixture["currentDocument"], latest_document)
        if latest_document is not None
        else set()
    )
    for card in cards:
        affected = [row for row in card["rows"] if row in newer]
        if affected:
            card.update(
                newerRows=affected,
                badge="Newer script version available",
                action="Update row",
            )
    extra = {"newerVersion": any("newerRows" in card for card in cards)}
    return cards, extra


# --------------------------------------------------------------------------
# T23: change marks (#137 design-fix brief, fix 5)
#
# Only the newer side is marked: the inbound review marks the Resolve view, the
# outbound review marks the Script view, and a conflict (#123 C17) marks each
# view's own change against the last agreed version. Green means new, red means
# gone, and red is used for nothing else. "Footage may be too short" is amber.
# The kinds below are what a review screen may draw; each has one colour.

GREEN, RED, AMBER = "green", "red", "amber"
MARK_COLOUR = {
    "card-new": GREEN,  # card keeps its type fill; heavy green outline + NEW tag
    "graphic-new": GREEN,  # new transparent Graphic: dashed green outline + NEW
    "card-removed": RED,  # heavy red outline + REMOVED tag, crossed and faded
    "box": GREEN,  # changed start, end, duration, words, framing or bed cap
    "strike": RED,  # cut words
    "strip-new": GREEN,  # a return strip that is new
    "row-new": GREEN,  # added or merged row
    "row-removed": RED,
    "moved-from": RED,  # "Moved from here"
    "moved-to": GREEN,  # "Moved here"
    "music-new": GREEN,  # bar stays purple; chip outline + NEW
    "music-removed": RED,  # faded dashed bar, struck title, REMOVED
    "section-removed": RED,
    "section-renamed": GREEN,
    "too-short": AMBER,  # advisory, not a change
}
INBOUND_VIEW, OUTBOUND_VIEW = "RESOLVE", "SCRIPT"

# What the marked view of each example must show, by mark kind. Every changed
# start, end or duration also gets a box; the lists name the kinds each example
# must contain at least once, not every element.
_SHARED_MARKS: dict[str, list[str]] = {
    "C01": ["box"],
    "C02": ["strike", "box", "card-new", "strip-new"],
    "C03a": ["box"],
    "C03b": ["box"],
    "C04": ["row-new"],
    "C05": ["row-removed"],
    "C06": ["moved-from", "moved-to"],
    "C07": ["moved-from", "moved-to", "box"],
    "C08": ["card-removed", "card-new"],
    "C09": ["card-new", "box", "strip-new"],
    "C10": ["graphic-new"],
    "C11": ["card-removed"],
    "C12": ["row-new", "graphic-new"],
    "C13": ["card-new", "card-removed", "box"],
    "C14": ["card-new", "card-removed"],
    "C15a": ["music-new"],
    "C15b": ["music-removed"],
    "C15c": ["music-removed", "music-new"],
    "C16": ["box"],
    "C18": ["box"],
}
_INBOUND_MARKS: dict[str, list[str]] = {
    "I01": ["card-new", "box", "too-short"],
    "I02": ["card-new"],
    "I03": ["card-new", "box"],
    "I08": ["box"],
}
_OUTBOUND_MARKS: dict[str, list[str]] = {
    "O02": ["box"],
    "O03": ["box"],
    "O05": ["row-new"],
    "O07a": ["section-removed"],
    "O07b": ["section-renamed"],
    "O07c": ["moved-from", "moved-to"],
}
# Two-sided changes: each view marks its own change.
_CONFLICT_MARKS: dict[str, dict[str, list[str]]] = {
    "C17a": {"RESOLVE": ["box"], "SCRIPT": ["box"]},  # Graphic 1 end; new words
    "C17b": {"RESOLVE": ["box"], "SCRIPT": ["box"]},  # each side's Graphic 1 end
}
_COMBINED = {
    "CR-I": ("inbound", ["C01", "C03a", "C08", "C17a", "I01", "I08"]),
    "CR-O": ("outbound", ["C09", "C05", "C01", "C16"]),
}


def _union(lists: Iterable[Sequence[str]]) -> list[str]:
    out: list[str] = []
    for kinds in lists:
        out += [k for k in kinds if k not in out]
    return out


def expected_marks(example: str, review: str) -> dict[str, list[str]]:
    """T23: the mark kinds each view of an example must show; [] means plain.

    ``review`` is "inbound" (#123) or "outbound" (S05). Examples with no rows
    (lifecycle, connection, render and result panels) are plain in both views.
    """
    if example in _COMBINED:
        side, members = _COMBINED[example]
        if side != review:
            return {INBOUND_VIEW: [], OUTBOUND_VIEW: []}
        views = [expected_marks(m, review) for m in members]
        return {
            view: _union(v[view] for v in views)
            for view in (INBOUND_VIEW, OUTBOUND_VIEW)
        }
    marked = INBOUND_VIEW if review == "inbound" else OUTBOUND_VIEW
    plain = OUTBOUND_VIEW if marked == INBOUND_VIEW else INBOUND_VIEW
    if example in _CONFLICT_MARKS:
        both = _CONFLICT_MARKS[example]
        if review == "inbound":
            return {view: list(kinds) for view, kinds in both.items()}
        # S05 shows the script's own change; Resolve's is reviewed inbound first.
        return {OUTBOUND_VIEW: list(both[OUTBOUND_VIEW]), INBOUND_VIEW: []}
    table = _SHARED_MARKS | (_INBOUND_MARKS if review == "inbound" else _OUTBOUND_MARKS)
    return {marked: list(table.get(example, [])), plain: []}
