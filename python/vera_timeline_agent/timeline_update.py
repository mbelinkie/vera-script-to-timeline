"""Plan and record an update of only the changed rows of a finished timeline.

Pure and SDK-free. The route rules are the measured #327 result for Resolve
Studio 21.1.1 build 10: a same-length picture swap through the take selector
keeps the clip, its neighbours and a boundary dissolve; anything that would
move, trim or recreate a clip is refused, because that version has no scripted
in-place move or trim and recreating a clip loses its hand finishing.

The plan and attempt records use the #328 selective-outbound shape, with the
same canonical hash, so the TypeScript contract can load them unchanged.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable, Collection, Mapping, Sequence
from typing import Any

from .production_notes import NOTES_ROW, NoteChanges, split_markers
from .timeline_mixed import marker_facts, row_extents
from .timeline_rows import (
    ROUTE_PLACE,
    ROUTE_REMOVE,
    RowChanges,
    added_row_edits,
    newly_under,
    own_span,
    removed_row_edits,
    resolve_first,
    row_changes,
    slides,
)

ROUTE_REPLACE = "replace_in_place"
ROUTE_RETIME = "retime"
ROUTE_TRANSITION = "transition"
ROUTE_NOTES = "production_notes"
LENGTH_CHANGE = "timeline-length-change"
ALLOW_ROW_STRUCTURE_CHANGES = False  # Enable after the real Resolve check for #593.
PICTURE_KINDS = frozenset({"primary_visual", "overlay_visual"})

# #102 reports this against where clips are now; on a retime they move too.
_RIDES_ALONG = frozenset(
    {"An unassigned editor clip overlaps row clips or a linked transition/music span."}
)
_NO_MOVE = (
    "Resolve 21.1.1 cannot move or trim existing clips from a script. "
    "Doing this would mean deleting and recreating clips and losing the "
    "finishing on them. Make this change by hand on a copy, or upgrade Resolve."
)
_HAND_REFRAMED = (
    "A clip in this row was reframed by hand in Resolve. VERA cannot apply "
    "this update while preserving that framing."
)
NOTHING_TO_UPDATE = (
    "The script change to this row does not alter any clip VERA placed, so "
    "there is nothing to update in Resolve."
)
# The one way back after an update stopped partway, wherever it is reported.
AFTER_A_STOP = (
    "VERA saved the project just before that update changed anything. If it has "
    "not been saved since, close it in Resolve without saving, open it again and "
    "run the update again before changing anything else. This may not undo that "
    "update: Live Save may already have kept part of it. If VERA then says that "
    "an earlier update stopped partway, build the timeline afresh. The archive "
    "timeline still has your work, but VERA cannot update that copy."
)
_EVENT_IDENTITY_FIELDS = frozenset(
    {
        "eventId",
        "provenance",
        "sourceRange",
        "preparationBindingHash",
        "sourceTimeMapping",
    }
)
_VIEW_IDENTITY_FIELDS = frozenset({"id", "sourceId", "sourceRange", "v2Event"})
_TRANSITION_IDENTITY_FIELDS = frozenset(
    {"outgoingEventId", "incomingEventId", "reason"}
)


class UpdatePlanError(ValueError):
    """The update cannot be planned or recorded safely."""


def canonical(value: Any) -> str:
    """Canonical JSON identical to the #328 TypeScript implementation.

    Only strings, integers, booleans, null, arrays and string-keyed objects are
    accepted, because a float is not spelled the same way in both languages.
    """

    def check(item: Any) -> None:
        if item is None or isinstance(item, (str, bool)):
            return
        if type(item) is int:
            if abs(item) > 2**53 - 1:
                raise UpdatePlanError("integer outside the safe JSON range")
            return
        if isinstance(item, Mapping):
            for key, child in item.items():
                if not isinstance(key, str):
                    raise UpdatePlanError("record keys must be strings")
                check(child)
            return
        if isinstance(item, (list, tuple)):
            for child in item:
                check(child)
            return
        raise UpdatePlanError("record holds a value JSON cannot spell exactly")

    check(value)
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def outbound_hash(value: Any) -> str:
    return hashlib.sha256(canonical(value).encode("utf-8")).hexdigest()


def _row_events(view: Mapping[str, Any], row_id: str) -> dict[tuple[Any, ...], Any]:
    """A row's delivered clips, keyed by where they sit rather than by ID."""
    result: dict[tuple[Any, ...], Any] = {}
    for event in view["events"]:
        original = event["v2Event"]
        if original["provenance"].get("blockId") != row_id:
            continue
        record = event["recordRange"]
        key = (
            event["trackId"],
            record["startFrame"],
            record["durationFrames"],
            original["kind"],
        )
        if key in result:
            raise UpdatePlanError(f"two clips of one row share a position: {row_id}")
        result[key] = event
    return result


def _strip(value: Mapping[str, Any], fields: frozenset[str]) -> dict[str, Any]:
    return {key: item for key, item in value.items() if key not in fields}


def _plain_speed(event: Mapping[str, Any]) -> bool:
    source = event.get("sourceRange")
    return (
        isinstance(source, Mapping)
        and source.get("durationFrames") == event["recordRange"]["durationFrames"]
    )


def _transitions(manifest: Mapping[str, Any], row_id: str) -> dict[str, Any]:
    return {
        plan["id"]: _strip(plan, _TRANSITION_IDENTITY_FIELDS)
        for plan in manifest.get("transitions", [])
        if row_id in (plan.get("fromRowId"), plan["toRowId"])
    }


def _row_labels(document: Mapping[str, Any]) -> dict[str, str]:
    labels: dict[str, str] = {}
    number = 0
    for block in document["activeDraft"]["blocks"]:
        kind = block.get("type")
        if kind == "narration" and block.get("state") != "active":
            continue
        if kind not in {"narration", "visual_only"}:
            continue
        number += 1
        text = " ".join(str(block.get("text") or "").split())
        snippet = f" “{text[:40]}{'…' if len(text) > 40 else ''}”" if text else ""
        labels[block["id"]] = f"Row {number}{snippet}"
    return labels


def _layout(view: Mapping[str, Any], row_id: str) -> list[tuple[Any, ...]]:
    """Where a row's clips sit, relative to the row's first frame."""
    events = _row_events(view, row_id)
    if not events:
        return []
    origin = min(key[1] for key in events)
    return sorted((key[0], key[1] - origin, key[2], key[3]) for key in events)


def _sequence(view: Mapping[str, Any], row_id: str) -> dict[tuple[Any, ...], list[Any]]:
    """A row's clips in time order on each track, for pairing across a retime."""
    result: dict[tuple[Any, ...], list[Any]] = {}
    for key, event in sorted(_row_events(view, row_id).items(), key=lambda i: i[0][1]):
        result.setdefault((key[0], key[3]), []).append(event)
    return result


_RETIME_IDENTITY = _EVENT_IDENTITY_FIELDS | {"recordRange", "music"}
# ``musicTreatment`` repeats the event's own music, which is compared by itself.
_RETIME_VIEW_IDENTITY = _VIEW_IDENTITY_FIELDS | {"recordRange", "musicTreatment"}


def _retime_row(
    row: Mapping[str, Any],
    *,
    baseline_manifest: Mapping[str, Any],
    baseline_view: Mapping[str, Any],
    current_manifest: Mapping[str, Any],
    current_view: Mapping[str, Any],
    saved_items: Mapping[str, Mapping[str, Any]],
    observed: Mapping[str, Mapping[str, Any]],
    takes: Mapping[str, int | None],
    saved_map: Mapping[str, Any],
    observation: Mapping[str, Any],
    kind_of_change: str | None,
    hand_music_ends: Mapping[str, int] | None = None,
    edited_music_cues: Collection[str] = (),
    music_over_resized_rows: Collection[str] = (),
) -> tuple[str | None, list[dict[str, Any]], list[str]]:
    """Per-clip moves, resizes and replacements for one row on 21.2."""
    row_id = row["rowId"]
    if row["scriptChange"] == "added":
        refusal, placed = added_row_edits(row_id, current_view)
        return refusal, placed, []
    if row["scriptChange"] == "removed" or kind_of_change == "moved":
        refusal = resolve_first(row, observation)
        if refusal is not None:
            return refusal, [], []
    if row["scriptChange"] == "removed":
        return (
            None,
            removed_row_edits(row_id, saved_map),
            [
                "Its clips are removed from this timeline, with any grade or "
                "effect on them. The archive copy keeps them."
            ],
        )
    before, after = _sequence(baseline_view, row_id), _sequence(current_view, row_id)
    if {k: len(v) for k, v in before.items()} != {k: len(v) for k, v in after.items()}:
        return (
            "The change adds or removes clips inside this row. That is not "
            "done in place yet.",
            [],
            [],
        )
    sources = {source["id"]: source for source in current_view["sources"]}
    old_sources = {source["id"]: source for source in baseline_view["sources"]}
    edits: list[dict[str, Any]] = []
    warnings: list[str] = []
    for key in sorted(before, key=str):
        for old, new in zip(before[key], after[key], strict=True):
            saved = saved_items[old["id"]]
            uid = saved["resolveItemId"]
            hand_end = hand_music_ends.get(uid) if hand_music_ends else None
            keep_hand_end = uid in music_over_resized_rows
            slide = slides(old, new) and not keep_hand_end
            if (
                hand_end is not None
                and not slide
                and old["v2Event"]["music"]["spanId"] in edited_music_cues
            ):
                return (
                    "The script changes where the music ends, and you trimmed it "
                    "in Resolve. Review the music before applying this row.",
                    [],
                    [],
                )
            if old["v2Event"] == new["v2Event"]:
                continue
            kind = new["v2Event"]["kind"]
            # The in-place sound path has been measured on A5 only.
            if kind == "row_audio" and not any(
                track["id"] == new["trackId"]
                and track["kind"] == "audio"
                and track["index"] == 5
                for track in current_view.get("tracks", ())
            ):
                return (
                    "This row changes a sound that VERA cannot yet move or "
                    "resize in place. Build the timeline afresh.",
                    [],
                    [],
                )
            seen = observed.get(uid)
            if slide:
                # Any clip can slide as it stands, hand work and all.
                edit, problem = _slide(old, new, saved, seen)
                if problem is not None:
                    return problem, [], []
                if edit is not None:
                    if hand_end is not None:
                        edit["preserveTrim"] = True
                    edits.append(edit)
                continue
            source, old_source = sources[new["sourceId"]], old_sources[old["sourceId"]]
            same_media = source["contentHash"] == old_source["contentHash"] and (
                new.get("sourceRange") or {}
            ).get("startFrame") == (old.get("sourceRange") or {}).get("startFrame")
            if (
                source["kind"] not in {"video", "audio"}
                or old_source["kind"] != (source["kind"])
            ):
                return (
                    "This row holds a still or a placeholder. Moving or "
                    "resizing those in place has not been measured.",
                    [],
                    [],
                )
            if (
                _music_settings(old["v2Event"]) != _music_settings(new["v2Event"])
                or _strip(old["v2Event"], _RETIME_IDENTITY)
                != _strip(new["v2Event"], _RETIME_IDENTITY)
                or _strip(old, _RETIME_VIEW_IDENTITY)
                != _strip(new, _RETIME_VIEW_IDENTITY)
                or not _plain_speed(old)
                or not _plain_speed(new)
            ):
                return (
                    "This row changes how a clip is framed, sped up or "
                    "treated. That needs the clip recreated, which would lose "
                    "its finishing.",
                    [],
                    [],
                )
            if hand_end is not None and kind == "music" and same_media:
                edit, problem = _slide(old, new, saved, seen)
                if problem is not None or edit is None:
                    return problem, [], []
                if keep_hand_end:
                    duration = hand_end - edit["startFrame"]
                    if duration <= 0:
                        return (
                            "The music would start at or after your hand-set end.",
                            [],
                            [],
                        )
                    edit["durationFrames"] = duration
                edit["preserveTrim"] = True
                edits.append(edit)
                continue
            if seen is not None and seen["status"] == ["reframed"]:
                return _HAND_REFRAMED, [], []
            if (
                seen is None
                or seen["status"] != ["unchanged"]
                or seen.get("cannotRead")
            ):
                return (
                    "A clip of this row was moved, trimmed, replaced or removed "
                    "by hand in Resolve, so VERA cannot move or resize it "
                    "without losing track of it.",
                    [],
                    [],
                )
            swap = replace = False
            if not same_media:
                if kind in PICTURE_KINDS and source["kind"] == "video":
                    swap = True
                    if takes.get(uid) != 0:
                        return (
                            "A clip of this row already has takes in Resolve's "
                            "take selector, so VERA will not add its own.",
                            [],
                            [],
                        )
                elif kind == "narration" and source["kind"] == "audio":
                    replace = True
                    warnings.append(
                        "The narration is a new recording, so its clip is "
                        "replaced. Level, fades, EQ, audio effects, colour, "
                        "flags and markers are carried over."
                    )
                else:
                    return (
                        "This row changes music or source sound to a different "
                        "file. Only picture and narration are replaced in place.",
                        [],
                        [],
                    )
            edits.append(
                {
                    "route": ROUTE_RETIME,
                    "eventId": new["id"],
                    "previousEventId": old["id"],
                    "resolveItemId": uid,
                    "trackKind": new["trackKind"],
                    "trackId": new["trackId"],
                    "startFrame": new["recordRange"]["startFrame"],
                    "durationFrames": new["recordRange"]["durationFrames"],
                    "previousStartFrame": old["recordRange"]["startFrame"],
                    "previousDurationFrames": old["recordRange"]["durationFrames"],
                    "sourceId": new["sourceId"],
                    "sourceStartFrame": new["sourceRange"]["startFrame"],
                    "swapPicture": swap,
                    "replaceAudio": replace,
                    # A bed only follows the rows above it.
                    **({"stretch": True} if kind == "music" else {}),
                }
            )
    old_ids = {
        plan["id"]
        for plan in baseline_manifest.get("transitions", [])
        if plan["disposition"] == "apply"
    }
    for plan in current_manifest.get("transitions", []):
        if (
            row_id in (plan.get("fromRowId"), plan["toRowId"])
            and plan["disposition"] == "apply"
            and plan["id"] not in old_ids
        ):
            return (
                "The script adds a transition on this row's cut. Adding a "
                "transition in place is not done yet.",
                [],
                [],
            )
    # A transition survives only when both sides of its cut move together.
    by_event = {edit["previousEventId"]: edit for edit in edits}
    new_plans = {plan["id"]: plan for plan in current_manifest.get("transitions", [])}
    for old_plan in baseline_manifest.get("transitions", []):
        if (
            "fromRowId" not in old_plan
            and old_plan["toRowId"] == row_id
            and (
                new_plans.get(old_plan["id"]) != old_plan
                or old_plan["incomingEventId"] in by_event
            )
        ):
            return (
                "The opening fade or its picture changed. "
                "Rebuild the timeline to keep the fade.",
                [],
                [],
            )
        if old_plan.get("fromRowId") != row_id or old_plan["disposition"] != "apply":
            continue
        new_plan = new_plans.get(old_plan["id"])
        if new_plan is None or _relative(old_plan) != _relative(new_plan):
            return (
                "The transition after this row changes in the script. Changing "
                "a transition in place is not done yet.",
                [],
                [],
            )
        delta = new_plan["boundaryFrame"] - old_plan["boundaryFrame"]
        outgoing = by_event.get(old_plan["outgoingEventId"])
        pure_move = outgoing is None or (
            outgoing["durationFrames"] == outgoing["previousDurationFrames"]
            and not outgoing["swapPicture"]
        )
        start_delta = (
            outgoing["startFrame"] - outgoing["previousStartFrame"] if outgoing else 0
        )
        if pure_move and start_delta == delta:
            continue  # Both clips travel in one move; the dissolve goes along.
        edits.append(
            {
                "route": ROUTE_TRANSITION,
                "transitionId": new_plan["id"],
                "outgoingEventId": new_plan["outgoingEventId"],
                "previousStartFrame": old_plan["startFrame"],
                "previousEndFrame": old_plan["endFrame"],
                "startFrame": new_plan["startFrame"],
                "endFrame": new_plan["endFrame"],
                "durationFrames": new_plan["requestedDurationFrames"],
                "alignment": new_plan["alignment"],
                "effectName": new_plan["effectIdentity"]["name"],
                "effectCategory": new_plan["effectIdentity"]["category"],
            }
        )
        warnings.append(
            "Resolve drops the transition after this row when the cut moves. "
            "VERA puts the script's transition back; any hand adjustment to "
            "it is lost."
        )
    if not edits:
        if row["scriptChange"] in {"unchanged", "reordered"}:
            return None, [], []  # Its clips are all gone from Resolve already.
        return NOTHING_TO_UPDATE, [], []
    return None, edits, warnings


def _slide(
    old: Mapping[str, Any],
    new: Mapping[str, Any],
    saved: Mapping[str, Any],
    seen: Mapping[str, Any] | None,
) -> tuple[dict[str, Any] | None, str | None]:
    """Move one clip as it stands in Resolve now, by as much as its row moves."""
    if seen is None or {"startFrame", "durationFrames"} & set(
        seen.get("cannotRead", ())
    ):
        return None, "The position of a clip in this row could not be read."
    if "removed" in seen["status"]:
        return None, None  # He deleted it; there is nothing to move.
    changes = seen.get("changes") or {}

    def live(field: str) -> int:
        return int(changes.get(field, {}).get("after", saved[field]))

    start, length = live("startFrame"), live("durationFrames")
    return {
        "route": ROUTE_RETIME,
        "slide": True,
        "eventId": new["id"],
        "previousEventId": old["id"],
        "resolveItemId": saved["resolveItemId"],
        "trackKind": new["trackKind"],
        "trackId": new["trackId"],
        "startFrame": start
        + new["recordRange"]["startFrame"]
        - old["recordRange"]["startFrame"],
        "durationFrames": length,
        "previousStartFrame": start,
        "previousDurationFrames": length,
        "sourceId": new["sourceId"],
        "swapPicture": False,
        "replaceAudio": False,
    }, None


def _music_settings(event: Mapping[str, Any]) -> Any:
    """A music span's own settings, without the frame it was asked to end on."""
    music = event.get("music")
    if not isinstance(music, Mapping):
        return music
    return {key: value for key, value in music.items() if key != "requestedEndFrame"}


def hand_trimmed_music(
    view: Mapping[str, Any],
    saved: Mapping[str, Any],
    observation: Mapping[str, Any],
    recorded_ends: Mapping[str, int],
) -> dict[str, tuple[int, int]]:
    """Live ranges for music with a hand-set tail and a readable, unchanged in."""
    music = {event["id"] for event in view["events"] if event["kind"] == "music"}
    items = {
        item["resolveItemId"]: item
        for row in saved["rows"]
        for item in row["items"]
        if item["eventId"] in music
    }
    ranges = {}
    for row in observation["rows"]:
        for item in row["items"]:
            uid = item["resolveItemId"]
            if uid not in items or item.get("cannotRead"):
                continue
            prior = items[uid]
            start = prior["startFrame"]
            changes = item.get("changes") or {}
            length = changes.get("durationFrames", {}).get(
                "after", prior["durationFrames"]
            )
            end = start + length
            if (
                item["status"] == ["trimmed"]
                and changes.keys() <= {"durationFrames", "sourceEndFrame"}
            ) or (item["status"] == ["unchanged"] and recorded_ends.get(uid) == end):
                ranges[uid] = (start, end)
    return ranges


def _edited_music_cues(
    baseline_document: Mapping[str, Any],
    current_document: Mapping[str, Any],
    baseline_manifest: Mapping[str, Any],
    current_manifest: Mapping[str, Any],
) -> set[str]:
    """Find authored cue edits separately from the frames set by row layout."""

    def cues(document: Mapping[str, Any]) -> dict[str, Any]:
        return {
            span["id"]: (span["endRowId"], span.get("timing"))
            for span in document.get("rowAudioSpans") or ()
        }

    def ends(manifest: Mapping[str, Any]) -> dict[str, tuple[str, int]]:
        extents = row_extents(manifest)
        result = {}
        for event in manifest["events"]:
            if event["kind"] == "music":
                music = event["music"]
                if (row := extents.get(music["endRowId"])) is not None:
                    frame = music["requestedEndFrame"]
                    result[music["spanId"]] = (
                        ("end", 0) if frame == row[1] else ("start", frame - row[0])
                    )
        return result

    old, new = cues(baseline_document), cues(current_document)
    old_ends, new_ends = ends(baseline_manifest), ends(current_manifest)
    edited = {key for key in old.keys() | new.keys() if old.get(key) != new.get(key)}
    without_cues = (old_ends.keys() & new_ends.keys()) - old.keys() - new.keys()
    edited.update(key for key in without_cues if old_ends[key] != new_ends[key])
    return edited


def _relative(plan: Mapping[str, Any]) -> dict[str, Any]:
    """A transition plan without clip IDs or its absolute position."""
    value = _strip(plan, _TRANSITION_IDENTITY_FIELDS)
    boundary = value.pop("boundaryFrame")
    value["startFrame"] -= boundary
    value["endFrame"] -= boundary
    return value


def global_gaps_for_group(comparison: Mapping[str, Any]) -> list[str]:
    unowned = comparison["unownedCompiledEvents"]
    if unowned["baseline"] != unowned["current"]:
        return ["clips that belong to no script row changed"]
    return []


class _Travel:
    """How far the timeline moves under each frame, from the rows' own moves."""

    def __init__(self, comparison: Mapping[str, Any]) -> None:
        rows = [r for r in comparison["rows"] if r["baselineStartFrame"] is not None]
        self.rows = sorted(
            (*own_span(row), row["shiftFrames"], index)
            for index, row in enumerate(rows)
        )
        self._facts = rows
        self.old_end = max((last for _, last, _, _ in self.rows), default=0)
        new_end = max(
            (row["currentEndFrame"] or 0 for row in comparison["rows"]), default=0
        )
        self.end_shift = new_end - self.old_end

    def _leaves(self, index: int) -> bool:
        return bool(self._facts[index]["scriptChange"] == "removed")

    def shifts(self, start: int, stop: int) -> set[int]:
        """Every distance the rows under these frames travel."""
        over = {s for first, last, s, _ in self.rows if first < stop and start < last}
        if over:
            return over
        if start >= self.old_end:
            return {self.end_shift}  # An end card stays at the end.
        earlier = [
            shift
            for _, last, shift, index in self.rows
            if last <= start and not self._leaves(index)
        ]
        return {earlier[-1] if earlier else 0}

    def leaves(self, start: int, stop: int) -> bool:
        return any(
            first < stop and start < last and self._leaves(index)
            for first, last, _, index in self.rows
        )

    def falls_off(self, start: int, stop: int) -> bool:
        """True when a row under these frames gets too short to hold them."""
        for first, last, _, index in self.rows:
            length = self._facts[index].get("ownLength")
            if (
                first < stop
                and start < last
                and length is not None
                and min(stop, last) - first > max(length, 0)
                and length < last - first
            ):
                return True
        return False


def editor_moves(
    observation: Mapping[str, Any], comparison: Mapping[str, Any]
) -> tuple[dict[str, int], list[str]]:
    """How far each clip he added must travel with the rows it sits over.

    A clip over rows that all move by the same amount moves with them. One
    over rows that move differently, or over a row that becomes too short to
    hold it, has no right place, so it is reported and nothing is guessed.
    """
    travel = _Travel(comparison)
    moves: dict[str, int] = {}
    problems: list[str] = []
    for observed_row in observation["rows"]:
        for item in observed_row["items"]:
            if item["status"] != ["added"]:
                continue
            start, duration = item.get("startFrame"), item.get("durationFrames")
            where = f"{item.get('trackKind')} {item.get('trackIndex')}"
            if start is None or duration is None:
                problems.append(f"a clip you added on {where} has unreadable timing")
                continue
            shifts = travel.shifts(start, start + duration)
            if len(shifts) != 1:
                problems.append(
                    f"a clip you added on {where} at frame {start} sits over "
                    "rows that move by different amounts"
                )
            elif travel.falls_off(start, start + duration):
                problems.append(
                    f"a clip you added on {where} at frame {start} sits over a "
                    "row that becomes too short to hold it"
                )
            else:
                delta = shifts.pop()
                stop = start + duration
                if newly_under(
                    comparison, (start, stop), (start + delta, stop + delta)
                ):
                    problems.append(
                        f"a clip you added on {where} at frame {start} would end "
                        "up over a row it was not over"
                    )
                elif delta:
                    moves[item["resolveItemId"]] = delta
    return moves, problems


def ruler_moves(
    markers: Any, ours: Mapping[int, str], comparison: Mapping[str, Any]
) -> tuple[dict[int, int], list[str]]:
    """Where his own timeline markers go, so each stays on the row he marked.

    ``markers`` is Resolve's marker inventory and ``ours`` the custom data of
    the script's markers by frame. Maps an old frame to its new one.
    """
    if not isinstance(markers, Mapping):
        return {}, ["timeline markers are unreadable"]
    travel = _Travel(comparison)
    moves: dict[int, int] = {}
    problems: list[str] = []
    for key, marker in markers.items():
        frame = int(float(key))
        if not isinstance(marker, Mapping) or (
            marker.get("customData") and marker["customData"] == ours.get(frame)
        ):
            continue
        if travel.leaves(frame, frame + 1):
            problems.append(
                f"your own marker at frame {frame} sits on a row this change "
                "removes. Move or delete the marker first"
            )
            continue
        if travel.falls_off(frame, frame + 1):
            problems.append(
                f"your own marker at frame {frame} sits on a row that becomes too "
                "short to hold it"
            )
            continue
        delta = travel.shifts(frame, frame + 1).pop()
        if delta:
            moves[frame] = frame + delta
    return moves, problems


def _lengths(row: Mapping[str, Any]) -> tuple[int, int]:
    """A row's own length in the two builds, without music that outlasts it."""
    old = (row["baselineEndFrame"] or 0) - (row["baselineStartFrame"] or 0)
    new = (row["currentEndFrame"] or 0) - (row["currentStartFrame"] or 0)
    if row.get("ownSpan") is not None:
        old = row["ownSpan"][1] - row["ownSpan"][0]
    if row.get("ownLength") is not None:
        new = row["ownLength"]
    return old, new


def _relative_transitions(transitions: Mapping[str, Any]) -> dict[str, Any]:
    return {key: _relative(plan) for key, plan in transitions.items()}


def plan_rows(
    *,
    baseline_manifest: Mapping[str, Any],
    baseline_view: Mapping[str, Any],
    baseline_document: Mapping[str, Any],
    current_manifest: Mapping[str, Any],
    current_view: Mapping[str, Any],
    current_document: Mapping[str, Any],
    saved_map: Mapping[str, Any],
    comparison: Mapping[str, Any],
    observation: Mapping[str, Any],
    takes: Mapping[str, int | None],
    can_retime: bool = False,
    changes: RowChanges | None = None,
    hand_music_ends: Mapping[str, int] | None = None,
) -> list[dict[str, Any]]:
    """One entry per row the script change affects, in script order.

    ``comparison`` is the #102 three-way result and ``observation`` the #101
    read-back it was made from. ``takes`` is the take-selector count of each
    managed clip, read from Resolve; ``None`` means it could not be read.
    ``can_retime`` is true on a Resolve that moves and trims clips in place
    (measured on Studio 21.2.0 build 6): rows may then change length and
    later rows move. Whether a length change can be chosen on its own is
    decided per selection by ``analyze_selection``. ``changes`` names the rows
    added, removed and moved, worked out from the two scripts when left out.
    """
    if changes is None:
        changes = row_changes(baseline_document, current_document)
    if hand_music_ends is None and can_retime:
        hand_music_ends = {
            uid: end
            for uid, (_, end) in hand_trimmed_music(
                baseline_view, saved_map, observation, {}
            ).items()
        }
    hand_music_ends = hand_music_ends or {}
    edited_music_cues = (
        _edited_music_cues(
            baseline_document, current_document, baseline_manifest, current_manifest
        )
        if hand_music_ends
        else set()
    )
    saved_items = {
        item["eventId"]: item for row in saved_map["rows"] for item in row["items"]
    }
    observed = {
        item["resolveItemId"]: item
        for row in observation["rows"]
        for item in row["items"]
    }
    observed_rows = {row.get("rowId"): row["items"] for row in observation["rows"]}
    music_over_resized_rows = set()
    if hand_music_ends:
        old_spans = row_extents(baseline_manifest)
        new_spans = row_extents(current_manifest)
        resized = [
            (old_spans[row], new_spans[row])
            for row in old_spans.keys() & new_spans.keys()
            if old_spans[row][1] - old_spans[row][0]
            != new_spans[row][1] - new_spans[row][0]
        ]
        new_events = {event["id"]: event for event in current_view["events"]}
        for old in baseline_view["events"]:
            if old["kind"] != "music":
                continue
            saved = saved_items[old["id"]]
            uid = saved["resolveItemId"]
            new = new_events.get(old["id"])
            if uid not in hand_music_ends or new is None:
                continue
            start, end = saved["startFrame"], hand_music_ends[uid]
            shift = new["recordRange"]["startFrame"] - old["recordRange"]["startFrame"]
            if any(
                (old_row[0] < end and start < old_row[1])
                or (new_row[0] < end + shift and start + shift < new_row[1])
                for old_row, new_row in resized
            ):
                music_over_resized_rows.add(uid)
    sources = {source["id"]: source for source in current_view["sources"]}
    old_sources = {source["id"]: source for source in baseline_view["sources"]}
    old_labels = _row_labels(baseline_document)
    new_labels = _row_labels(current_document)
    old_music = {
        event["eventId"]: event["music"].get("requestedEndFrame")
        for event in baseline_manifest["events"]
        if event["kind"] == "music"
    }
    music_end_changed = {
        event["provenance"].get("blockId")
        for event in current_manifest["events"]
        if event["kind"] == "music"
        and event["eventId"] in old_music
        and event["music"].get("requestedEndFrame") != old_music[event["eventId"]]
    }
    plans: list[dict[str, Any]] = []
    for row in comparison["rows"]:
        row_id = row["rowId"]
        old_transitions = _transitions(baseline_manifest, row_id)
        new_transitions = _transitions(current_manifest, row_id)
        transition_changed = old_transitions != new_transitions
        # One that only sits at another frame moves with its rows.
        transition_edited = _relative_transitions(
            old_transitions
        ) != _relative_transitions(new_transitions)
        music_retimed = can_retime and row_id in music_end_changed
        if (
            row["scriptChange"] == "unchanged"
            and not row["shiftFrames"]
            and not transition_changed
            and not music_retimed
        ):
            continue
        refusal: str | None = None
        edits: list[dict[str, Any]] = []
        warnings: list[str] = []
        old_length, new_length = _lengths(row)
        group: str | None = None
        structural = bool(
            row["scriptChange"] in {"added", "removed"}
            or row["reordered"]
            or row["shiftFrames"]
            or old_length != new_length
            or music_retimed
            or _layout(baseline_view, row_id) != _layout(current_view, row_id)
        )
        if changes.kind(row_id) is not None and not ALLOW_ROW_STRUCTURE_CHANGES:
            refusal = (
                "Adding, removing or moving rows in a finished timeline is blocked "
                "until these changes have been tested in real Resolve."
            )
        elif can_retime and structural:
            group = ROUTE_RETIME
            refusal, edits, warnings = _retime_row(
                row,
                baseline_manifest=baseline_manifest,
                baseline_view=baseline_view,
                current_manifest=current_manifest,
                current_view=current_view,
                saved_items=saved_items,
                observed=observed,
                takes=takes,
                saved_map=saved_map,
                observation=observation,
                kind_of_change=changes.kind(row_id),
                hand_music_ends=hand_music_ends,
                edited_music_cues=edited_music_cues,
                music_over_resized_rows=music_over_resized_rows,
            )
        elif row["scriptChange"] == "added":
            refusal = f"This row is new in the script. {_NO_MOVE}"
        elif row["scriptChange"] == "removed":
            refusal = f"This row was removed from the script. {_NO_MOVE}"
        elif row["reordered"]:
            refusal = f"This row changed position in the script. {_NO_MOVE}"
        elif old_length != new_length:
            refusal = (
                f"This row changes length from {old_length} to {new_length} "
                f"frames. {_NO_MOVE}"
            )
        elif row["shiftFrames"]:
            refusal = (
                f"An earlier row changed, so this row would move "
                f"{abs(row['shiftFrames'])} frames. {_NO_MOVE}"
            )
        elif transition_changed:
            refusal = (
                "The transition on this row's cut changes. Resolve 21.1.1 "
                "drops a transition when a neighbouring clip is recreated, so "
                "this is not done automatically."
            )
        else:
            before = _row_events(baseline_view, row_id)
            after = _row_events(current_view, row_id)
            if before.keys() != after.keys():
                refusal = (
                    "The change adds, removes or re-times clips inside this "
                    f"row, not only swaps a picture. {_NO_MOVE}"
                )
            for key in sorted(before.keys() & after.keys(), key=str):
                if refusal is not None:
                    break
                old, new = before[key], after[key]
                if old["v2Event"] == new["v2Event"]:
                    continue
                saved = saved_items[old["id"]]
                seen = observed.get(saved["resolveItemId"])
                source = sources[new["sourceId"]]
                if (
                    new["v2Event"]["kind"] not in PICTURE_KINDS
                    or new.get("trackKind") != "video"
                    or source["kind"] != "video"
                    or old_sources[old["sourceId"]]["kind"] != "video"
                ):
                    refusal = (
                        "This row changes narration, music, a still or a "
                        "placeholder. Only a video picture swap has been shown "
                        "to keep finishing on Resolve 21.1.1."
                    )
                elif (
                    _strip(old["v2Event"], _EVENT_IDENTITY_FIELDS)
                    != _strip(new["v2Event"], _EVENT_IDENTITY_FIELDS)
                    or _strip(old, _VIEW_IDENTITY_FIELDS)
                    != _strip(new, _VIEW_IDENTITY_FIELDS)
                    or not _plain_speed(old)
                    or not _plain_speed(new)
                ):
                    refusal = (
                        "This row changes how a clip is framed, timed or "
                        "treated, not only which picture it shows. That needs "
                        "the clip recreated, which would lose its finishing."
                    )
                elif seen is not None and seen["status"] == ["reframed"]:
                    refusal = _HAND_REFRAMED
                elif (
                    seen is None
                    or seen["status"] != ["unchanged"]
                    or seen.get("cannotRead")
                ):
                    refusal = (
                        "The clip for this row was moved, trimmed, replaced or "
                        "removed by hand in Resolve, so it cannot be swapped "
                        "in place."
                    )
                elif takes.get(saved["resolveItemId"]) != 0:
                    refusal = (
                        "The clip for this row already has takes in Resolve's "
                        "take selector (or they could not be read), so VERA "
                        "will not add its own."
                    )
                else:
                    start = new["sourceRange"]["startFrame"]
                    same_media = (
                        source["contentHash"]
                        == old_sources[old["sourceId"]]["contentHash"]
                        and start == old["sourceRange"]["startFrame"]
                    )
                    edits.append(
                        {
                            "route": ROUTE_REPLACE,
                            "eventId": new["id"],
                            "previousEventId": old["id"],
                            "resolveItemId": saved["resolveItemId"],
                            "sourceId": new["sourceId"],
                            "sourceStartFrame": start,
                            "durationFrames": new["recordRange"]["durationFrames"],
                            "swapPicture": not same_media,
                        }
                    )
            if refusal is None and not edits:
                refusal = NOTHING_TO_UPDATE
            if refusal is None and any(
                plan["disposition"] == "apply" for plan in new_transitions.values()
            ):
                warnings.append(
                    "A transition sits on this row's cut. It should stay; it "
                    "is checked after the update."
                )
        if refusal is not None:
            edits = []
        conflict = row["state"] == "both_conflict"
        if (
            conflict
            and group == ROUTE_RETIME
            and row["scriptChange"] == "unchanged"
            and set(row["hazards"]) <= _RIDES_ALONG
            and all(
                item["status"] in (["unchanged"], ["added"])
                and not item.get("cannotRead")
                for item in observed_rows.get(row_id, [])
            )
        ):
            # The row only moves, and the only Resolve-side difference is clips
            # he added over or beside it. They travel with the rows they sit
            # over, and the precheck refuses if any two would then collide.
            conflict = False
        if (
            conflict
            and group == ROUTE_RETIME
            and refusal is None
            and (
                all(
                    edit.get("slide")
                    or edit.get("stretch")
                    or edit["route"] in {ROUTE_PLACE, ROUTE_REMOVE}
                    for edit in edits
                )
                or (
                    resolve_first(
                        row,
                        observation,
                        preserved_trims=hand_music_ends.keys(),
                    )
                    is None
                    and all(
                        impact["kind"] == "music" for impact in row["dependencyImpacts"]
                    )
                )
            )
            and all(item["status"] == ["added"] for item in observed_rows.get(None, []))
        ):
            # Either whole clips slide, leave or arrive, or Resolve changed
            # nothing in this row, only near it. Where every clip ends up is
            # checked against the live timeline before anything is written.
            conflict = False
        plans.append(
            {
                "rowId": row_id,
                "label": new_labels.get(row_id)
                or f"Removed row (was {old_labels.get(row_id, row_id)})",
                "state": row["state"],
                "conflict": conflict,
                "conflictReason": row["reason"] if conflict else None,
                "hazards": list(row["hazards"]) if conflict else [],
                "refusal": refusal,
                "edits": edits,
                "warnings": warnings,
                "group": group,
                "own": row["scriptChange"] not in {"unchanged", "reordered"}
                or changes.kind(row_id) is not None
                or transition_edited,
                "transitionChanged": transition_edited,
                "structure": changes.kind(row_id),
                "lengthDelta": new_length - old_length,
                "summary": (
                    f"new row, {new_length} frames"
                    if row["scriptChange"] == "added"
                    else f"removed, {old_length} frames"
                    if row["scriptChange"] == "removed"
                    else "moved in the script, on the same frames"
                    if changes.kind(row_id) == "moved" and not row["shiftFrames"]
                    else f"moved in the script, {abs(row['shiftFrames'])} frames "
                    f"{'later' if row['shiftFrames'] > 0 else 'earlier'}"
                    if changes.kind(row_id) == "moved"
                    else f"{old_length} to {new_length} frames"
                    if old_length != new_length
                    else f"moves {abs(row['shiftFrames'])} frames "
                    f"{'later' if row['shiftFrames'] > 0 else 'earlier'}"
                    if row["shiftFrames"]
                    else "its music follows the rows it plays under"
                    if edits and all(edit.get("stretch") for edit in edits)
                    else "clips re-timed inside the row"
                    if edits and not any(edit.get("swapPicture") for edit in edits)
                    else "picture swapped"
                ),
            }
        )
    return plans


def unowned_gaps(comparison: Mapping[str, Any]) -> list[str]:
    unowned = comparison["unownedCompiledEvents"]
    if unowned["baseline"] != unowned["current"]:
        return ["Clips that belong to no script row changed; they are not updated."]
    return []


def global_gaps(
    baseline_view: Mapping[str, Any],
    current_view: Mapping[str, Any],
    comparison: Mapping[str, Any],
) -> list[str]:
    """Script-side changes that belong to no row and are therefore not applied."""
    gaps = unowned_gaps(comparison)
    if split_markers(baseline_view)[1] != split_markers(current_view)[1]:
        gaps.append("Script markers changed; timeline markers are not updated.")
    return gaps


def plan_notes_row(changes: NoteChanges) -> dict[str, Any]:
    """Production-note markers as one more line of a same-length update plan.

    Replacing or removing wording the editor changed is a conflict, so it is
    done only when the line is named.
    """
    reason = (
        "You changed "
        + ", ".join(changes.reworded)
        + " in Resolve. This replaces or removes your wording; the archive copy "
        "keeps it. To do it, name it as: notes"
    )
    return {
        "rowId": NOTES_ROW,
        "label": "Production notes",
        "state": "both_conflict" if changes.reworded else "script_changed",
        "conflict": bool(changes.reworded),
        "conflictReason": reason if changes.reworded else None,
        "hazards": list(changes.lines) if changes.reworded else [],
        "refusal": None,
        "edits": [
            {
                "route": ROUTE_NOTES,
                "removeFrames": changes.remove,
                "addMarkers": [
                    {"frame": frame, **changes.want[frame]} for frame in changes.add
                ],
            }
        ],
        "warnings": list(changes.lines),
        "group": None,
        "summary": "markers updated",
        "own": True,
        "lengthDelta": 0,
        "structure": None,
        "transitionChanged": False,
    }


def markers_reworded(
    baseline_view: Mapping[str, Any], current_view: Mapping[str, Any]
) -> bool:
    """True when markers were added, removed or renamed, not only moved."""

    def words(view: Mapping[str, Any]) -> dict[Any, Any]:
        return {
            marker.get("id"): (
                marker.get("name"),
                str(marker.get("note")).replace(f"frame {marker.get('frame')}", ""),
            )
            for marker in view.get("markers") or ()
        }

    return words(baseline_view) != words(current_view)


def marker_gaps(
    manifest: Mapping[str, Any], view: Mapping[str, Any], current: Any
) -> list[str]:
    """What an update leaves undone about the script's own timeline markers."""
    if marker_facts(manifest) == marker_facts(current.manifest) and (
        not markers_reworded(view, current.view)
    ):
        return []
    return ["Some script markers are not at the current script yet."]


def transition_gaps(
    plans: Sequence[Mapping[str, Any]],
    chosen: Collection[str],
    manifest: Mapping[str, Any],
    current_manifest: Mapping[str, Any],
) -> list[str]:
    """Chosen rows whose script transition is still the earlier one."""

    def cuts(value: Mapping[str, Any], row: str) -> dict[str, Any]:
        return {
            plan["id"]: _relative(plan)
            for plan in value.get("transitions", [])
            if row in (plan.get("fromRowId"), plan["toRowId"])
        }

    return [
        f"The transition on {plan['label']}'s cut is not at the current script yet."
        for plan in plans
        if plan["rowId"] in chosen
        and cuts(manifest, plan["rowId"]) != cuts(current_manifest, plan["rowId"])
    ]


class Evaluation:
    """What applying one set of chosen rows would do, worked out before any write.

    ``plans`` are the plan entries for the timeline those rows leave behind,
    ``blockers`` the reasons it cannot be done, and ``moved_along`` the rows
    that are not chosen but have to move or stretch to make room.
    """

    def __init__(
        self,
        plans: Sequence[dict[str, Any]],
        blockers: Sequence[str],
        chosen: Collection[str],
    ) -> None:
        self.plans = list(plans)
        self.extra: dict[str, Any] = {}
        self.blockers = list(blockers)
        self.chosen = frozenset(chosen)
        self.moved_along = [
            {"rowId": plan["rowId"], "label": plan["label"], "summary": plan["summary"]}
            for plan in plans
            if plan["rowId"] not in self.chosen and plan["edits"]
        ]


Evaluate = Callable[[frozenset[str]], Evaluation]
SELECTION_KINDS = ("independent", "together", "follows", "refused")


def analyze_selection(
    plans: Sequence[dict[str, Any]],
    evaluate: Evaluate,
    *,
    together_reason: str | None,
    units: Mapping[str, tuple[tuple[str, ...], str]] | None = None,
) -> None:
    """Say, for each changed row, how it can be chosen. Nothing is written.

    ``evaluate`` plans one set of chosen rows against the live timeline.
    A row is *independent* when choosing it alone works, with the rows that
    only have to move along disclosed. ``units`` are rows that are one change,
    such as a moved passage, and must be chosen *together*. So must every
    changed row when something placed by frame follows the whole timeline's
    length (``together_reason``). A row whose only change is a consequence of
    another row's length *follows* it. A row is *refused* with the reason when
    choosing it alone cannot work; ``layout`` marks a refusal that comes from
    where other clips would end up, which choosing more rows may cure.
    """
    by_id = {plan["rowId"]: plan for plan in plans}
    # Refused as part of the whole script, not only when tried alone.
    refused_at_first = {plan["rowId"] for plan in plans if plan["refusal"]}
    for plan in plans:
        plan["selection"] = {
            "kind": "refused"
            if plan["refusal"]
            else "pending"
            if plan["own"]
            else "follows"
        }
    # A row with no clip to change stands in nobody's way.
    changing = [
        plan for plan in plans if plan["own"] and plan["refusal"] != NOTHING_TO_UPDATE
    ]
    together = bool(together_reason) and any(
        plan["lengthDelta"] or plan["structure"]
        for plan in changing
        if plan["refusal"] is None
    )
    unit_of: dict[str, tuple[tuple[str, ...], str]] = {
        plan["rowId"]: ((plan["rowId"],), "") for plan in changing
    }
    for row, (members, reason) in (units or {}).items():
        present = tuple(member for member in members if member in unit_of)
        if row in unit_of and len(present) > 1:
            unit_of[row] = present, reason
    # A refusal against the whole script's layout does not stop a row that
    # works in its own layout, so a refused row is tried alone too, unless the
    # script changes a transition on its cut (a transition sits on two rows
    # and is never applied by one of them).
    alone = [
        plan
        for plan in changing
        if not (together and (plan["lengthDelta"] or plan["structure"]))
        and not (
            plan["refusal"] and plan["transitionChanged"] and not plan["structure"]
        )
    ]
    singles: dict[str, Evaluation] = {}
    for plan in alone:
        if plan["rowId"] not in singles:
            members = unit_of[plan["rowId"]][0]
            result = evaluate(frozenset(members))
            singles.update(dict.fromkeys(members, result))
    for row, result in singles.items():
        plan = by_id[row]
        members, reason = unit_of[row]
        refused_before = plan["refusal"] is not None
        mine = next((p for p in result.plans if p["rowId"] == row), None)
        if mine is not None and mine["refusal"] is not None:
            # Its own change cannot be applied; it is not a row that follows.
            if not refused_before:
                plan["refusal"], plan["edits"] = mine["refusal"], []
            plan["selection"] = {"kind": "refused"}
            continue
        own_refusals = [
            p for p in result.plans if p["rowId"] in members and p["refusal"]
        ]
        if len(members) > 1 and (own_refusals or result.blockers):
            plan["refusal"] = (
                f"{own_refusals[0]['label']} goes with it ({reason}) and cannot "
                f"be updated: {own_refusals[0]['refusal']}"
                if own_refusals
                else result.blockers[0]
            )
            plan["edits"] = []
            plan["selection"] = {"kind": "refused", "layout": not own_refusals}
            continue
        if result.blockers and (plan["structure"] or (mine and mine["edits"])):
            if not refused_before or plan["structure"]:
                plan["refusal"], plan["edits"] = result.blockers[0], []
            plan["selection"] = {"kind": "refused", "layout": True}
            continue
        if mine is None and result.blockers and not result.extra:
            # The timeline this row would leave could not even be described.
            if not refused_before:
                plan["refusal"], plan["edits"] = result.blockers[0], []
            plan["selection"] = {"kind": "refused", "layout": True}
            continue
        # One row of a moved passage can land where it already was.
        carried = len(members) > 1 and any(
            p["rowId"] in members and p["edits"] for p in result.plans
        )
        if (mine is None or not mine["edits"]) and not carried:
            if not refused_before:
                drivers = [
                    other
                    for other, outcome in singles.items()
                    if other != row
                    and any(m["rowId"] == row for m in outcome.moved_along)
                ]
                plan["selection"] = {"kind": "follows", "with": drivers}
            continue
        # Conflicts depend on where the row's neighbours end up, so they are
        # taken from the plan for this row chosen alone.
        for key in ("state", "conflict", "conflictReason", "hazards", "warnings"):
            plan[key] = (mine or plan)[key]
        plan["refusal"], plan["edits"] = None, mine["edits"] if mine else []
        moves = [m for m in result.moved_along if m["rowId"] not in members]
        plan["selection"] = (
            {
                "kind": "together",
                "with": [member for member in members if member != row],
                "reason": reason,
                "moves": moves if row == members[0] else [],
            }
            if len(members) > 1
            else {"kind": "independent", "moves": moves}
        )
    # Rows that cannot be done alone may still fit with the others, as when one
    # gets longer and another shorter under the same music.
    curable = {
        plan["rowId"]
        for plan in changing
        if plan["refusal"] and plan["rowId"] not in refused_at_first
    }
    if not together:
        _fit_together(changing, curable, unit_of, evaluate)
        return
    # Everything placed by frame follows the whole timeline, so the rows that
    # change length go with every changed row that has a change of its own.
    # Look at the whole group now, so a group that cannot be done is shown
    # refused before anything is offered.
    group = [
        plan
        for plan in changing
        if plan["selection"]["kind"] != "follows" or plan["lengthDelta"]
    ]
    everyone = [plan["rowId"] for plan in group]
    blocked = [
        plan for plan in group if plan["refusal"] and plan["rowId"] not in curable
    ]
    reasons = [f"{blocked[0]['label']} cannot be updated"] if blocked else []
    whole: dict[str, dict[str, Any]] = {}
    along: list[dict[str, Any]] = []
    if not reasons:
        result = evaluate(frozenset(everyone))
        reasons = result.blockers[:1]
        whole = {plan["rowId"]: plan for plan in result.plans}
        along = result.moved_along
    for plan in group:
        if plan["rowId"] in curable:
            if reasons:
                continue  # It keeps its own reason.
        elif plan["refusal"] is not None or not (
            plan["lengthDelta"] or plan["structure"]
        ):
            continue
        if reasons:
            plan["refusal"] = (
                f"{together_reason}, so every changed row is updated "
                f"together, and that cannot be done: {reasons[0]}"
            )
            plan["edits"] = []
            plan["selection"] = {"kind": "refused"}
        else:
            # As above: what conflicts depends on where the neighbours end up.
            for key in ("state", "conflict", "conflictReason", "hazards", "warnings"):
                plan[key] = whole.get(plan["rowId"], plan)[key]
            if plan["rowId"] in curable:
                plan["refusal"] = None
                plan["edits"] = whole.get(plan["rowId"], plan)["edits"]
            others = [row for row in everyone if row != plan["rowId"]]
            plan["selection"] = (
                {"kind": "together", "with": others, "reason": together_reason}
                if others
                else {"kind": "independent"}
            )
            # Say once, on the first of them, which rows move along.
            plan["selection"]["moves"], along = along, []


def _fit_together(
    changing: Sequence[dict[str, Any]],
    curable: set[str],
    unit_of: Mapping[str, tuple[tuple[str, ...], str]],
    evaluate: Evaluate,
) -> None:
    """Offer rows refused alone with the fewest others that make them work.

    Rows that are one change (``unit_of``) are only ever tried whole. A row in
    conflict is tried last, because "all safe rows" never includes it.
    """
    if not curable:
        return
    able = [
        plan
        for plan in changing
        if plan["rowId"] in curable
        or (plan["refusal"] is None and plan["selection"]["kind"] != "follows")
    ]
    for tried in ([plan for plan in able if not plan["conflict"]], able):
        rows = {plan["rowId"] for plan in tried}
        units = {unit_of[row][0] for row in rows if rows.issuperset(unit_of[row][0])}
        rows = {row for unit in units for row in unit}
        if len(units) < 2 or not curable & rows or evaluate(frozenset(rows)).blockers:
            continue
        for plan in tried:
            row = plan["rowId"]
            if row not in curable & rows:
                continue
            others = [
                unit_of[other["rowId"]][0] for other in tried if other["rowId"] in rows
            ]
            needed = _fewest(
                rows,
                [unit for unit in dict.fromkeys(others) if row not in unit],
                evaluate,
            )
            result = evaluate(needed)
            mine = next((p for p in result.plans if p["rowId"] == row), plan)
            for key in ("state", "conflict", "conflictReason", "hazards", "warnings"):
                plan[key] = mine[key]
            alone = str(plan["refusal"]).rstrip(".")
            plan["refusal"], plan["edits"] = None, mine["edits"]
            plan["selection"] = {
                "kind": "together",
                "with": [p["rowId"] for p in tried if p["rowId"] in needed - {row}],
                "reason": f"it cannot be done alone: {alone}",
                "moves": result.moved_along,
            }
        return


def _fewest(
    rows: Collection[str], units: Sequence[tuple[str, ...]], evaluate: Evaluate
) -> frozenset[str]:
    """``rows`` without the units it works without, dropping halves at a time."""
    kept = frozenset(rows)
    waiting = [list(units)] if units else []
    while waiting:
        chunk = waiting.pop()
        fewer = kept - {row for unit in chunk for row in unit}
        if not evaluate(fewer).blockers:
            kept = fewer
        elif len(chunk) > 1:
            half = len(chunk) // 2
            waiting += [chunk[:half], chunk[half:]]
    return kept


def _name(plan: Mapping[str, Any]) -> str:
    """What to type to choose a row: its number, or ``was3`` for a removed one."""
    if plan["rowId"] == NOTES_ROW:
        return "notes"
    number = str(plan["label"]).split("“")[0].strip()
    if number.startswith("Removed row"):
        # Its old number, because the current script no longer counts it.
        return "was" + number.rpartition(" ")[2].rstrip(")")
    return number.removeprefix("Row ")


def settle_safe(
    plans: Sequence[Mapping[str, Any]], evaluate: Evaluate
) -> tuple[list[str], dict[str, str]]:
    """The safe rows that work together, and why each other one is left out.

    Rows that are fine alone can still get in each other's way. Everything is
    tried first; if that fails, changes are added in script order and one that
    does not fit is left out, so it never blocks the rest.
    """
    wanted = choose_rows(plans, "safe")
    if not wanted or not evaluate(frozenset(wanted)).blockers:
        return wanted, {}
    by_id = {plan["rowId"]: plan for plan in plans}
    kept: list[str] = []
    left_out: dict[str, str] = {}
    for row in wanted:
        if row in kept or row in left_out:
            continue
        selection = by_id[row].get("selection", {})
        unit = [row]
        if selection.get("kind") == "together":
            unit += selection["with"]
        blockers = evaluate(frozenset([*kept, *unit])).blockers
        if blockers:
            left_out.update(dict.fromkeys(unit, blockers[0]))
        else:
            kept += unit
    return [row for row in wanted if row in kept], left_out


def choose_rows(
    plans: Sequence[Mapping[str, Any]],
    choice: Sequence[str] | str | None,
    *,
    exact_ids: bool = False,
) -> list[str]:
    """Turn "all safe rows" or named rows into row IDs. Empty means do nothing.

    Named rows may be given as the row number shown in the plan or as the row
    ID. A row in conflict is included only when named. A refused row can never
    be chosen, and rows that must travel together are chosen together.
    """
    if choice is None:
        return []
    if isinstance(choice, str):
        if choice != "safe":
            raise UpdatePlanError("choose named rows or all safe rows")
        eligible = {
            plan["rowId"]
            for plan in plans
            if plan["refusal"] is None
            and not plan["conflict"]
            and plan.get("selection", {}).get("kind") != "follows"
            and plan.get("own", True)
        }
        # "All safe rows" never includes a row in conflict, so a group waits.
        safe: list[str] = []
        for plan in plans:
            selection = plan.get("selection", {})
            if plan["rowId"] in eligible and not (
                selection.get("kind") == "together"
                and not set(selection["with"]) <= eligible
            ):
                safe.append(plan["rowId"])
        return safe
    by_name: dict[str, Mapping[str, Any]] = {}
    for plan in plans:
        by_name[plan["rowId"]] = plan
        if not exact_ids:
            by_name[_name(plan)] = plan
            if plan["rowId"] == NOTES_ROW:
                by_name[plan["label"]] = plan
    chosen: list[str] = []
    for name in choice:
        found = by_name.get(
            name if exact_ids else name.strip().removeprefix("Row ").strip()
        )
        if found is None:
            raise UpdatePlanError(f"row {name!r} is not in the update plan")
        # Rows whose lengths cancel out can work together when neither works
        # alone. The whole choice is checked before anything is written.
        several = len(choice) > 1 and found.get("selection", {}).get("layout")
        if found["refusal"] is not None and not several:
            raise UpdatePlanError(
                f"{found['label']} cannot be updated: {found['refusal']}"
            )
        selection = found.get("selection", {})
        if selection.get("kind") == "follows" or not found.get("own", True):
            raise UpdatePlanError(
                f"{found['label']} has no change of its own; it moves when the "
                "rows before it change"
                + (
                    ". Choose "
                    + ", ".join(by_name[row]["label"] for row in selection["with"])
                    if selection.get("with")
                    else ""
                )
            )
        if found["rowId"] in chosen:
            raise UpdatePlanError(f"{found['label']} was named twice")
        chosen.append(found["rowId"])
    # The #328 record applies rows in plan order, whatever order they were named.
    order = [plan["rowId"] for plan in plans]
    chosen.sort(key=order.index)
    for row in chosen:
        together = by_name[row].get("selection", {})
        missing = [r for r in together.get("with", ()) if r not in chosen]
        if together.get("kind") == "together" and missing:
            raise UpdatePlanError(
                f"{by_name[row]['label']} must be updated together with other "
                f"rows ({together['reason']}). Also name: "
                + ", ".join(by_name[r]["label"] for r in missing)
            )
    return chosen


def is_structural(evaluation: Evaluation | None) -> bool:
    """True when a selection moves or resizes clips, not only swaps pictures."""
    return evaluation is not None and any(
        edit["route"] in {ROUTE_RETIME, ROUTE_TRANSITION, ROUTE_PLACE, ROUTE_REMOVE}
        for plan in evaluation.plans
        for edit in plan["edits"]
    )


def freeze_plan(
    plans: Sequence[Mapping[str, Any]],
    selected: Sequence[str],
    *,
    source: str,
    target: str,
    baseline: str,
    evaluation: Evaluation | None = None,
) -> dict[str, Any]:
    """The #328 frozen plan: selected, skipped and blocked rows with one hash.

    ``plans`` is what was shown. ``evaluation`` is the plan for exactly the
    chosen rows; when it moves or resizes clips, those edits, including the
    rows that only move along, are one change with one receipt.
    """
    if not selected or not all(
        isinstance(value, str) and value for value in (source, target, baseline)
    ):
        raise UpdatePlanError("a selection and its context are required")
    known = {plan["rowId"]: plan for plan in plans}
    if (
        len(set(selected)) != len(selected)
        or any(
            row not in known or known[row]["refusal"] is not None for row in selected
        )
        or LENGTH_CHANGE in known
    ):
        raise UpdatePlanError("unknown, duplicate or refused selection")
    if is_structural(evaluation):
        assert evaluation is not None
        changes: list[dict[str, Any]] = [
            {
                "change": {
                    "id": LENGTH_CHANGE,
                    "order": 0,
                    "kind": "structural",
                    "edits": [
                        {
                            "rowId": plan["rowId"],
                            "role": (
                                "chosen" if plan["rowId"] in selected else "moves along"
                            ),
                            **edit,
                        }
                        for plan in evaluation.plans
                        for edit in plan["edits"]
                    ],
                    "blocked": None,
                },
                "disposition": "selected",
            }
        ]
        for plan in plans:
            if plan["rowId"] in selected or (
                plan["refusal"] is None
                and (
                    not plan.get("own", True)
                    or plan.get("selection", {}).get("kind") == "follows"
                )
            ):
                continue  # In the length change, or nothing of its own to do.
            changes.append(
                {
                    "change": {
                        "id": plan["rowId"],
                        "order": len(changes),
                        "kind": "cut" if plan["refusal"] is None else "structural",
                        "edits": [{"route": "none"}],
                        "blocked": plan["refusal"],
                    },
                    "disposition": (
                        "blocked" if plan["refusal"] is not None else "skipped"
                    ),
                }
            )
        body = {
            "version": 1,
            "source": source,
            "target": target,
            "baseline": baseline,
            "changes": changes,
        }
        return {**body, "hash": outbound_hash(body)}
    changes = []
    for order, plan in enumerate(plans):
        change = {
            "id": plan["rowId"],
            "order": order,
            "kind": "cut" if plan["refusal"] is None else "structural",
            "edits": [dict(edit) for edit in plan["edits"]] or [{"route": "none"}],
            "blocked": plan["refusal"],
        }
        disposition = (
            "blocked"
            if plan["refusal"] is not None
            else "selected"
            if plan["rowId"] in selected
            else "skipped"
        )
        changes.append({"change": change, "disposition": disposition})
    body = {
        "version": 1,
        "source": source,
        "target": target,
        "baseline": baseline,
        "changes": changes,
    }
    return {**body, "hash": outbound_hash(body)}


def start_attempt(plan: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "version": 1,
        "plan": dict(plan),
        "outcomes": [
            {
                "change": item["change"]["id"],
                "status": (
                    "unattempted"
                    if item["disposition"] == "selected"
                    else item["disposition"]
                ),
                "receipt": None,
                "error": None,
            }
            for item in plan["changes"]
        ],
        "baseline": plan["baseline"],
        "current": plan["baseline"],
        "completed": False,
    }


def record_outcome(
    attempt: Mapping[str, Any],
    change_id: str,
    status: str,
    *,
    after: str | None = None,
    error: str | None = None,
) -> dict[str, Any]:
    """Return the attempt with one row's outcome set, keeping #328's invariants.

    ``verified`` needs the target fingerprint read back after the change and
    advances ``current``. The baseline advances only when every selected row is
    verified.
    """
    if status not in {"uncertain", "failed", "verified"}:
        raise UpdatePlanError("invalid outcome status")
    plan = attempt["plan"]
    current = attempt["current"]
    receipt = None
    if status == "verified":
        if not after or after == current:
            raise UpdatePlanError("a verified change needs a new target fingerprint")
        receipt = {
            "plan": plan["hash"],
            "change": change_id,
            "target": plan["target"],
            "before": current,
            "after": after,
        }
        current = after
    outcomes = []
    found = False
    for outcome in attempt["outcomes"]:
        if outcome["change"] == change_id:
            if outcome["status"] not in {"unattempted", "uncertain"}:
                raise UpdatePlanError("this row already has a final outcome")
            found = True
            outcome = {
                "change": change_id,
                "status": status,
                "receipt": receipt,
                "error": error,
            }
        outcomes.append(dict(outcome))
    if not found:
        raise UpdatePlanError("outcome is for a row outside the plan")
    completed = all(
        outcome["status"] in {"verified", "skipped", "blocked"} for outcome in outcomes
    )
    return {
        "version": 1,
        "plan": plan,
        "outcomes": outcomes,
        "baseline": current if completed else plan["baseline"],
        "current": current,
        "completed": completed,
    }


def _moves(moves: Sequence[Mapping[str, str]]) -> list[str]:
    """Rows that slide, with a long stretch that moves alike on one line."""
    groups: list[list[Mapping[str, str]]] = []
    for item in moves:
        counted = item["label"].startswith("Row ")  # A removed row has no number.
        if (
            groups
            and counted
            and groups[-1][0]["label"].startswith("Row ")
            and groups[-1][0]["summary"] == item["summary"]
        ):
            groups[-1].append(item)
        else:
            groups.append([item])
    lines = []
    for group in groups:
        if len(group) < 4:
            lines += [f"{item['label']} ({item['summary']})" for item in group]
        else:
            first, last = (group[i]["label"].split("“")[0].strip() for i in (0, -1))
            lines.append(
                f"{first} to {last}, {len(group)} rows ({group[0]['summary']})"
            )
    return lines


def render_plan(plans: Sequence[Mapping[str, Any]], gaps: Sequence[str]) -> str:
    """The plain-language plan shown before anything is changed."""
    if not plans and not gaps:
        return "The script change does not affect any row of this timeline."
    analysed = any("selection" in plan for plan in plans)
    shown = [
        plan
        for plan in plans
        if plan.get("selection", {}).get("kind") != "follows"
        or plan["refusal"] is not None
    ]
    safe = [p for p in shown if p["refusal"] is None and not p["conflict"]]
    conflict = [p for p in shown if p["refusal"] is None and p["conflict"]]
    refused = [p for p in shown if p["refusal"] is not None]
    lengthy = analysed and any(p.get("group") == ROUTE_RETIME for p in plans)
    lines: list[str] = []
    if lengthy:
        lines.append(
            "Rows move or change length. Each row below can be chosen on its "
            "own unless it says it must go with others; the rows after it move "
            "in place and keep their finishing."
        )
    if safe:
        lines.append(
            "Safe to update:"
            if lengthy
            else "Safe to update (the picture is swapped in place):"
        )
        for plan in safe:
            detail = f": {plan['summary']}" if lengthy else ""
            if plan.get("structure") == "removed":
                detail += f" (to name it, use {_name(plan)})"
            lines.append(f"  {plan['label']}{detail}")
            selection = plan.get("selection", {})
            if selection.get("kind") == "together":
                names = ", ".join(
                    next(p["label"] for p in plans if p["rowId"] == row)
                    for row in selection["with"]
                )
                lines.append(
                    f"    Must be chosen together with {names}: {selection['reason']}."
                )
            lines.extend(
                f"    Also moves: {line}" for line in _moves(selection.get("moves", ()))
            )
            lines.extend(f"    Note: {warning}" for warning in plan["warnings"])
    if conflict:
        lines.append("In conflict (updated only if you name the row):")
        for plan in conflict:
            lines.append(f"  {plan['label']}: {plan['conflictReason']}")
            lines.extend(f"    Hazard: {hazard}" for hazard in plan["hazards"])
    if refused:
        lines.append("Refused (VERA will not change these):")
        lines.extend(f"  {plan['label']}: {plan['refusal']}" for plan in refused)
    waiting = [plan for plan in plans if plan.get("leftOut")]
    if waiting:
        lines.append(
            "All safe rows leaves these out, because they do not fit with the others:"
        )
        lines.extend(f"  {plan['label']}: {plan['leftOut']}" for plan in waiting)
    lines.extend(f"Not updated: {gap}" for gap in gaps)
    return "\n".join(lines)


def build_report(
    plans: Sequence[Mapping[str, Any]],
    gaps: Sequence[str],
    attempt: Mapping[str, Any] | None,
    *,
    archive_name: str | None,
    kept: Sequence[str],
    not_checked: Sequence[str],
    status: str,
    chosen: Sequence[str] = (),
    moved_along: Sequence[Mapping[str, str]] = (),
    baseline_saved: bool = True,
) -> dict[str, Any]:
    """What happened, row by row. ``status`` is unchanged, updated or uncertain.

    ``chosen`` and ``moved_along`` name the rows of a length change: the first
    were updated, the second only moved or stretched to make room.
    """
    outcomes = (
        {outcome["change"]: outcome["status"] for outcome in attempt["outcomes"]}
        if attempt is not None
        else {}
    )
    along = {item["rowId"] for item in moved_along}
    updated, moved, out_of_sync, refused, uncertain = [], [], [], [], []
    for plan in plans:
        row = plan["rowId"]
        entry = {"rowId": row, "label": plan["label"]}
        in_length_change = row in chosen or row in along
        follows = plan.get("selection", {}).get("kind") == "follows"
        outcome = outcomes.get(row)
        if outcome is None and in_length_change:
            outcome = outcomes.get(LENGTH_CHANGE)
        if plan["refusal"] is not None:
            refused.append({**entry, "reason": plan["refusal"]})
            # Its change was refused, but it still slid with the others.
            if row in along and status == "updated":
                moved.append(entry)
            elif row in along and status == "uncertain":
                uncertain.append(entry)
        elif outcome == "verified" and status == "updated":
            if row in chosen:
                updated.append(entry)
            elif plan.get("own", True) and not follows:
                # Its own change was not chosen; it only moved to make room.
                out_of_sync.append(
                    {
                        **entry,
                        "reason": "Not chosen for this update; it moved to "
                        "make room for the rows that were.",
                    }
                )
            else:
                moved.append(entry)
        elif outcome in {"uncertain", "failed", "verified"}:
            uncertain.append(entry)
        elif (not plan.get("own", True) or follows) and not in_length_change:
            continue  # Nothing of its own changed and nothing moved it.
        else:
            reason = (
                "Chosen, but the update stopped before reaching it."
                if outcome == "unattempted"
                else "In conflict and not named."
                if plan["conflict"]
                else f"Left out: {plan['leftOut']}."
                if plan.get("leftOut")
                else "Not chosen for this update."
                + (
                    " It moved to make room for the rows that were."
                    if row in along and status == "updated"
                    else ""
                )
            )
            if row in along and status == "updated":
                moved.append(entry)  # It moved even though its own change waits.
            out_of_sync.append({**entry, "reason": reason})
    # A row the whole script leaves in place can still move for this choice.
    for item in moved_along:
        if all(plan["rowId"] != item["rowId"] for plan in plans):
            entry = {"rowId": item["rowId"], "label": item["label"]}
            if status == "updated":
                moved.append(entry)
            elif status == "uncertain":
                uncertain.append(entry)
    return {
        "schemaVersion": "vera-timeline-update-report/v1",
        "status": status,
        "archiveTimeline": archive_name,
        "rowsUpdated": updated,
        "rowsMovedAlong": moved,
        "rowsOutOfSync": out_of_sync,
        "rowsRefused": refused,
        "rowsUncertain": uncertain,
        "notUpdated": list(gaps),
        "handWorkKept": list(kept),
        "handWorkNotChecked": list(not_checked),
        "baselineSaved": status == "updated" and baseline_saved,
        "baselineComplete": status == "updated"
        and not out_of_sync
        and not refused
        and not gaps,
    }


def render_report(report: Mapping[str, Any]) -> str:
    lines: list[str] = []
    if report["status"] == "unchanged":
        lines.append("Nothing was changed in Resolve.")
    elif report["status"] == "uncertain":
        lines.append(
            f"STOPPED: a change to Resolve could not be confirmed. {AFTER_A_STOP}"
        )
    if report["archiveTimeline"]:
        lines.append(f"Archive copy kept as: {report['archiveTimeline']}")
    if report.get("retainedMediaPaths"):
        lines.append(
            "Keep these media files from earlier updates; Resolve still uses them:"
        )
        lines.extend(f"  {path}" for path in report["retainedMediaPaths"])
    for title, key in (
        ("Updated", "rowsUpdated"),
        (
            "Moved or stretched to make room",
            "rowsMovedAlong",
        ),
        ("Could not be confirmed", "rowsUncertain"),
        ("Left out of sync with the script", "rowsOutOfSync"),
        ("Refused", "rowsRefused"),
    ):
        rows = report[key]
        if rows:
            lines.append(f"{title}:")
            for row in rows:
                reason = f": {row['reason']}" if "reason" in row else ""
                lines.append(f"  {row['label']}{reason}")
    lines.extend(f"Not updated: {gap}" for gap in report["notUpdated"])
    lines.extend(f"Production note. {line}" for line in report.get("noteChanges", []))
    lines.extend(f"Note: {warning}" for warning in report.get("warnings", []))
    if report["handWorkKept"]:
        lines.append("Checked unchanged on every clip VERA did not touch:")
        lines.extend(f"  {item}" for item in report["handWorkKept"])
    if report["handWorkNotChecked"]:
        lines.append("VERA cannot read these, so they were not checked:")
        lines.extend(f"  {item}" for item in report["handWorkNotChecked"])
    if report["status"] == "updated":
        lines.append(
            "Use this update's folder as the baseline next time."
            if report["baselineComplete"]
            else "This update's folder has no baseline, so it cannot start the "
            "next update."
            if not report["baselineSaved"]
            else "Some rows are still out of sync with the script. Use this "
            "update's folder as the baseline next time; it remembers them."
        )
    return "\n".join(lines)
