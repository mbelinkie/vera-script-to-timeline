"""#593: the timeline left by applying only some of a script's length changes."""

from __future__ import annotations

from typing import Any

import pytest
from test_update_timeline_cli import ROWS, _build, _transition
from vera_timeline_agent.timeline_mixed import (
    MixedLayoutError,
    project_mixed,
    row_extents,
)

OLD = {row: (f"clip-{row}", 10) for row in ROWS}


def _pair(
    changed: dict[str, tuple[str, int]], **kwargs: Any
) -> tuple[Any, Any, Any, Any]:
    _, base_manifest, base_view = _build("build-1", OLD, **kwargs)
    _, manifest, view = _build("build-2", {**OLD, **changed}, **kwargs)
    return base_manifest, base_view, manifest, view


def _spans(manifest: Any, kind: str = "primary_visual") -> dict[str, tuple[int, int]]:
    return {
        event["provenance"]["blockId"]: (
            event["recordRange"]["startFrame"],
            event["recordRange"]["endFrame"],
        )
        for event in manifest["events"]
        if event["kind"] == kind
    }


def test_choosing_one_of_two_length_changes_applies_only_that_one() -> None:
    changed = {"row-1": ("clip-row-1", 14), "row-3": ("clip-row-3", 6)}
    bm, bv, cm, cv = _pair(changed)
    manifest, view = project_mixed(bm, bv, cm, cv, {"row-1"}, ROWS)
    assert _spans(manifest) == {
        "row-1": (0, 14),
        "row-2": (14, 24),
        "row-3": (24, 34),  # row 3 keeps its old length; it only moves
    }
    assert view["timeline"] == {"startFrame": 0, "durationFrames": 34}
    # The delivery view agrees with the manifest clip for clip.
    for event in view["events"]:
        record = manifest["events"][
            [e["eventId"] for e in manifest["events"]].index(event["id"])
        ]["recordRange"]
        assert event["recordRange"] == {
            "startFrame": record["startFrame"],
            "durationFrames": record["endFrame"] - record["startFrame"],
        }
        assert event["v2Event"]["recordRange"] == record
    # Row 3's clip is the earlier one, not the current script's shorter one.
    assert {s["id"] for s in view["sources"]} == {f"src-clip-{r}" for r in ROWS}


def test_the_other_choice_leaves_the_first_row_alone_and_pulls_row_three() -> None:
    changed = {"row-1": ("clip-row-1", 14), "row-3": ("clip-row-3", 6)}
    bm, bv, cm, cv = _pair(changed)
    manifest, view = project_mixed(bm, bv, cm, cv, {"row-3"}, ROWS)
    assert _spans(manifest) == {
        "row-1": (0, 10),
        "row-2": (10, 20),
        "row-3": (20, 26),
    }
    assert view["timeline"]["durationFrames"] == 26


def test_choosing_every_changed_row_gives_the_current_timeline() -> None:
    changed = {"row-1": ("clip-row-1", 14), "row-3": ("clip-row-3", 6)}
    bm, bv, cm, cv = _pair(changed)
    manifest, view = project_mixed(bm, bv, cm, cv, set(changed), ROWS)
    assert manifest["events"] == cm["events"]
    assert view["events"] == cv["events"]
    assert view["timeline"] == cv["timeline"]


def test_choosing_nothing_gives_the_earlier_timeline() -> None:
    bm, bv, cm, cv = _pair({"row-2": ("clip-row-2", 14)})
    manifest, view = project_mixed(bm, bv, cm, cv, set(), ROWS)
    assert manifest["events"] == bm["events"]
    assert view["events"] == bv["events"]
    assert view["timeline"] == bv["timeline"]


def test_a_chosen_row_that_keeps_its_length_moves_nothing() -> None:
    bm, bv, cm, cv = _pair({"row-2": ("new-picture", 10), "row-3": ("clip-row-3", 14)})
    manifest, view = project_mixed(bm, bv, cm, cv, {"row-2"}, ROWS)
    assert _spans(manifest) == {
        "row-1": (0, 10),
        "row-2": (10, 20),
        "row-3": (20, 30),
    }
    assert {e["id"]: e["sourceId"] for e in view["events"]}["event-row-2"] == (
        "src-new-picture"
    )
    assert view["timeline"]["durationFrames"] == 30


def test_row_gaps_are_kept() -> None:
    bm, bv, cm, cv = _pair({"row-1": ("clip-row-1", 14)})
    for manifest in (bm, cm):  # A two-frame gap before row 3 in both scripts.
        for event in manifest["events"]:
            if event["provenance"]["blockId"] == "row-3":
                event["recordRange"] = {
                    "startFrame": event["recordRange"]["startFrame"] + 2,
                    "endFrame": event["recordRange"]["endFrame"] + 2,
                }
    manifest, _ = project_mixed(bm, bv, cm, cv, {"row-1"}, ROWS, current_order=ROWS)
    assert _spans(manifest)["row-3"] == (26, 36)  # 22 before, plus 4


def test_a_chosen_row_whose_neighbours_changed_is_refused() -> None:
    bm, bv, cm, cv = _pair({"row-1": ("clip-row-1", 14)})
    with pytest.raises(MixedLayoutError, match="space between"):
        project_mixed(
            bm, bv, cm, cv, {"row-1"}, ROWS, current_order=("row-1", "row-3", "row-2")
        )


def test_a_row_not_in_both_builds_cannot_be_chosen() -> None:
    bm, bv, cm, cv = _pair({"row-1": ("clip-row-1", 14)})
    with pytest.raises(MixedLayoutError, match="not in both"):
        project_mixed(bm, bv, cm, cv, {"row-9"}, ROWS)


def test_markers_and_unowned_clips_tie_every_length_change_together() -> None:
    bm, bv, cm, cv = _pair({"row-1": ("clip-row-1", 14)})
    bv["markers"] = [{"id": "m", "frame": 3}]
    with pytest.raises(MixedLayoutError, match="every changed row together"):
        project_mixed(bm, bv, cm, cv, {"row-1"}, ROWS)
    # Without a length change nothing moves, so a marker does not matter.
    bm, bv, cm, cv = _pair({"row-2": ("new-picture", 10)})
    bv["markers"] = [{"id": "m", "frame": 3}]
    project_mixed(bm, bv, cm, cv, {"row-2"}, ROWS)


def test_a_music_bed_follows_the_rows_it_covers() -> None:
    bm, bv, cm, cv = _pair({"row-2": ("clip-row-2", 14)}, bed="theme")
    manifest, view = project_mixed(bm, bv, cm, cv, {"row-2"}, ROWS)
    music = next(e for e in manifest["events"] if e["kind"] == "music")
    assert music["recordRange"] == {"startFrame": 0, "endFrame": 34}
    assert music["music"]["requestedEndFrame"] == 34
    assert music["sourceRange"] == {"startFrame": 0, "endFrame": 34}
    shown = next(e for e in view["events"] if e["id"] == "music-cue")
    assert shown["recordRange"] == {"startFrame": 0, "durationFrames": 34}
    assert shown["sourceRange"] == {"startFrame": 0, "durationFrames": 34}
    assert shown["v2Event"] is music
    # Row 2 was not chosen: the earlier bed is stretched, not the current one.
    manifest, _ = project_mixed(bm, bv, cm, cv, set(), ROWS)
    assert next(e for e in manifest["events"] if e["kind"] == "music")[
        "recordRange"
    ] == {"startFrame": 0, "endFrame": 30}


def test_a_short_bed_keeps_its_length_and_moves_with_its_row() -> None:
    bm, bv, cm, cv = _pair({"row-1": ("clip-row-1", 14)}, bed="theme", short_bed=True)
    manifest, _ = project_mixed(bm, bv, cm, cv, {"row-1"}, ROWS)
    music = next(e for e in manifest["events"] if e["kind"] == "music")
    # Row 3 now starts at 24; the 6-frame bed on it moves, it is not stretched.
    assert music["recordRange"] == {"startFrame": 24, "endFrame": 30}


def test_a_transition_travels_with_its_cut_and_is_rewritten_only_for_both_rows() -> (
    None
):
    plan = {**_transition(), "boundaryFrame": 10, "startFrame": 8, "endFrame": 12}
    current_plan = {
        **plan,
        "requestedDurationFrames": 6,
        "startFrame": 7,
        "endFrame": 13,
    }
    bm, bv, cm, cv = _pair({"row-1": ("clip-row-1", 14)}, transitions=[plan])
    cm["transitions"] = [
        {**current_plan, "boundaryFrame": 14, "startFrame": 11, "endFrame": 17}
    ]
    manifest, _ = project_mixed(bm, bv, cm, cv, {"row-1"}, ROWS)
    (moved,) = manifest["transitions"]
    # Row 2 is not chosen, so the cut keeps the earlier dissolve and only moves.
    assert (moved["boundaryFrame"], moved["startFrame"], moved["endFrame"]) == (
        14,
        12,
        16,
    )
    assert moved["requestedDurationFrames"] == 4
    both, _ = project_mixed(bm, bv, cm, cv, {"row-1", "row-2"}, ROWS)
    assert both["transitions"][0]["requestedDurationFrames"] == 6
    assert both["transitions"][0]["boundaryFrame"] == 14


def test_extents_leave_out_music() -> None:
    bm, *_ = _pair({}, bed="theme")
    assert row_extents(bm)["row-1"] == (0, 10)
