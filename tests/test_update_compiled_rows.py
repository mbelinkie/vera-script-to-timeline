"""#593: updates of scripts the real compiler built, under music and dissolves.

The hand-written builds in ``test_update_timeline_cli`` leave out facts a real
one has, such as a view's own copy of the music settings.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

import pytest
import timeline_mixed_compiler as compiler
from test_timeline_rows import A, B, C, _script
from test_update_rows_in_place import Finished
from test_update_rows_in_place import (
    enable_unverified_row_updates as enable_unverified_row_updates,
)
from test_update_timeline_cli import ROWS, V212, Case, Item, Media
from vera_timeline_agent import timeline_baseline, timeline_update_native
from vera_timeline_agent.build_jobs import NeedsAction
from vera_timeline_agent.observe_timeline_cli import observe_current

Script = tuple[dict[str, Any], dict[str, Any], dict[str, Any]]


def _compiled(
    monkeypatch: pytest.MonkeyPatch, build: str, rows: Any, **script: Any
) -> Script:
    """A script, its manifest and view, with each slate standing in for a video."""
    kept: dict[str, Any] = {}
    real = compiler._run

    def keep(document: Any, dependencies: Any) -> Any:
        kept.update(copy.deepcopy(document))
        return real(document, dependencies)

    with monkeypatch.context() as patch:
        patch.setattr(compiler, "_run", keep)
        compiler._compiled.cache_clear()
        manifest, view = compiler.compile_script(rows, **script)
    manifest["buildId"], manifest["id"] = build, f"manifest-{build}"
    for index, source in enumerate(sorted(view["sources"], key=lambda s: s["id"])):
        name = source["id"].replace(":", "-")
        source["path"] = f"Media/Resolved/f{index}-{name}.mp4"
        if source["kind"] != "audio":
            source["kind"] = "video"
    for event in view["events"]:
        if event["kind"] != "music":
            length = event["recordRange"]["durationFrames"]
            event["sourceRange"] = {"startFrame": 0, "durationFrames": length}
    return kept, manifest, view


def _dissolve(script: Script, left: int, right: int, cut: int) -> None:
    manifest = script[1]

    def picture(row: int) -> Any:
        return next(
            event
            for event in manifest["events"]
            if event["provenance"]["blockId"] == compiler.row_id(row)
            and event["kind"] in ("placeholder", "primary_visual")
        )

    manifest["transitions"] = [
        {
            "id": "d",
            "fromRowId": compiler.row_id(left),
            "toRowId": compiler.row_id(right),
            "trackId": picture(left)["trackId"],
            "boundaryFrame": cut,
            "outgoingEventId": picture(left)["eventId"],
            "incomingEventId": picture(right)["eventId"],
            "requestedDurationFrames": 4,
            "alignment": "center",
            "startFrame": cut - 2,
            "endFrame": cut + 2,
            "disposition": "apply",
            "effectIdentity": {"name": "Cross Dissolve", "category": "simple"},
        }
    ]


def _finished(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    before: Any,
    after: Any,
    *,
    cut: tuple[int, int, int, int] | None = None,
    **script: Any,
) -> Finished:
    """``cut`` is a dissolve between two rows, at its old and its new frame."""
    old = _compiled(monkeypatch, "build-1", before, **script)
    new = _compiled(monkeypatch, "build-2", after, **script)
    if cut is not None:
        _dissolve(old, cut[0], cut[1], cut[2])
        _dissolve(new, cut[0], cut[1], cut[3])
    case = Finished(tmp_path, monkeypatch, old, new)
    if cut is not None:
        item = Item("dissolve", cut[2] - 2, 4, None)
        item.timeline = case.timeline
        next(
            members
            for (kind, _), members in case.timeline.tracks.items()
            if kind == "video" and any(clip.start == cut[2] for clip in members)
        ).append(item)
    return case


def _assert_at_the_script(case: Any) -> None:
    slots = {t["id"]: (t["kind"], t["index"]) for t in case.view["tracks"]}
    wanted = sorted(
        (
            *slots[event["trackId"]],
            event["recordRange"]["startFrame"],
            event["recordRange"]["durationFrames"],
        )
        for event in case.view["events"]
    )
    held = sorted(
        (*slot, item.start, item.duration)
        for slot, members in case.timeline.tracks.items()
        for item in members
        if item.uid != "dissolve"
    )
    assert held == wanted


def _assert_reads_back(case: Any) -> None:
    """The folder can start the next update: every clip is known by its marker."""
    saved = timeline_baseline.load_baseline(case.output)
    seen = observe_current(case.resolve, saved.saved, saved.view)
    assert seen["differenceCount"] == 0


FOUR = [(1, 10), (2, 10), (3, 10), (4, 10)]


@pytest.mark.parametrize(
    ("before", "after", "song"),
    [
        (FOUR[:3], [(1, 14), (2, 10), (3, 6)], {"bed": (1, 3, 60), "cue": 16}),
        (FOUR[:3], [(1, 8), (2, 10), (3, 14)], {"bed": (1, 2, 60), "cue": 16}),
        (FOUR, [(1, 12), (2, 10), (3, 10), (4, 14)], {"bed": (1, 2, 60), "cue": 16}),
        (FOUR[:3], [(1, 14), (2, 10), (3, 6)], {"bed": (1, 3, 60)}),
    ],
)
def test_two_length_changes_under_music_are_applied_together(
    before: Any,
    after: Any,
    song: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The song outlasts row 1, which hid that the row changes length."""
    case = _finished(tmp_path, monkeypatch, before, after, **song)
    report = case.run("safe")
    assert report["status"] == "updated" and not report["rowsRefused"]
    _assert_at_the_script(case)
    _assert_reads_back(case)


@pytest.mark.parametrize("song", [15, 25])
def test_a_song_that_runs_out_early_keeps_its_end_and_a_usable_baseline(
    song: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    after = [(1, 10), (2, 14), (3, 10)]
    case = _finished(tmp_path, monkeypatch, FOUR[:3], after, bed=(1, 3, song))
    report = case.run("safe")
    assert report["status"] == "updated", case.said
    assert report["baselineComplete"]
    _assert_at_the_script(case)
    _assert_reads_back(case)


@pytest.mark.parametrize("length", [6, 14, 25])
def test_a_hand_trimmed_music_bed_slides_whole_after_an_earlier_length_change(
    length: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(
        tmp_path, monkeypatch, FOUR, [(1, length), *FOUR[1:]], bed=(2, 3, 60)
    )
    bed = case.timeline.tracks["audio", 5][0]
    assert bed.SetRightOffset(bed.GetRightOffset() + 5)
    right_offset = bed.GetRightOffset()
    report = case.run("safe")
    assert report["status"] == "updated" and report["baselineComplete"], case.said
    assert (bed.GetStart(), bed.GetEnd()) == (length, length + 15)
    assert bed.GetRightOffset() == right_offset
    assert "music may need a look" not in " ".join(report.get("warnings", [])).lower()
    assert timeline_baseline.load_baseline(case.output).hand_music_ends[bed.uid] == (
        length + 15
    )


def test_an_unselected_cue_edit_does_not_block_sliding_a_hand_trimmed_music_bed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = _compiled(monkeypatch, "build-1", FOUR, bed=(2, 3, 60), cue=19)
    new = _compiled(
        monkeypatch, "build-2", [(1, 14), *FOUR[1:]], bed=(2, 3, 60), cue=17
    )
    case = Finished(tmp_path, monkeypatch, old, new)
    bed = case.timeline.tracks["audio", 5][0]
    assert bed.SetRightOffset(bed.GetRightOffset() + 5)
    report = case.run(["1"])
    assert report["status"] == "updated" and report["baselineSaved"], case.said
    assert [row["rowId"] for row in report["rowsUpdated"]] == [compiler.row_id(1)]
    assert (bed.GetStart(), bed.GetEnd()) == (14, 28)


@pytest.mark.parametrize("length", [14, 18, 25])
def test_resizing_rows_outside_a_hand_trimmed_bed_preserves_its_length(
    length: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    earlier = [(1, length), *FOUR[1:]]
    after = [*earlier[:2], (3, 14), (4, 10)]
    music_span = (2, 3, 60)
    together = _finished(tmp_path / "together", monkeypatch, FOUR, after, bed=music_span)
    bed = together.timeline.tracks["audio", 5][0]
    assert bed.SetRightOffset(bed.GetRightOffset() + 12)
    assert (bed.GetStart(), bed.GetEnd()) == (10, 18)
    report = together.run("safe")
    assert report["status"] == "updated" and report["baselineComplete"], together.said
    assert not report["rowsRefused"]
    assert [row["rowId"] for row in report["rowsUpdated"]] == [
        compiler.row_id(1),
        compiler.row_id(3),
    ]
    assert (bed.GetStart(), bed.GetDuration(), bed.GetEnd()) == (length, 8, length + 8)
    assert "music may need a look" not in " ".join(report.get("warnings", [])).lower()
    combined = timeline_baseline.load_baseline(together.output)
    assert combined.hand_music_ends == {bed.uid: length + 8}

    separate = _finished(tmp_path / "separate", monkeypatch, FOUR, earlier, bed=music_span)
    bed = separate.timeline.tracks["audio", 5][0]
    assert bed.SetRightOffset(bed.GetRightOffset() + 12)
    assert separate.run("safe")["baselineComplete"], separate.said
    separate.again(tmp_path / "separate" / "next")
    separate.document, separate.manifest, separate.view = _compiled(
        monkeypatch, "build-3", after, bed=music_span
    )
    separate.script.write_text(json.dumps(separate.document))
    assert separate.run("safe")["baselineComplete"], separate.said
    assert timeline_update_native.snapshot(separate.timeline) == (
        timeline_update_native.snapshot(together.timeline)
    )
    assert timeline_baseline.load_baseline(separate.output).hand_music_ends == (
        combined.hand_music_ends
    )


def test_a_hand_trimmed_music_bed_keeps_its_end_when_rows_under_it_trade_length(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(
        tmp_path,
        monkeypatch,
        FOUR,
        [(1, 14), (2, 14), (3, 6), (4, 10)],
        bed=(2, 3, 60),
    )
    bed = case.timeline.tracks["audio", 5][0]
    assert bed.SetRightOffset(bed.GetRightOffset() + 5)
    report = case.run("safe")
    assert report["status"] == "updated" and report["baselineComplete"], case.said
    assert (bed.GetStart(), bed.GetEnd()) == (14, 25)
    assert "music may need a look" in " ".join(report["warnings"]).lower()


@pytest.mark.parametrize(("row", "length"), [(1, 14), (2, 14), (2, 2)])
def test_a_hand_trimmed_music_bed_keeps_its_end_and_the_report_says_to_check_it(
    row: int, length: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    after = [(number, length if number == row else 10) for number, _ in FOUR]
    case = _finished(tmp_path, monkeypatch, FOUR, after, bed=(1, 3, 60))
    bed = case.timeline.tracks["audio", 5][0]
    assert bed.SetRightOffset(bed.GetRightOffset() + 5)
    assert bed.GetEnd() == 25
    report = case.run("safe")
    assert report["status"] == "updated", case.said
    assert report["baselineComplete"]
    assert bed.GetEnd() == 25
    assert "music may need a look" in " ".join(report["warnings"]).lower()
    assert "music may need a look" in case.said[-1].lower()
    saved = timeline_baseline.load_baseline(case.output)
    changes = [
        item
        for row in observe_current(case.resolve, saved.saved, saved.view)["rows"]
        for item in row["items"]
        if item["resolveItemId"] == bed.uid
    ]
    assert changes[0]["status"] == ["trimmed"]


def test_a_hand_set_music_end_survives_a_matching_revision(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(
        tmp_path,
        monkeypatch,
        FOUR,
        [(1, 10), (2, 5), (3, 10), (4, 10)],
        bed=(1, 3, 60),
    )
    bed = case.timeline.tracks["audio", 5][0]
    assert bed.SetRightOffset(bed.GetRightOffset() + 5)
    assert case.run("safe")["baselineComplete"]
    assert bed.GetEnd() == 25
    case.again(tmp_path / "next")
    case.document, case.manifest, case.view = _compiled(
        monkeypatch,
        "build-3",
        [(1, 10), (2, 14), (3, 10), (4, 10)],
        bed=(1, 3, 60),
    )
    case.script.write_text(json.dumps(case.document))
    report = case.run("safe")
    assert report["status"] == "updated" and report["baselineComplete"]
    assert bed.GetEnd() == 25
    assert "music may need a look" in " ".join(report["warnings"]).lower()


@pytest.mark.parametrize(
    ("before", "after", "start_row", "trimmed_end", "selected", "expected_start"),
    [
        (
            [(1, 10), (2, 10), (3, 10), (4, 10), (5, 10)],
            [(1, 14), (2, 10), (3, 14), (4, 10), (5, 10)],
            2,
            35,
            [1, 3],
            14,
        ),
        (FOUR, [(1, 10), (2, 14), (3, 6), (4, 10)], 1, 25, [2, 3], 0),
        (FOUR, [(1, 14), (2, 10), (3, 6), (4, 10)], 1, 25, [1, 3], 0),
    ],
)
def test_selected_length_changes_keep_and_report_the_hand_set_music_end(
    before: Any,
    after: Any,
    start_row: int,
    trimmed_end: int,
    selected: list[int],
    expected_start: int,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = _finished(
        tmp_path, monkeypatch, before, after, bed=(start_row, len(before) - 1, 60)
    )
    bed = case.timeline.tracks["audio", 5][0]
    assert bed.SetRightOffset(bed.GetRightOffset() + bed.GetEnd() - trimmed_end)
    report = case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == [
        compiler.row_id(row) for row in selected
    ]
    assert (bed.GetStart(), bed.GetEnd()) == (expected_start, trimmed_end)
    assert "music may need a look" in " ".join(report["warnings"]).lower()


def test_a_script_edit_to_the_cue_end_conflicts_with_a_hand_trim(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = _compiled(monkeypatch, "build-1", FOUR, bed=(1, 3, 60), cue=30)
    new = _compiled(
        monkeypatch, "build-2", [*FOUR[:3], (4, 14)], bed=(1, 3, 60), cue=22
    )
    case = Finished(tmp_path, monkeypatch, old, new)
    bed = case.timeline.tracks["audio", 5][0]
    assert bed.SetRightOffset(bed.GetRightOffset() + 5)
    before = timeline_update_native.snapshot(case.timeline)
    with pytest.raises(NeedsAction, match="script changes where the music ends"):
        case.run(["1"])
    assert timeline_update_native.snapshot(case.timeline) == before
    assert case.resolve.saves == 0
    report = case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == [compiler.row_id(4)]
    assert "script changes where the music ends" in report["rowsRefused"][0]["reason"]
    assert bed.GetEnd() == 25


def test_a_clip_cannot_move_into_a_hand_set_music_end(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _finished(tmp_path, monkeypatch, FOUR, [(1, 6), *FOUR[1:]], bed=(1, 3, 60))
    bed = case.timeline.tracks["audio", 5][0]
    assert bed.SetRightOffset(bed.GetRightOffset() + 5)
    added = Item("editor-audio", 25, 2, Media("editor"))
    added.timeline = case.timeline
    case.timeline.tracks["audio", 5].append(added)
    before = timeline_update_native.snapshot(case.timeline)
    with pytest.raises(NeedsAction, match="two clips would sit on top"):
        case.run(["1"])
    assert timeline_update_native.snapshot(case.timeline) == before
    assert case.resolve.saves == 0


@pytest.mark.parametrize("lengths", [(10, 14, 10), (14, 10, 10), (10, 6, 10)])
def test_a_bed_follows_one_row_that_changes_length(
    lengths: tuple[int, ...], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    after = list(enumerate(lengths, 1))
    case = _finished(tmp_path, monkeypatch, FOUR[:3], after, bed=(1, 3, 60))
    assert case.run("safe")["status"] == "updated"
    assert "picture swapped" not in case.said[0]
    _assert_at_the_script(case)
    _assert_reads_back(case)


def test_a_row_that_only_moves_does_not_stop_the_one_that_moves_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Row 3 was tried alone because the dissolve beside it moves."""
    after = [(1, 10), (2, 14), (3, 10), (4, 10)]
    song = {"bed": (2, 3, 60), "cue": 16}
    case = _finished(tmp_path, monkeypatch, FOUR, after, cut=(3, 4, 30, 34), **song)
    report = case.run("safe")
    assert report["status"] == "updated"
    assert [row["label"][:5] for row in report["rowsUpdated"]] == ["Row 2"]
    _assert_at_the_script(case)
    assert [i.start for i in case.timeline.tracks["video", 1] if i.uid == "dissolve"]


@pytest.mark.parametrize("second", ["own page", "quote"])
def test_quotes_slide_with_their_picture_and_dissolve(
    second: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With the same picture, one clip is held over both quote rows."""

    def rows(length: int) -> Any:
        return [(1, length), (2, 10, second), (3, 10, "quote"), (4, 10), (5, 10)]

    cut = (2, 3, 20, 24) if second == "own page" else (4, 5, 40, 44)
    case = _finished(tmp_path, monkeypatch, rows(10), rows(14), cut=cut)
    assert case.run("safe")["status"] == "updated"
    _assert_at_the_script(case)


@pytest.mark.parametrize("choice", ["safe", ["1", "2"]])
def test_a_new_recording_after_a_length_change_is_applied_with_it(
    choice: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Alone, the recording of the same length has to be refused."""
    voices = {row: f"voice-{row}" for row in ROWS}
    case = Case(
        tmp_path,
        monkeypatch,
        {"row-1": ("clip-row-1", 14)},
        version=V212,
        voices=voices,
        new_voices={**voices, "row-1": "new-1", "row-2": "new-2"},
    )
    report = case.run(choice)
    assert report["status"] == "updated"
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["row-1", "row-2"]
    _assert_at_the_script(case)


def test_a_dissolve_he_made_is_kept_when_its_cut_ends_where_it_was(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Row 2 starts 2 later and is 2 shorter: Resolve drops the dissolve."""
    changed = {"row-1": ("clip-row-1", 12), "row-2": ("clip-row-2", 8)}
    case = Case(tmp_path, monkeypatch, changed, version=V212)
    dissolve = Item("dissolve", 18, 4, None)
    dissolve.timeline = case.timeline
    case.timeline.tracks["video", 1].append(dissolve)
    with pytest.raises(NeedsAction, match="a transition you made by hand"):
        case.run(["1", "2"])
    assert dissolve in case.timeline.tracks["video", 1]
    assert len(case.project.timelines) == 1


@pytest.mark.parametrize(
    ("before", "after"),
    [({"b": "One"}, {"b": "One"}), ({"b": "One"}, {"b": "New"}), ({}, {"c": "New"})],
)
def test_an_overlay_moves_inside_its_row_while_a_heading_changes(
    before: dict[str, str],
    after: dict[str, str],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Refused as a change of length, though no row changes length."""

    def script(build: str, at: int, headings: dict[str, str]) -> Script:
        document, manifest, view = _script(build, [A, B, C], sections=headings)
        picture = next(e for e in view["events"] if e["id"] == "event-a")
        event = {
            **copy.deepcopy(picture["v2Event"]),
            "eventId": "over",
            "kind": "overlay_visual",
            "trackId": "over",
            "recordRange": {"startFrame": at, "endFrame": at + 3},
            "sourceRange": {"startFrame": 0, "endFrame": 3},
        }
        manifest["events"].append(event)
        view["events"].append(
            {
                **copy.deepcopy(picture),
                "id": "over",
                "kind": "overlay_visual",
                "trackId": "over",
                "recordRange": {"startFrame": at, "durationFrames": 3},
                "sourceRange": {"startFrame": 0, "durationFrames": 3},
                "v2Event": event,
            }
        )
        view["tracks"].append({"id": "over", "kind": "video", "index": 2})
        manifest["tracks"].append({"id": "over"})
        return document, manifest, view

    case = Finished(
        tmp_path,
        monkeypatch,
        script("build-1", 2, before),
        script("build-2", 5, after),
    )
    assert case.run("safe")["status"] == "updated"
    _assert_at_the_script(case)
    notes = [marker["note"] for marker in case.timeline.markers.values()]
    assert notes == list(after.values())


@pytest.mark.parametrize("longer", [1, 2, 4])
def test_a_dissolve_built_as_a_plain_cut_does_not_stop_a_length_change(
    longer: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The build says why in words that name the cut's frame, which moves."""
    after = [(row, 14 if row == longer else 10) for row, _ in FOUR]
    old = _compiled(monkeypatch, "build-1", FOUR)
    new = _compiled(monkeypatch, "build-2", after)
    for script, cut in ((old, 20), (new, 24 if longer < 3 else 20)):
        _dissolve(script, 2, 3, cut)
        spare = cut - 20 if longer == 2 else 0
        script[1]["transitions"][0] |= {
            "disposition": "cut_insufficient_handles",
            "reason": f"Transition d (2 -> 3) at frame {cut}: {spare} spare frames",
        }
    case = Finished(tmp_path, monkeypatch, old, new)
    report = case.run("safe")
    assert report["status"] == "updated" and not report["rowsRefused"]
    _assert_at_the_script(case)
    _assert_reads_back(case)


def test_a_plain_cut_keeps_its_message_when_one_of_two_changes_is_chosen(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Row 1 alone moves the cut from 20 to 24. Row 4 waits for the next update."""
    old = _compiled(monkeypatch, "build-1", FOUR)
    new = _compiled(monkeypatch, "build-2", [(1, 14), (2, 10), (3, 10), (4, 16)])
    for script, cut in ((old, 20), (new, 24)):
        _dissolve(script, 2, 3, cut)
        script[1]["transitions"][0] |= {
            "disposition": "cut_insufficient_handles",
            "reason": f"Transition d (2 -> 3) at frame {cut}: no spare frames",
        }
    case = Finished(tmp_path, monkeypatch, old, new)
    report = case.run(["1"])
    assert [row["label"][:5] for row in report["rowsUpdated"]] == ["Row 1"]
    _assert_reads_back(case)
    (kept,) = timeline_baseline.load_baseline(case.output).manifest["transitions"]
    assert (kept["boundaryFrame"], kept["reason"]) == (
        24,
        "Transition d (2 -> 3) at frame 24: no spare frames",
    )
    case.baseline, case.output = case.output, tmp_path / "next"
    assert case.run("safe")["status"] == "updated"
    _assert_at_the_script(case)
    _assert_reads_back(case)
