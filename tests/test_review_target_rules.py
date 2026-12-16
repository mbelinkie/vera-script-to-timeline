"""TL#1403: the target review rules give the #137 design's cards for every example."""

from __future__ import annotations

import pytest
from vera_timeline_agent import review_target_cli as cli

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
