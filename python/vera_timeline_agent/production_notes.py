"""Production-note comments as point markers on the Resolve timeline (#1280).

The compiler gives each frozen note one ``script_marker`` whose event ID holds
only the script and the comment thread. This module recognises those events,
and works out how VERA's own note markers on a finished timeline must change.
A marker without VERA's note stamp is never read as a note.
"""

from __future__ import annotations

import json
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from .presenter_warning_validation import _stable_compiler_id

# The one colour reserved for production notes; VERA's comments show them green.
NOTE_COLOR = "GREEN"
# Stands in for a row ID in an update's plan, record and next baseline.
NOTES_ROW = "production-notes"
STAMP_KEY = "productionNote"
_LIVE_COLOR = NOTE_COLOR.capitalize()


def note_event_id(document_id: str, thread_id: str) -> str:
    return _stable_compiler_id(f"production-note:{document_id}:{thread_id}")


def is_note_event(event: Mapping[str, Any]) -> bool:
    """Whether a compiled event is a production note, by recomputing its ID."""
    marker = event.get("marker")
    return (
        event.get("kind") == "script_marker"
        and isinstance(marker, Mapping)
        and event["eventId"]
        == note_event_id(
            str(event["provenance"]["documentId"]), str(marker.get("supportingItemId"))
        )
    )


def split_markers(
    view: Mapping[str, Any],
) -> tuple[list[Mapping[str, Any]], list[Mapping[str, Any]]]:
    """A delivery view's production notes, and its other script markers."""
    notes: list[Mapping[str, Any]] = []
    others: list[Mapping[str, Any]] = []
    for marker in view.get("markers", []):
        (notes if is_note_event(marker["provenance"]) else others).append(marker)
    return notes, others


def note_title(note: str) -> str:
    """The first nonempty line, which names the Resolve marker."""
    return next(
        (line.strip() for line in note.splitlines() if line.strip()),
        "Production note",
    )


def omitted_note_warnings(report: Mapping[str, Any]) -> tuple[str, ...]:
    """What a build says about notes it left out."""
    return tuple(
        str(diagnostic["message"])
        for diagnostic in report.get("diagnostics", [])
        if diagnostic.get("code") == "PRODUCTION_NOTE_OMITTED"
    )


def same_timing(first: Mapping[str, Any], second: Mapping[str, Any]) -> bool:
    """Whether every spoken word and picture keeps its time between two builds."""

    def timing(manifest: Mapping[str, Any]) -> list[str]:
        return sorted(
            json.dumps(
                [
                    event["kind"],
                    event["trackId"],
                    event["provenance"].get("blockId"),
                    event["recordRange"],
                    event["provenance"].get("timingMapHash"),
                ],
                sort_keys=True,
            )
            for event in manifest["events"]
            if event["kind"] not in {"script_marker", "music", "row_audio"}
        )

    return timing(first) == timing(second)


def _live_id(marker: Any) -> str | None:
    """The event ID in VERA's production-note stamp, or none for any other marker."""
    data = marker.get("customData") if isinstance(marker, Mapping) else None
    try:
        parsed = json.loads(data) if isinstance(data, str) and data else None
    except ValueError:
        return None
    if isinstance(parsed, dict) and parsed.get(STAMP_KEY) is True:
        event_id = parsed.get("v2EventId")
        return event_id if isinstance(event_id, str) else None
    return None


def _by_frame(markers: Any) -> dict[int, Mapping[str, Any]]:
    """Resolve gives frames as numbers; a snapshot keeps them as text."""
    if not isinstance(markers, Mapping):
        raise ValueError("timeline markers are unreadable")
    return {int(float(frame)): marker for frame, marker in markers.items()}


def without_notes(markers: Any) -> Any:
    if not isinstance(markers, Mapping):
        return markers
    return {frame: mark for frame, mark in markers.items() if _live_id(mark) is None}


def live_note_markers(markers: Any) -> dict[int, Mapping[str, Any]]:
    return {
        frame: marker
        for frame, marker in _by_frame(markers).items()
        if _live_id(marker) is not None
    }


def _words(marker: Mapping[str, Any]) -> tuple[Any, Any, Any]:
    return marker.get("color"), marker.get("name"), marker.get("note")


def _written(marker: Mapping[str, Any]) -> tuple[Any, Any, Any]:
    """What VERA writes in Resolve for a delivery-view marker."""
    return _LIVE_COLOR, marker["name"], marker["note"]


@dataclass
class NoteChanges:
    """What must happen to VERA's note markers, and what to tell the editor."""

    want: dict[int, dict[str, Any]] = field(default_factory=dict)
    remove: list[int] = field(default_factory=list)
    add: list[int] = field(default_factory=list)
    lines: list[str] = field(default_factory=list)
    reworded: list[str] = field(default_factory=list)

    def __bool__(self) -> bool:
        return bool(self.remove or self.add)

    def take_off(self, timeline: Any) -> None:
        for frame in self.remove:
            if not timeline.DeleteMarkerAtFrame(frame):
                raise RuntimeError("could not remove a production-note marker")

    def put_on(self, timeline: Any) -> None:
        for frame in self.add:
            mark = self.want[frame]
            if not timeline.AddMarker(
                frame,
                mark["color"],
                mark["name"],
                mark["note"],
                mark["duration"],
                mark["customData"],
            ):
                raise RuntimeError("could not add a production-note marker")

    def problems(self, markers: Any) -> list[str]:
        """Compare the note markers read back with the ones that should be there."""
        found = {
            frame: (*_words(mark), mark.get("customData"))
            for frame, mark in _by_frame(markers).items()
            if _live_id(mark) is not None
        }
        wanted = {
            frame: (*_words(mark), mark["customData"])
            for frame, mark in self.want.items()
        }
        return [] if found == wanted else ["production-note markers did not read back"]


def plan_note_changes(
    live_markers: Any,
    old: Sequence[Mapping[str, Any]],
    new: Sequence[Mapping[str, Any]],
    *,
    stamps: Mapping[str, str],
    duration: int,
    taken: Collection[int],
    retiming: bool = False,
) -> NoteChanges:
    """How the live note markers must change to match the current script.

    ``taken`` holds the frames every other marker will have. A note that did not
    change stays as the editor left it, also when that is deleted; if only its
    place changed it moves with the editor's own wording and colour. A length
    change (``retiming``) carries it as far as its words go, so a marker the
    editor shifted keeps its distance. Otherwise a new place is a new anchor.
    """
    live: dict[str, list[tuple[int, Mapping[str, Any]]]] = {}
    by_frame = _by_frame(live_markers)
    for frame, mark in sorted(by_frame.items()):
        event_id = _live_id(mark)
        if event_id is not None:
            live.setdefault(event_id, []).append((frame, mark))
    before = {marker["id"]: marker for marker in old}
    for event_id, places in live.items():
        # VERA wrote one. Among copies, that is the one nearest its own frame.
        was = before.get(event_id)
        if was is not None:
            home = int(was["frame"])
            nearest = min(places, key=lambda place: abs(place[0] - home))
            live[event_id] = [nearest, *(p for p in places if p is not nearest)]
    changes = NoteChanges()
    placed: list[tuple[bool, int, dict[str, Any]]] = []

    def reword_check(event_id: str, title: str) -> None:
        for _, copy in live[event_id][1:]:
            changes.lines.append(f"Removed a second copy: “{copy.get('name')}”")
        # Without VERA's own earlier wording, assume the editor's hand was in it.
        was = before.get(event_id)
        if any(
            was is None or _words(mark) != _written(was) for _, mark in live[event_id]
        ):
            changes.reworded.append(title)

    for marker in new:
        event_id, was = marker["id"], before.get(marker["id"])
        here = live.get(event_id, [])
        same = was is not None and _written(was) == _written(marker)
        if same and not here:
            continue  # The editor deleted it. An unchanged note does not come back.
        title = f"“{marker['name']}”"
        stays = was is not None and was["frame"] == marker["frame"]
        if same and here:
            frame, mark = here[0]
            color, name, note = _words(mark)
            value = {
                "color": color,
                "name": name,
                "note": note,
                "duration": mark.get("duration", 1),
                "customData": mark["customData"] if stays else stamps[event_id],
            }
            if not stays:
                changes.lines.append(f"Moved: {title}")
            if len(here) > 1:
                reword_check(event_id, title)
        else:
            color, name, note = _written(marker)
            value = {
                "color": color,
                "name": name,
                "note": note,
                "duration": here[0][1].get("duration", 1) if here else 1,
                "customData": stamps[event_id],
            }
            if len(here) == 1 and _words(here[0][1]) == (color, name, note):
                pass  # Already right on the timeline; nothing to tell.
            elif here:
                changes.lines.append(f"Changed: {title}")
                reword_check(event_id, title)
            else:
                changes.lines.append(f"Added: {title}")
        wanted = marker["frame"]
        if here and was is not None and (stays or retiming):
            wanted += here[0][0] - was["frame"]
        placed.append((not stays, min(max(wanted, 0), duration - 1), value))

    current = {marker["id"] for marker in new}
    for event_id in live.keys() - current:
        title = f"“{live[event_id][0][1].get('name')}”"
        changes.lines.append(f"Removed: {title}")
        reword_check(event_id, title)

    # Markers that stay choose first, so a new note never pushes one aside.
    occupied = set(taken)
    for _, wanted, value in sorted(placed, key=lambda item: item[:2]):
        later = range(wanted, max(duration, wanted + 1))
        free = next(
            (f for f in (*later, *range(wanted - 1, -1, -1)) if f not in occupied),
            None,
        )
        if free is None:
            changes.lines.append(f"No free frame, so no marker: “{value['name']}”")
            continue
        occupied.add(free)
        changes.want[free] = value

    def settled(frame: int) -> bool:
        mark, value = by_frame.get(frame), changes.want.get(frame)
        return (
            mark is not None
            and value is not None
            and (*_words(mark), mark.get("customData"))
            == (*_words(value), value["customData"])
        )

    changes.remove = sorted(
        frame for places in live.values() for frame, _ in places if not settled(frame)
    )
    changes.add = sorted(frame for frame in changes.want if not settled(frame))
    changes.lines.sort()
    return changes
