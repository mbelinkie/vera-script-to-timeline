"""#1430: native item identities, passage minimality and inbound card grouping."""

import json
from itertools import combinations, permutations
from typing import Any

import pytest
from vera_timeline_agent.observe_timeline_cli import _item_change
from vera_timeline_agent.review_target_cli import DEFAULT_ROOT
from vera_timeline_agent.review_target_rules import _stable_order, inbound_review
from vera_timeline_agent.row_timeline_map import observe_item_details


def case(name: str) -> dict[str, Any]:
    return json.loads((DEFAULT_ROOT / name / "inbound.json").read_text())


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
        ("C13", [["r6"], ["r7"]]),
        ("C04", [["r4b"]]),
    ],
)
def test_passage_trim_trade_and_gap(name: str, expected: list[list[str]]) -> None:
    assert [c["rows"] for c in inbound_review(case(name))["cards"]] == expected


def test_move_into_gap_and_duplicate_media() -> None:
    data = case("C04")
    rows = data["observation"]["rows"]
    gap = rows.pop()["items"][0]
    base = next(r for r in data["baselineMap"]["rows"] if r["rowId"] == "r8")
    row = next(r for r in rows if r["rowId"] == "r8")
    for item, saved in zip(row["items"], base["items"], strict=True):
        item["changes"]["startFrame"]["after"] = (
            gap["startFrame"] + saved["startFrame"] - base["startFrame"]
        )
    cards = inbound_review(data)["cards"]
    assert [c["rows"] for c in cards] == [["r8"]]
    copy = dict(
        gap, mediaId=base["items"][0]["mediaId"], startFrame=0, durationFrames=40
    )
    rows.append({"rowId": "r1", "items": [copy]})
    assert [c["rows"] for c in inbound_review(data)["cards"]] == [["r8"], ["r1"]]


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
    before = {**saved, **observe_item_details(clip)}
    clip.zoom = 1.5
    after = {**saved, **observe_item_details(clip)}
    rows[0]["items"][1] = _item_change(before, after)
    result = inbound_review(data)
    assert result["offline"] == [saved["resolveItemId"]]
    assert result["cards"][0]["rows"] == ["r1"]
    assert result["cards"][0]["kinds"] == ["row-edited"]
    rows[0]["items"][1] = _item_change(before, before)
    assert [c["rows"] for c in inbound_review(data)["cards"]] == [["r4b"]]
