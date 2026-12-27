"""#1430: native item identities, passage minimality and inbound card grouping."""

import json
from itertools import combinations, permutations
from typing import Any

import pytest
from vera_timeline_agent.inbound_write import reconcile_script
from vera_timeline_agent.observe_timeline_cli import _item_change
from vera_timeline_agent.review_target_cli import DEFAULT_ROOT, judge_inbound
from vera_timeline_agent.review_target_rules import (
    _stable_order,
    inbound_review,
    outbound_resolve_rows,
    resolve_changes,
)
from vera_timeline_agent.row_timeline_map import observe_item_details


def case(name: str) -> dict[str, Any]:
    data: dict[str, Any] = json.loads(
        (DEFAULT_ROOT / name / "inbound.json").read_text()
    )
    return data


def seen(data: dict[str, Any], row: str, track: str) -> dict[str, Any]:
    items = next(r for r in data["observation"]["rows"] if r["rowId"] == row)["items"]
    found: dict[str, Any] = next(i for i in items if f"-{track}-" in i["eventId"])
    return found


def test_minimum_against_all_subsets() -> None:
    rows = list("abcdef")
    for order in permutations(rows):
        moved = _stable_order(rows, order)
        kept = [r for r in order if r not in moved]
        assert kept == sorted(kept)
        assert not any(list(s) == sorted(s) for s in combinations(order, len(kept) + 1))
    assert _stable_order(rows, list("cdefab")) == {"a", "b"}
    assert _stable_order(rows, list("defabc")) == {"a", "b", "c"}


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("C06", [["r11", "r12", "r13"]]),
        ("C07", [["r5"]]),
        ("C13", [["r6", "r7"]]),
        ("C04", [["r4b"]]),
    ],
)
def test_passage_trim_trade_and_gap(name: str, expected: list[list[str]]) -> None:
    assert [c["rows"] for c in inbound_review(case(name))["cards"]] == expected


def test_c13_the_rules_check_catches_two_cards() -> None:
    folder = DEFAULT_ROOT / "C13"
    want = json.loads((folder / "design.json").read_text())["inbound"]
    (card,) = inbound_review(case("C13"))["cards"]
    assert judge_inbound(want, [card]) == []
    split = [{**card, "rows": [row]} for row in card["rows"]]
    assert judge_inbound(want, split) == [
        "r6+r7: design has one card; rules split it or add other rows"
    ]


def drag_c13(data: dict[str, Any]) -> None:
    """The same trade made by moving the clips instead of replacing their media."""
    for row, by in (("r6", 300), ("r7", -300)):
        clip = seen(data, row, "v2")
        before = next(
            i["startFrame"]
            for r in data["baselineMap"]["rows"]
            for i in r["items"]
            if i["eventId"] == clip["eventId"]
        )
        clip.update(
            status=["moved"],
            changes={"startFrame": {"before": before, "after": before + by}},
        )


def test_c13_clips_dragged_into_each_others_rows_are_one_card() -> None:
    data = case("C13")
    drag_c13(data)
    assert [c["rows"] for c in inbound_review(data)["cards"]] == [["r6", "r7"]]


def test_accepting_dragged_c13_gives_each_row_the_clip_now_in_it() -> None:
    data = case("C13")
    drag_c13(data)
    script = json.dumps(data["currentDocument"]).encode()
    result = json.loads(reconcile_script(script, data, {"r6": "Accept Resolve"}))
    rows = {b["id"]: b for b in result["activeDraft"]["blocks"]}
    clips = {
        row: {
            c["name"]: (c["offset"], c["durationFrames"])
            for c in rows[row]["resolveCut"]["clips"]
        }
        for row in ("r6", "r7")
    }
    assert clips == {
        "r6": {"oc-dock": (0, 300), "channel-light_0818": (0, 264)},
        "r7": {"oc-dock-2": (0, 300), "sensor-opening_0817": (0, 230)},
    }


def test_two_replacements_that_are_not_a_trade_stay_two_cards() -> None:
    data = case("C13")
    change = seen(data, "r7", "v2")["changes"]
    change["mediaId"]["after"], change["name"]["after"] = "media-other", "other"
    assert [c["rows"] for c in inbound_review(data)["cards"]] == [["r6"], ["r7"]]


def test_accepting_c13_records_both_pairings_from_one_answer() -> None:
    data = case("C13")
    script = json.dumps(data["currentDocument"]).encode()
    result = json.loads(reconcile_script(script, data, {"r6": "Accept Resolve"}))
    rows = {b["id"]: b for b in result["activeDraft"]["blocks"]}
    names = {
        row: [c["name"] for c in rows[row]["resolveCut"]["clips"]]
        for row in ("r6", "r7")
    }
    assert "channel-light_0818" in names["r6"]
    assert "sensor-opening_0817" in names["r7"]
    assert "sensor-opening_0817" not in names["r6"]


def test_accepting_a_trade_with_a_moved_row_moves_only_that_row() -> None:
    data = case("C13")
    order = ["r7", "r8", "r6"]
    for row in data["observation"]["rows"]:
        if row["rowId"] not in order:
            continue
        saved = next(
            r for r in data["baselineMap"]["rows"] if r["rowId"] == row["rowId"]
        )
        by = 1500 + 300 * order.index(row["rowId"]) - saved["startFrame"]
        for item, before in zip(row["items"], saved["items"], strict=True):
            item["status"] = ["moved"]
            item.setdefault("changes", {})["startFrame"] = {
                "before": before["startFrame"],
                "after": before["startFrame"] + by,
            }
    (card,) = inbound_review(data)["cards"]
    assert sorted(card["rows"]) == ["r6", "r7"]
    script = json.dumps(data["currentDocument"]).encode()
    answers = {card["rows"][0]: "Accept Resolve"}
    blocks = json.loads(reconcile_script(script, data, answers))["activeDraft"]
    ids = [b["id"] for b in blocks["blocks"] if b["type"] != "section"]
    assert ids[4:9] == ["r5", "r7", "r8", "r6", "r9"]


def test_move_into_gap_and_duplicate_media() -> None:
    data = case("C04")
    rows = data["observation"]["rows"]
    gap = rows.pop()["items"][0]
    for shifted in rows:
        for clip in shifted["items"]:
            if "moved" in clip["status"]:
                clip["changes"]["startFrame"]["after"] += 24
    base = next(r for r in data["baselineMap"]["rows"] if r["rowId"] == "r9")
    row = next(r for r in rows if r["rowId"] == "r9")
    for item, saved in zip(row["items"], base["items"], strict=True):
        item["changes"]["startFrame"]["after"] = (
            gap["startFrame"] + saved["startFrame"] - base["startFrame"]
        )
    cards = inbound_review(data)["cards"]
    assert [c["rows"] for c in cards] == [["r9"]]
    copy = dict(
        gap, mediaId=base["items"][1]["mediaId"], startFrame=0, durationFrames=40
    )
    rows[0]["items"].append(copy)
    assert [c["rows"] for c in inbound_review(data)["cards"]] == [["r9"], ["r1"]]


def test_heading_unites_both_edited_rows() -> None:
    data = case("I01")
    rows = data["observation"]["rows"]
    item = next(r for r in rows if r["rowId"] == "r10")["items"][0]
    item.update(
        status=["trimmed"], changes={"durationFrames": {"before": 300, "after": 299}}
    )
    (card,) = inbound_review(data)["cards"]
    assert card["blocked"] and card["rows"] == ["r9", "r10"]


def test_native_reframe_and_offline_without_removal() -> None:
    class Clip:
        zoom = 1.0

        def GetProperty(self) -> dict[str, float]:
            return {"ZoomX": self.zoom}

        def GetMediaPoolItem(self) -> "Clip":
            return self

        def GetClipProperty(self, key: str) -> str:
            return "/missing/vera-test.mov" if key == "File Path" else ""

    data = case("C04")
    rows = data["observation"]["rows"]
    saved = data["baselineMap"]["rows"][0]["items"][1]
    clip = Clip()
    # The build's map holds what its own read-back saw: no media ID here either.
    saved.update(observe_item_details(clip))
    before = dict(saved)
    clip.zoom = 1.5
    after = {**saved, **observe_item_details(clip)}
    rows[0]["items"][1] = _item_change(before, after)
    result = inbound_review(data)
    assert result["offline"] == [saved["resolveItemId"]]
    assert result["cards"][0]["rows"] == ["r1"]
    assert result["cards"][0]["kinds"] == ["row-edited"]
    rows[0]["items"][1] = _item_change(before, before)
    assert [c["rows"] for c in inbound_review(data)["cards"]] == [["r4b"]]


def test_swapped_passages_with_trim_are_one_decision() -> None:
    data = case("C06")
    row = next(r for r in data["observation"]["rows"] if r["rowId"] == "r12")
    clip = row["items"][1]
    clip["status"].append("trimmed")
    clip["changes"]["durationFrames"] = {"before": 300, "after": 290}
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r11", "r12", "r13"]


def test_two_clips_with_a_space_between_have_distinct_row_ids() -> None:
    data = case("C04")
    gap = data["observation"]["rows"][-1]["items"]
    # One empty frame between them; without it they touch and are one row (#1895).
    gap[0]["durationFrames"] = 137
    gap.insert(0, dict(gap[0], resolveItemId="copy", startFrame=1338))
    cards = inbound_review(data)["cards"]
    assert [c["rows"] for c in cards] == [["r4b"], ["r4c"]]


def test_clips_stacked_in_a_gap_are_one_new_row() -> None:
    """#1895: V1 and V2 clips over the same gap are one moment in the script."""
    data = case("I09")
    gap = next(r for r in data["observation"]["rows"] if r["rowId"] is None)["items"]
    assert [(i["trackKind"], i["trackIndex"]) for i in gap] == [
        ("video", 1),
        ("video", 2),
    ]
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r4b"]
    assert card["kinds"] == ["new-row"]
    # The row holds both clips, whichever track Resolve lists first.
    for items in (gap, gap[::-1]):
        gap[:] = items
        added = resolve_changes(data, {})["added"]
        assert {e["item"]["resolveItemId"]: e["owner"] for e in added} == {
            "res-editor-marker-buoy_0830": "r4b",
            "res-editor-salt-crystal-cu_0915": "r4b",
        }


@pytest.mark.parametrize("track", [1, 2])
def test_clips_touching_end_to_end_in_a_gap_are_one_new_row(track: int) -> None:
    """#1895: the Producer's Dec 21 decision, on one track or across two."""
    data = case("C04")
    gap = data["observation"]["rows"][-1]["items"]
    first = gap[0]
    end = first["startFrame"] + first["durationFrames"]
    gap.insert(
        0, dict(first, resolveItemId="next", startFrame=end - 60, trackIndex=track)
    )
    first["durationFrames"] -= 60
    gap[0]["durationFrames"] = 60
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r4b"]
    owners = {e["owner"] for e in resolve_changes(data, {})["added"]}
    assert owners == {"r4b"}


def test_chained_clips_in_a_gap_are_one_new_row() -> None:
    # B touches only C, which joins it to A.
    data = case("C04")
    gap = data["observation"]["rows"][-1]["items"]
    start = gap[0]["startFrame"]
    gap[0]["durationFrames"] = 40
    for uid, offset in (("c", 30), ("b", 60)):
        gap.append(dict(gap[0], resolveItemId=uid, startFrame=start + offset))
    assert [c["rows"] for c in inbound_review(data)["cards"]] == [["r4b"]]


@pytest.mark.parametrize("field", ["startFrame", "durationFrames"])
def test_unreadable_added_clip_keeps_the_other_cards(field: str) -> None:
    data = case("C04")
    clean = inbound_review(data)
    assert clean["cannotTell"] == []
    gap = data["observation"]["rows"][-1]["items"]
    gap.append(dict(gap[0], resolveItemId="unreadable", **{field: None}))
    result = inbound_review(data)
    assert result["cards"] == clean["cards"]
    assert result["cannotTell"] == ["unreadable"]
    # Reconciling now would leave the editor's clip out of the script.
    answers = {c["rows"][0]: c["choices"][0] for c in result["cards"]}
    assert inbound_review(case("C04"), {}, answers)["canReconcile"]
    assert not inbound_review(data, {}, answers)["canReconcile"]
    script = json.dumps(data["currentDocument"]).encode()
    with pytest.raises(ValueError, match="timing Resolve could not read"):
        reconcile_script(script, data, answers)
    # An outbound update could still land on a clip nobody can place.
    with pytest.raises(ValueError, match="readable timing"):
        outbound_resolve_rows(data)


def test_visual_inside_section_merges_at_first_row() -> None:
    data = case("I01")
    rows = data["observation"]["rows"]
    rows[-1]["items"][0]["startFrame"] -= 300
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r8"]
    assert "merge" in card["kinds"] and not card["blocked"]


def test_leftward_cutaway_is_not_a_passage_move() -> None:
    data = case("C18")
    row = next(r for r in data["observation"]["rows"] if r["rowId"] == "r6")
    start = row["items"][-1]["changes"]["startFrame"]
    start["after"] = 1350
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r6"] and card["kinds"] == ["row-edited"]
    # Clear of its row and over two others, it is no longer r6's to keep (#2100).
    start["after"] = 1150
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r4", "r5", "r6"] and card["blocked"]
    assert "rows-moved" not in card["kinds"]


def test_crossing_stays_in_timeline_order_when_only_second_row_edited() -> None:
    data = case("I01")
    rows = data["observation"]["rows"]
    first = next(r for r in rows if r["rowId"] == "r9")["items"][1]
    first.pop("changes")
    first["status"] = ["unchanged"]
    second = next(r for r in rows if r["rowId"] == "r10")["items"][0]
    second.update(
        status=["trimmed"], changes={"durationFrames": {"before": 300, "after": 299}}
    )
    (card,) = inbound_review(data)["cards"]
    assert card["rows"] == ["r9", "r10"] and card["blocked"]


def test_linked_audio_in_a_gap_is_one_new_row() -> None:
    data = case("C04")
    gap = data["observation"]["rows"][-1]["items"]
    gap.append(dict(gap[0], resolveItemId="linked-audio", trackKind="audio"))
    assert [c["rows"] for c in inbound_review(data)["cards"]] == [["r4b"]]


def test_placeholder_without_source_range_still_compares() -> None:
    data = case("C01")
    expected = inbound_review(data)["cards"]
    for manifest in ("baselineManifest", "currentManifest"):
        for event in data[manifest]["events"]:
            if event["kind"] not in {"music", "script_marker", "narration"}:
                event["sourceRange"] = None
                event["provenance"]["deliveredSourceHash"] = None
                break
    assert inbound_review(data)["cards"] == expected
