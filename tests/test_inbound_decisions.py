import json
from pathlib import Path
from typing import Any

import pytest
from vera_timeline_agent.review_target_cli import (
    DEFAULT_ROOT,
    judge_inbound,
    scenario_history,
)
from vera_timeline_agent.review_target_rules import inbound_review


def example(name: str) -> tuple[dict[str, Any], dict[str, Any]]:
    folder = DEFAULT_ROOT / name
    return json.loads((folder / "inbound.json").read_text()), scenario_history(folder)


@pytest.mark.parametrize("path", sorted(DEFAULT_ROOT.glob("*/inbound.json")))
def test_initial(path: Path) -> None:
    name = path.parent.name
    review = inbound_review(*example(name))
    cards = review["cards"]
    assert not judge_inbound(
        json.loads(path.with_name("design.json").read_text())["inbound"], cards
    )
    # Blocked cards never hold Reconcile back; I01 has only a Blocked card.
    assert review["canReconcile"] == all(c["blocked"] for c in cards)
    for card in cards:
        if card["blocked"]:
            assert card["blockedReason"] and not card["choices"]
            assert card["decision"] is None
        else:
            assert card["decision"] == "Undecided"
    if name == "I03":
        assert cards[0]["fulfils"]


def test_mixed_review() -> None:
    args = example("CR-I")
    answers = {r: "Defer" for r in ("r18", "r3", "r6", "r13")}
    assert not inbound_review(*args, answers)["canReconcile"]
    answers["r15"] = "Combine both changes"
    assert inbound_review(*args, answers)["canReconcile"]
    with pytest.raises(ValueError):
        inbound_review(*args, dict(answers, r9="Accept Resolve"))


def test_conflict_and_passage() -> None:
    with pytest.raises(ValueError):
        inbound_review(*example("C17b"), {"r15": "Combine both changes"})
    assert inbound_review(*example("C06"), {"r11": "Keep current script"})[
        "canReconcile"
    ]
    assert inbound_review(*example("C07"), {"r5": "Accept Resolve"})["canReconcile"]


def test_deferred_passage_survives_rebuild_but_stays_with_its_timeline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from vera_timeline_agent.review_memory import (
        last_review,
        memory_path,
        remember_review,
    )

    monkeypatch.setenv("HOME", str(tmp_path))
    case, _ = example("C06")
    document = case["currentDocument"]
    saved = case["baselineMap"]
    path = memory_path(document, saved)
    remember_review(path, inbound_review(case, answers={"r11": "Defer"}), case)
    rebuilt = memory_path(document, dict(saved, buildId="next"))
    history = last_review(rebuilt)
    assert history["deferred"] == ["r11", "r12", "r13"]
    assert inbound_review(example("C03b")[0], history)["cards"][0]["carriedOver"]
    assert not last_review(memory_path(document, dict(saved, timelineId="other")))[
        "deferred"
    ]
    assert not last_review(memory_path(dict(document, id="other"), saved))["deferred"]
