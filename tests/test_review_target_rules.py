"""TL#1403: the target review rules give the #137 design's cards for every example."""

from __future__ import annotations

import pytest
from vera_timeline_agent import review_target_cli as cli
from vera_timeline_agent.review_target_rules import Json, outbound_cards, script_changes

REPORT = {entry["id"]: entry for entry in cli.run(cli.DEFAULT_ROOT)}
NOT_RUNNABLE = {"I07", "O01a", "O08", "O10"}


@pytest.mark.parametrize("example", sorted(REPORT))
def test_target_rules_give_the_design(example: str) -> None:
    entry = REPORT[example]
    if example in NOT_RUNNABLE:
        assert entry["verdict"] == cli.NOT_RUN
        return
    notes = entry.get("inbound", {}).get("notes", []) + entry.get("outbound", {}).get(
        "notes", []
    )
    assert entry["verdict"] == cli.SAME, notes


def test_a_ripple_is_one_change() -> None:
    """Removing r11-r13 slides every later row, but only the removal is a card."""
    cards = REPORT["C05"]["inbound"]["cards"]
    assert [card["rows"] for card in cards] == [["r11", "r12", "r13"]]


def _music_bed(event_id: str, owner: str, end_row: str) -> Json:
    return {
        "eventId": event_id,
        "kind": "music",
        "trackId": "A2",
        "recordRange": {"startFrame": 10, "endFrame": 20},
        "sourceRange": {"startFrame": 0, "endFrame": 10},
        "provenance": {
            "blockId": owner,
            "sourceId": "music-source",
            "deliveredSourceHash": "music-hash",
        },
        "music": {
            "startRowId": owner,
            "endRowId": end_row,
            "gainDb": -12,
            "requestedEndFrame": 20,
        },
    }


def _outbound_fixture(
    current_rows: list[str], baseline_music: list[Json], current_music: list[Json]
) -> Json:
    def document(rows: list[str]) -> Json:
        return {
            "activeDraft": {
                "blocks": [
                    {"id": row, "type": "narration", "text": row} for row in rows
                ]
            }
        }

    return {
        "baselineDocument": document(["r1"]),
        "currentDocument": document(current_rows),
        "baselineManifest": {"events": baseline_music},
        "currentManifest": {"events": current_music},
        "baselineMap": {"rows": []},
        "observation": {"rows": []},
    }


def _selected_card(rows: list[str], kinds: list[str]) -> Json:
    return {
        "direction": "outbound",
        "rows": rows,
        "kinds": kinds,
        "disposition": "selected",
        "blockedReason": None,
    }


def test_outbound_new_row_with_new_music_is_one_selected_card() -> None:
    fixture = _outbound_fixture(["r1", "new"], [], [_music_bed("bed", "new", "new")])
    cards, extra = outbound_cards(fixture, {})
    assert cards == [_selected_card(["new"], ["music", "rows-added"])]
    assert extra == {"newerVersion": False}


def test_outbound_adjacent_new_music_owners_share_one_card() -> None:
    fixture = _outbound_fixture(
        ["r1", "new1", "new2"],
        [],
        [
            _music_bed("bed1", "new1", "new2"),
            _music_bed("bed2", "new2", "new2"),
            _music_bed("bed3", "new1", "new1"),
        ],
    )
    cards, _ = outbound_cards(fixture, {})
    assert cards == [_selected_card(["new1", "new2"], ["music", "rows-added"])]


def test_outbound_moved_music_keeps_baseline_owner() -> None:
    fixture = _outbound_fixture(
        ["r1", "new"],
        [_music_bed("bed", "r1", "r1")],
        [_music_bed("bed", "new", "new")],
    )
    cards, _ = outbound_cards(fixture, {})
    assert cards == [
        _selected_card(["new"], ["rows-added"]),
        _selected_card(["r1"], ["music"]),
    ]


def test_outbound_music_owner_absent_from_both_snapshots_is_rejected() -> None:
    fixture = _outbound_fixture(["r1"], [], [_music_bed("bed", "missing", "r1")])
    with pytest.raises(
        ValueError, match="Music review owner is absent from both snapshots: missing"
    ):
        outbound_cards(fixture, {})


@pytest.mark.parametrize("example", sorted(REPORT))
def test_only_the_newer_side_is_marked(example: str) -> None:
    """T23: inbound marks Resolve, outbound marks Script; a conflict marks both."""
    from vera_timeline_agent.review_target_rules import MARK_COLOUR, expected_marks

    for review, plain in (("inbound", "SCRIPT"), ("outbound", "RESOLVE")):
        views = expected_marks(example, review)
        for kinds in views.values():
            assert set(kinds) <= set(MARK_COLOUR)
        conflict = review == "inbound" and example in {"C17a", "C17b", "CR-I"}
        if not conflict:
            assert views[plain] == [], (example, review)


def test_red_means_gone() -> None:
    from vera_timeline_agent.review_target_rules import MARK_COLOUR

    red = {kind for kind, colour in MARK_COLOUR.items() if colour == "red"}
    assert red == {
        "card-removed",
        "strike",
        "row-removed",
        "moved-from",
        "music-removed",
        "section-removed",
    }


def test_review_memory_from_prior_answers_and_live_script() -> None:
    for example in ("I08", "CR-I"):
        cards = REPORT[example]["inbound"]["cards"]
        assert [
            c["rows"] for c in cards if c.get("badge") == "Deferred last review"
        ] == [["r13"]]
    (card,) = REPORT["O03"]["outbound"]["cards"]
    assert card["badge"] == "Newer script version available"
    assert card["action"] == "Update row"
    assert card["newerRows"] == ["r15"]


def test_only_changed_open_cards_offer_update() -> None:
    import copy
    import json

    from vera_timeline_agent.review_target_rules import outbound_cards

    case = json.loads((cli.DEFAULT_ROOT / "O02/outbound.json").read_bytes())
    frozen = case["currentDocument"]
    latest = copy.deepcopy(frozen)
    rows = {b["id"]: b for b in latest["activeDraft"]["blocks"]}
    rows["r1"]["text"] = "Outside the review"
    assert not outbound_cards(case, {}, latest_document=latest)[1]["newerVersion"]
    rows["r13"]["text"] = "Rewritten after opening"
    cards, extra = outbound_cards(case, {}, latest_document=latest)
    assert extra["newerVersion"]
    assert [c["rows"] for c in cards if "action" in c] == [["r13"]]
    assert not outbound_cards(case, {}, latest_document=frozen)[1]["newerVersion"]
    latest["id"] = "another-script"
    with pytest.raises(ValueError, match="another project or document"):
        outbound_cards(case, {}, latest_document=latest)


def test_a_youtube_page_turned_on_is_a_script_change() -> None:
    """#165: otherwise accepting Resolve's trim would drop the page unseen."""

    def manifest(**extra: object) -> Json:
        clip = {
            "eventId": "clip",
            "kind": "primary_visual",
            "trackId": "v1",
            "recordRange": {"startFrame": 0, "endFrame": 10},
            "sourceRange": {"startFrame": 0, "endFrame": 10},
            "provenance": {"blockId": "r1", "deliveredSourceHash": "media"},
        }
        return {"events": [{**clip, **extra}]}

    document = {"activeDraft": {"blocks": [{"id": "r1", "type": "narration"}]}}
    case = {
        "baselineDocument": document,
        "currentDocument": document,
        "baselineManifest": manifest(),
        "currentManifest": manifest(),
    }
    assert script_changes(case)["changed"] == {}
    case["currentManifest"] = manifest(youtubePageComposite={"version": 1})
    assert script_changes(case)["changed"] == {"r1": {"clip"}}
