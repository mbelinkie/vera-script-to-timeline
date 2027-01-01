"""#593: which rows a script adds, removes, moves or merges, and choosing some."""

from __future__ import annotations

import re
from typing import Any

import pytest
from vera_timeline_agent.timeline_rows import (
    fixed_music,
    misplaced_hand_moves,
    mixed_document,
    own_span,
    resolve_first,
    row_changes,
    stale_copies,
    with_own_spans,
)

DOCUMENT = "doc-1"


def _script(
    build: str,
    rows: list[tuple[str, str, int]],
    *,
    sections: dict[str, str] | None = None,
) -> tuple[Any, Any, Any]:
    """Rows of (id, picture, frames). ``sections`` puts a heading before a row."""
    sections = sections or {}
    events, view_events, markers, blocks, sources, start = [], [], [], [], {}, 0
    for row, picture, length in rows:
        if row in sections:
            heading = sections[row]
            blocks.append({"type": "section", "id": heading, "title": heading})
            marker = {
                "eventId": f"marker-{heading}",
                "kind": "script_marker",
                "trackId": "mk",
                "trackRole": "marker",
                "provenance": {"documentId": DOCUMENT, "blockId": heading},
                "recordRange": {"startFrame": start, "endFrame": start + 1},
                "marker": {"supportingItemId": heading, "text": heading},
            }
            events.append(marker)
            markers.append(
                {
                    "id": marker["eventId"],
                    "frame": start,
                    "color": "BLUE",
                    "name": "Section",
                    "note": heading,
                    "provenance": marker,
                }
            )
        blocks.append({"type": "visual_only", "id": row, "text": f"About {row}"})
        event = {
            "eventId": f"event-{row}",
            "kind": "primary_visual",
            "trackId": "v",
            "provenance": {
                "documentId": DOCUMENT,
                "blockId": row,
                "sourceId": f"src-{picture}",
                "deliveredSourceHash": f"sha256:{picture}",
            },
            "recordRange": {"startFrame": start, "endFrame": start + length},
            "sourceRange": {"startFrame": 0, "endFrame": length},
        }
        events.append(event)
        view_events.append(
            {
                "id": event["eventId"],
                "sourceId": f"src-{picture}",
                "kind": "primary_visual",
                "trackId": "v",
                "trackKind": "video",
                "recordRange": {"startFrame": start, "durationFrames": length},
                "sourceRange": {"startFrame": 0, "durationFrames": length},
                "v2Event": event,
            }
        )
        sources[f"src-{picture}"] = {
            "id": f"src-{picture}",
            "kind": "video",
            "path": f"Media/Resolved/{picture}.mp4",
            "contentHash": f"sha256:{picture}",
        }
        start += length
    document = {
        "schemaVersion": "script-document/v2",
        "id": DOCUMENT,
        "projectId": "project-1",
        "activeDraft": {"blocks": blocks},
    }
    manifest = {
        "schemaVersion": "timeline-manifest/v2",
        "id": f"manifest-{build}",
        "buildId": build,
        "document": {
            "documentId": DOCUMENT,
            "projectId": "project-1",
            "revision": 1,
            "contentHash": f"sha256:{build}",
        },
        "tracks": [{"id": "v"}, {"id": "mk"}],
        "events": events,
        "transitions": [],
    }
    view = {
        "timeline": {
            "startFrame": 0,
            "durationFrames": start,
            "frameRate": {"numerator": 24, "denominator": 1},
        },
        "tracks": [{"id": "v", "kind": "video", "index": 1, "name": "Video"}],
        "events": view_events,
        "sources": list(sources.values()),
        "markers": markers,
    }
    return document, manifest, view


A, B, C, D = (("a", "a", 10), ("b", "b", 10), ("c", "c", 10), ("d", "d", 10))


def test_a_merged_row_goes_with_the_row_that_took_its_words() -> None:
    def document(rows: dict[str, str]) -> dict[str, Any]:
        value, _, _ = _script("x", [(row, row, 10) for row in rows])
        for block in value["activeDraft"]["blocks"]:
            block["text"] = rows[block["id"]]
        return dict(value)

    before = document({"a": "one", "b": "two", "c": "three", "d": "four"})
    changes = row_changes(before, document({"a": "one two three", "d": "four"}))
    assert changes.removed == {"b", "c"}
    assert {row: set(unit[0]) for row, unit in changes.units.items()} == {
        row: {"a", "b", "c"} for row in "abc"
    }
    assert not row_changes(before, document({"a": "one", "d": "four"})).units
    # Said twice in the row that took them, or merged past a row that was cut:
    # removing the row alone would still lose its words.
    before = document({"a": "go now go", "b": "go", "c": "three", "d": "four"})
    for after, unit in (
        ({"a": "go now go go", "c": "three", "d": "four"}, {"a", "b"}),
        ({"a": "go now go three", "d": "four"}, {"a", "c"}),
    ):
        units = row_changes(before, document(after)).units
        assert {row: set(members) for row, (members, _) in units.items()} == {
            row: unit for row in unit
        }


def _told(*rows: tuple[str, str]) -> dict[str, Any]:
    value, _, _ = _script("x", [(row, row, 10) for row, _ in rows])
    for block, (_, text) in zip(value["activeDraft"]["blocks"], rows, strict=True):
        block["text"] = text
    return dict(value)


@pytest.mark.parametrize(
    ("before", "after", "together"),
    [
        # Joined to the next row, alone and two at once.
        ("a=One. b=Two. c=Three.", "a=One. c=Two. Three.", ["bc"]),
        ("a=One. b=Two. c=Three.", "c=One. Two. Three.", ["abc"]),
        # Split off the end, off the start, and in three.
        ("a=One two. b=Three.", "a=One x=two. b=Three.", ["ax"]),
        ("a=One two. b=Three.", "x=One a=two. b=Three.", ["ax"]),
        ("a=One two six.", "a=One x=two y=six.", ["axy"]),
        # Only some words joined the next or the previous row.
        ("a=One two. b=Three.", "a=One b=two. Three.", ["ab"]),
        ("a=One b=two Three.", "a=One two b=Three.", ["ab"]),
        # Several of these at once, and a join beside a rewrite.
        ("a=One b=two three four. c=Five", "a=One c=Two x=three four. Five", ["bcx"]),
        ("a=One b=Two ten six c=Six", "a=New c=Two ten six. Seven", ["bc"]),
        # Taken out and typed again as a new row.
        ("a=One b=Two c=Three", "a=One x=Two c=Three", ["bx"]),
        # Part of a word is not the word, and a plain cut or rewrite ties nothing.
        ("a=We saw them. b=run", "a=We watched the runners.", []),
        ("a=We saw b=the race", "a=We saw the runners", []),
        # Two openers share a greeting; one is cut and the other gets longer.
        (
            "a=Welcome back. b=Six c=Welcome back.",
            "b=Six c=Welcome back. Today we sail.",
            [],
        ),
        (
            "a=Welcome back to us. c=Welcome back to us.",
            "c=Welcome back to us. Today we sail.",
            [],
        ),
        # Only re-cut, so a repeated word hides nothing.
        ("a=Go b=now go go six c=Ten", "b=Go now go c=go six ten", ["abc"]),
        # The other way round: a new opener, and an old one cut short.
        ("c=Welcome back. We sail.", "x=Welcome back. c=Welcome back.", []),
        # Unless the greeting really was joined on, and is there twice.
        ("a=Welcome back. c=Welcome back.", "c=Welcome back. Welcome back.", ["ac"]),
        ("a=One b=Two c=Three", "a=One c=Three four", []),
        ("a=One b=Two", "a=One x=Six b=Two", []),
        ("a=One two b=Three", "a=One b=Three", []),
    ],
)
def test_rows_that_hand_words_to_each_other_are_chosen_together(
    before: str, after: str, together: list[str]
) -> None:
    def told(script: str) -> dict[str, Any]:
        parts = re.split(r"\s*\b([a-z])=", script)[1:]
        return _told(*zip(parts[::2], parts[1::2], strict=True))

    units = row_changes(told(before), told(after)).units
    assert {row: "".join(sorted(members)) for row, (members, _) in units.items()} == {
        row: unit for unit in together for row in unit
    }


def test_a_new_row_opens_its_section_past_a_row_still_to_be_removed() -> None:
    before, _, _ = _script("1", [A, B, C], sections={"c": "two"})
    after, _, _ = _script("2", [A, D, C], sections={"d": "two"})

    def order(chosen: set[str]) -> list[str]:
        mixed = mixed_document(before, after, chosen)
        return [block["id"] for block in mixed["activeDraft"]["blocks"]]

    assert order({"d"}) == ["a", "b", "two", "d", "c"]
    assert order({"b", "d"}) == ["a", "two", "d", "c"]
    # The same when the row before the heading has still to move away.
    after, _, _ = _script("2", [A, D, C, B], sections={"d": "two"})
    assert order({"d"}) == ["a", "b", "two", "d", "c"]


def test_a_new_row_that_opens_a_section_takes_the_heading() -> None:
    before, _, _ = _script("1", [A, B, C], sections={"b": "two"})
    after, _, _ = _script("2", [A, D, B, C], sections={"d": "two"})
    mixed = mixed_document(before, after, {"d"})
    order = [block["id"] for block in mixed["activeDraft"]["blocks"]]
    assert order == ["a", "two", "d", "b", "c"]


@pytest.mark.parametrize(
    ("chosen", "expected"),
    [
        ({"b", "c"}, ["a", "note", "d", "e", "b", "two", "c"]),
        ({"b"}, ["a", "note", "two", "c", "d", "e", "b"]),
        ({"c"}, ["a", "note", "b", "d", "e", "two", "c"]),
        (set(), ["a", "note", "b", "two", "c", "d", "e"]),
    ],
)
def test_reordering_only_the_chosen_rows_keeps_their_existing_section(
    chosen: set[str], expected: list[str]
) -> None:
    e = ("e", "e", 10)
    before, _, _ = _script("1", [A, B, C, D, e], sections={"c": "two"})
    after, _, _ = _script("2", [A, D, e, B, C], sections={"c": "two"})
    note = {"type": "note_draft", "id": "note", "text": "Original note"}
    before["activeDraft"]["blocks"].insert(1, note)
    after["activeDraft"]["blocks"].insert(1, {**note, "text": "Unselected edit"})
    after["activeDraft"]["blocks"][-2]["title"] = "Unselected heading edit"

    blocks = mixed_document(before, after, chosen)["activeDraft"]["blocks"]

    assert [block["id"] for block in blocks] == expected
    assert next(block for block in blocks if block["id"] == "note") == note
    assert next(block for block in blocks if block["id"] == "two")["title"] == "two"


def test_a_new_row_goes_after_the_nearest_row_that_is_really_there() -> None:
    before, _, _ = _script("1", [A, B, C, D])
    e, f = ("e", "e", 10), ("f", "f", 10)
    after, _, _ = _script("2", [A, C, D, B, e, f])  # b moves later, e and f are new.

    def order(chosen: set[str]) -> list[str]:
        mixed = mixed_document(before, after, chosen)
        return [block["id"] for block in mixed["activeDraft"]["blocks"]]

    assert order({"f"}) == ["a", "b", "c", "d", "f"]
    assert order({"e", "f"}) == ["a", "b", "c", "d", "e", "f"]
    assert order({"b", "e", "f"}) == ["a", "c", "d", "b", "e", "f"]
    assert order(set()) == ["a", "b", "c", "d"]


def test_rows_that_change_places_are_the_fewest_and_the_ones_that_went_later() -> None:
    before, _, _ = _script("1", [A, B, C, D])
    after, _, _ = _script("2", [A, C, D, B])
    changes = row_changes(before, after)
    assert changes.moved == {"b"} and not changes.added | changes.removed
    assert changes.only(["a"]).kind("b") is None and changes.kind("b") == "moved"


def _seen(*items: dict[str, Any], row: str = "b") -> dict[str, Any]:
    return {"rows": [{"rowId": row, "items": list(items)}]}


def test_resolve_first_covers_only_the_row_he_worked_on() -> None:
    row = {"rowId": "b", "ownSpan": (10, 20)}
    same = {"status": ["unchanged"]}
    assert resolve_first(row, _seen(same)) is None
    assert resolve_first(row, _seen({"status": ["trimmed"]})) is not None
    assert resolve_first(row, _seen({**same, "cannotRead": ["name"]})) is not None
    assert resolve_first(row, _seen({"status": ["trimmed"]}, row="c")) is None
    beside = {"status": ["added"], "startFrame": 20, "durationFrames": 4}
    assert resolve_first(row, _seen(beside)) is None
    assert resolve_first(row, _seen({**beside, "startFrame": 19})) is not None
    assert resolve_first(row, _seen({**beside, "startFrame": None})) is not None


def test_a_copy_of_a_clip_keeps_its_marker_only_while_it_shows_that_clip() -> None:
    _, _, old = _script("1", [A, B, C])
    copied = _seen({"resolveItemId": "his", "copyOf": "event-b"})
    for rows, expected in (
        ([A, B, C], {}),
        ([("a", "a", 14), B, C], {"his": "event-b"}),
        ([A, ("b", "other", 10), C], {"his": None}),
        ([A, C], {"his": None}),
    ):
        _, _, new = _script("2", rows)
        assert stale_copies(copied, old, new) == expected


def test_a_clip_he_moved_over_another_row_is_named_when_they_part() -> None:
    _, old, _ = _script("1", [A, B])
    _, new, _ = _script("2", [("a", "a", 14), B])
    rows = [
        {"rowId": "a", "baselineStartFrame": 0, "shiftFrames": 0},
        {"rowId": "b", "baselineStartFrame": 10, "shiftFrames": 4},
    ]
    comparison = with_own_spans({"rows": rows}, old, new)
    assert [own_span(row) for row in comparison["rows"]] == [(0, 10), (10, 20)]
    assert [row["ownLength"] for row in comparison["rows"]] == [14, 10]
    saved = _saved(b=(10, 10))
    moved = {"eventId": "b", "changes": {"startFrame": {"after": 3}}}
    assert len(misplaced_hand_moves(_seen(moved), comparison, saved)) == 1
    inside = {"eventId": "b", "changes": {"startFrame": {"after": 12}}}
    assert misplaced_hand_moves(_seen(inside), comparison, saved) == []


def _saved(**clips: tuple[int, int]) -> dict[str, Any]:
    """Where the last build put each row's one clip, as (start, length)."""
    return {
        "rows": [
            {
                "rowId": row,
                "items": [
                    {"eventId": row, "startFrame": start, "durationFrames": length}
                ],
            }
            for row, (start, length) in clips.items()
        ]
    }


@pytest.mark.parametrize(
    "changes",
    [
        {"startFrame": {"after": 12}, "durationFrames": {"after": 4}},  # Over b.
        {"durationFrames": {"after": 14}},  # Run on under b, as in an L-cut.
    ],
)
@pytest.mark.parametrize(
    ("new", "parts"),
    [
        ([A, C], True),  # b goes, so the clip would end up over c.
        ([A, D, B, C], True),  # d would open under it.
        ([A, ("b", "b", 3), C], True),  # b no longer holds it.
        ([A, ("b", "b", 14), C], False),
        ([D, A, B, C], False),  # They travel together.
    ],
)
def test_a_clip_he_carried_over_another_row_never_ends_up_over_a_third(
    changes: dict[str, Any], new: list[tuple[str, str, int]], parts: bool
) -> None:
    _, old_manifest, _ = _script("1", [A, B, C])
    _, new_manifest, _ = _script("2", new)
    starts = {
        event["provenance"]["blockId"]: event["recordRange"]["startFrame"]
        for event in new_manifest["events"]
    }
    rows = [
        {
            "rowId": row,
            "scriptChange": "unchanged" if row in starts else "removed",
            "baselineStartFrame": index * 10,
            "shiftFrames": starts.get(row, index * 10) - index * 10,
        }
        for index, row in enumerate("abc")
    ]
    comparison = with_own_spans({"rows": rows}, old_manifest, new_manifest)
    seen = _seen({"eventId": "a", "changes": changes}, row="a")
    found = misplaced_hand_moves(seen, comparison, _saved(a=(0, 10)))
    assert bool(found) == parts, found


def test_music_is_fixed_by_a_source_out_or_by_having_no_end_pin() -> None:
    def script(**timings: Any) -> dict[str, Any]:
        value, _, _ = _script("1", [A, B, C])
        spans = [
            {"id": name, "startRowId": name[0], **({"timing": t} if t else {})}
            for name, t in timings.items()
        ]
        return {**value, "rowAudioSpans": spans}

    edge = {"kind": "row_edge", "blockId": "b", "edge": "end"}
    pins = {"timelineIn": edge, "sourceInFrame": 0}
    before = script(
        a_plain=None,
        a_follows={**pins, "timelineOut": edge},
        a_window={**pins, "sourceOutFrame": 30},
        b_whole_file=pins,
    )
    assert fixed_music(before) == {"a_window", "b_whole_file"}
    # A row taken from the new script brings its own music's timing with it.
    after = script(a_plain={**pins, "sourceOutFrame": 30}, b_whole_file=None)
    assert fixed_music(mixed_document(before, after, {"a"})) == {
        "a_plain",
        "b_whole_file",
    }
    assert fixed_music(before, after) == {"a_plain", "a_window", "b_whole_file"}
    plain, _, _ = _script("1", [A])
    assert "rowAudioSpans" not in mixed_document(plain, plain, {"a"})


@pytest.mark.parametrize(
    ("new", "over_new"),
    [([A, B, C], True), ([A, C, B], False), ([A, ("b", "b", 14)], False)],
)
def test_a_clip_he_ran_past_the_end_never_ends_up_over_a_new_last_row(
    new: list[tuple[str, str, int]], over_new: bool
) -> None:
    _, old_manifest, _ = _script("1", [A, B])
    _, new_manifest, _ = _script("2", new)
    starts = {
        event["provenance"]["blockId"]: event["recordRange"]["startFrame"]
        for event in new_manifest["events"]
    }
    rows = [
        {
            "rowId": row,
            "scriptChange": "added" if old is None else "unchanged",
            "baselineStartFrame": old,
            "shiftFrames": 0 if old is None else starts[row] - old,
        }
        for row, old in (("a", 0), ("b", 10), ("c", None))
        if row in starts
    ]
    comparison = with_own_spans({"rows": rows}, old_manifest, new_manifest)
    ran_on = _seen({"eventId": "b", "changes": {"durationFrames": {"after": 16}}})
    # When c opens before b, both travel and b is still last.
    found = misplaced_hand_moves(ran_on, comparison, _saved(b=(10, 10)))
    assert bool(found) == over_new, found
