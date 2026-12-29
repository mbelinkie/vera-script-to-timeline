"""The Producer's rule of December 23, 2026 (#593), on the fake Resolve.

A row the script did not change since the last build keeps everything done to
it in Resolve: cut timing, volume, effects and grade. Nothing here is a native
result; ``docs/investigations/issue-593`` has the checks for real Resolve.
"""

from __future__ import annotations

import copy
from pathlib import Path
from typing import Any

import pytest
from test_timeline_rows import A, B, C, D
from test_update_rows_in_place import (
    Finished,
    RowItem,
    _blade,
    _finished,
    _holds,
)
from test_update_rows_in_place import (
    enable_unverified_row_updates as enable_unverified_row_updates,
)
from test_update_timeline_cli import Item, _hand_clip
from vera_timeline_agent.build_jobs import UncertainResult

KEPT = "b"  # The finished row. The script never changes it.
CHANGES: dict[str, list[tuple[str, str, int]]] = {
    "an earlier row gets longer": [("a", "a", 16), B, C],
    "an earlier row gets shorter": [("a", "a", 7), B, C],
    "a row is added before it": [A, D, B, C],
    "a row is added after it": [A, B, D, C],
    "the row before it is removed": [B, C],
    "the row after it is removed": [A, B],
    "a row moves past it": [B, C, A],
    "another picture is swapped": [A, B, ("c", "other", 10)],
}


class FinishedItem(RowItem):
    """A clip whose Fusion effect count can be read back, as in Resolve."""

    effects = 0

    def GetFusionCompCount(self) -> int:
        return self.effects


def _trim_tail(case: Finished, clip: Item) -> None:
    clip.duration, clip.handle = 7, clip.handle + 3


def _trim_head(case: Finished, clip: Item) -> None:
    clip.start, clip.duration, clip.source_start = clip.start + 3, 7, 3


def _slip(case: Finished, clip: Item) -> None:
    clip.source_start = 5


def _move(case: Finished, clip: Item) -> None:
    clip.duration, clip.start = 6, clip.start + 2


def _cut_in_two(case: Finished, clip: Item) -> None:
    _blade(case, "event-b", 6).properties["Volume"] = -20.0


def _volume(case: Finished, clip: Item) -> None:
    clip.properties["Volume"] = -7.5


def _effect(case: Finished, clip: Item) -> None:
    clip.effects = 2  # type: ignore[attr-defined]


def _grade(case: Finished, clip: Item) -> None:
    clip.nodes, clip.color = 5, "Orange"


def _framing(case: Finished, clip: Item) -> None:
    clip.properties.update(ZoomX=1.6, Pan=40.0)


def _overlay(case: Finished, clip: Item) -> None:
    _hand_clip(case, "his", 13, 5)


HAND_WORK = [
    _trim_tail,
    _trim_head,
    _slip,
    _move,
    _cut_in_two,
    _volume,
    _effect,
    _grade,
    _framing,
    _overlay,
]


def _finish_everything(case: Finished, clip: Item) -> None:
    for change in (_cut_in_two, _volume, _effect, _grade, _framing, _overlay):
        change(case, clip)


def _row(case: Finished, start: int) -> list[Any]:
    """All that can be read of the finished row, timed from where it starts."""
    return sorted(
        (
            *slot,
            item.uid,
            item.start - start,
            item.duration,
            item.source_start,
            item.media.name if item.media else None,
            item.nodes,
            item.color,
            item.GetFusionCompCount(),
            sorted(item.properties.items()),
        )
        for slot, members in case.timeline.tracks.items()
        for item in members
        if item.uid == "his" or item.uid.endswith("event-b")
    )


def _start(new: list[tuple[str, str, int]], row: str) -> int:
    rows = [name for name, _, _ in new]
    return sum(length for _, _, length in new[: rows.index(row)])


def _case(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, new: list[tuple[str, str, int]]
) -> tuple[Finished, Item]:
    case = _finished(tmp_path, monkeypatch, [A, B, C], new)
    clip = case.item("event-b")
    clip.__class__ = FinishedItem
    return case, clip


@pytest.mark.parametrize("hand_work", [*HAND_WORK, _finish_everything])
@pytest.mark.parametrize("change", CHANGES)
def test_an_unchanged_row_keeps_everything_done_to_it(
    change: str, hand_work: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    new = CHANGES[change]
    case, clip = _case(tmp_path, monkeypatch, new)
    hand_work(case, clip)
    before = _row(case, _start([A, B, C], KEPT))
    report = case.run("safe")
    assert report["status"] == "updated" and not report["rowsRefused"], case.said
    assert KEPT not in {row["rowId"] for row in report["rowsUpdated"]}
    assert _row(case, _start(new, KEPT)) == before
    # It says which parts of his work it cannot see at all.
    unread = " ".join(report["handWorkNotChecked"])
    assert "colour grades" in unread and "Fusion" in unread


def test_the_row_is_still_kept_two_updates_later(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case, clip = _case(tmp_path, monkeypatch, [("a", "a", 16), B, D, C])
    _finish_everything(case, clip)
    before = _row(case, 10)
    assert case.run(["a"])["status"] == "updated"
    assert _row(case, 16) == before
    case.again(tmp_path / "second")
    report = case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["d"]
    assert _row(case, 16) == before


def test_with_nothing_changed_in_the_script_nothing_is_touched(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case, clip = _case(tmp_path, monkeypatch, [A, B, C])
    _finish_everything(case, clip)
    before = _row(case, 10)
    assert case.run("safe")["status"] == "unchanged"
    assert _row(case, 10) == before and len(case.project.timelines) == 1


# The archive copy comes before the first edit, on every route.
ROUTES = [
    *CHANGES.values(),
    [("a", "a", 16), ("b", "other", 7), D],
]


@pytest.mark.parametrize("new", ROUTES)
def test_the_archive_is_the_timeline_as_it_was_before_the_first_edit(
    new: list[tuple[str, str, int]], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(tmp_path, monkeypatch, [A, B, C], new)
    assert case.run("safe")["status"] == "updated"
    _holds(case.project.timelines[1], case.old_view)
    _holds(case.timeline, case.view)


@pytest.mark.parametrize("new", ROUTES)
def test_without_an_archive_nothing_is_edited(
    new: list[tuple[str, str, int]], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(tmp_path, monkeypatch, [A, B, C], new)
    monkeypatch.setattr(case.timeline, "DuplicateTimeline", lambda _name: None)
    markers = {
        item.uid: copy.deepcopy(item.markers)
        for item in case.timeline.tracks["video", 1]
    }
    with pytest.raises(UncertainResult, match="VERA did not edit any clip"):
        case.run("safe")
    _holds(case.timeline, case.old_view)
    assert not case.project.imported
    assert markers == {
        item.uid: item.markers for item in case.timeline.tracks["video", 1]
    }
