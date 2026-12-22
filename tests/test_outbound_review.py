import json
from pathlib import Path

from vera_timeline_agent.three_way_compare_cli import outbound_review_input


def test_c17a_conflict_and_offline_identity() -> None:
    path = Path(__file__).parent / "data/review_scenarios/C17a/outbound.json"
    case = json.loads(path.read_text())
    case["observation"]["rows"][0]["items"][0]["offline"] = True
    result = outbound_review_input(case, ["new-source"])
    assert result["resolveChangedRows"] == ["r15"]
    event = next(
        event
        for event in case["baselineManifest"]["events"]
        if event["eventId"] == "r1-a1-vo-r1"
    )
    assert set(result["offlineSourceIds"]) == {
        "new-source",
        event["provenance"]["sourceId"],
    }


def test_moved_music_source_slip_blocks_old_owner() -> None:
    from vera_timeline_agent.review_target_rules import RESOLVE_FIRST, outbound_cards

    path = Path(__file__).parent / "data/review_scenarios/C15c/outbound.json"
    case = json.loads(path.read_text())
    item = next(
        item
        for row in case["observation"]["rows"]
        for item in row["items"]
        if item.get("eventId") == "music-M1"
    )
    item["status"] = ["trimmed"]
    item["changes"] = {
        "sourceStartFrame": {"before": 0, "after": 30},
        "sourceEndFrame": {"before": 900, "after": 930},
    }
    assert outbound_review_input(case)["resolveChangedRows"] == ["r8"]
    cards, _ = outbound_cards(case, {})
    assert [(c["rows"], c["disposition"], c["blockedReason"]) for c in cards] == [
        (["r8"], "blocked", RESOLVE_FIRST)
    ]


def test_moved_music_offline_blocks_old_owner() -> None:
    from vera_timeline_agent.review_target_rules import OFFLINE, outbound_cards

    path = Path(__file__).parent / "data/review_scenarios/C15c/outbound.json"
    case = json.loads(path.read_text())
    cards, _ = outbound_cards(case, {"offline": ["src-harbor-tide-bed"]})
    assert [(c["rows"], c["disposition"], c["blockedReason"]) for c in cards] == [
        (["r8"], "blocked", OFFLINE)
    ]
