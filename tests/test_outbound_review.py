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
