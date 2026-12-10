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
