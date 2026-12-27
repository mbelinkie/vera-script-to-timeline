"""Run the #137 review examples through the target review rules (TL#1403).

This runner applies the inbound review and outbound prototype to fixtures in
``tests/data/review_scenarios`` and compares the cards it makes with
``design.json``. "Same" means the target rules give the design's cards;
"Differs" lists each difference, which is either a rule still to write or a
place where the design treats like cases differently.

    uv run python -m vera_timeline_agent.review_target_cli
    uv run python -m vera_timeline_agent.review_target_cli --json
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from .review_memory import deferred_rows
from .review_target_rules import inbound_review, outbound_cards

DEFAULT_ROOT = (
    Path(__file__).resolve().parents[2] / "tests" / "data" / "review_scenarios"
)
SAME, DIFFERS, NOT_RUN = "Same", "Differs", "Not run"

Json = dict[str, Any]


def _load(path: Path) -> Json:
    value = json.loads(path.read_text())
    if not isinstance(value, dict):
        raise ValueError(f"{path} is not a JSON object")
    return value


def _rows(cards: Sequence[Mapping[str, Any]]) -> dict[str, Mapping[str, Any]]:
    return {row: card for card in cards for row in card["rows"]}


def _summary_counts(text: str) -> dict[str, int]:
    return {word: int(n) for n, word in re.findall(r"(\d+) ([a-z]+)", text)}


def _split_cards(want: Mapping[str, Any], cards: Sequence[Json]) -> list[str]:
    """``cards`` in a design lists the rows that share one decision."""
    made = [sorted(card["rows"]) for card in cards]
    return [
        f"{'+'.join(rows)}: design has one card; rules split it or add other rows"
        for rows in want.get("cards", [])
        if sorted(rows) not in made
    ]


def judge_inbound(want: Mapping[str, Any], cards: Sequence[Json]) -> list[str]:
    notes = _split_cards(want, cards)
    got = _rows(cards)
    expected_rows = set(want["rows"])
    for row in sorted(set(got) - expected_rows):
        notes.append(f"{row}: rules make a card; design has none")
    per_row = want.get("perRow", {})
    for row in want["rows"]:
        card = got.get(row)
        if card is None:
            notes.append(f"{row}: design has a card; rules make none")
            continue
        blocked = bool(want.get("blocked")) or per_row.get(row) == "blocked"
        if blocked != card["blocked"]:
            notes.append(f"{row}: design blocked={blocked}, rules {card['blocked']}")
            continue
        if blocked:
            reason = want.get("blockedReason")
            if reason and reason != card.get("blockedReason"):
                notes.append(f"{row}: design reason {reason!r}")
            continue
        state = want.get("states", {}).get(row, want.get("state", "resolve_changed"))
        if card["state"] != state:
            notes.append(f"{row}: design {state}, rules {card['state']}")
        if "choices" in want and card["choices"] != want["choices"]:
            notes.append(
                f"{row}: design choices {want['choices']}, rules {card['choices']}"
            )
        for flag in ("dormant", "carriedOver"):
            wanted = want.get("rowFlags", {}).get(row, {}).get(flag, want.get(flag))
            if bool(wanted) != bool(card.get(flag)):
                notes.append(f"{row}: design {flag}={bool(wanted)}")
    cut = " ".join(w["text"] for c in cards for w in c.get("cutWords", []))
    if cut != want.get("cutWords", ""):
        notes.append(f"design cuts {want.get('cutWords', '')!r}, rules {cut!r}")
    if "summary" in want:
        counts = _summary_counts(want["summary"])
        decide = sum(1 for c in cards if not c["blocked"])
        blocked = sum(1 for c in cards if c["blocked"])
        if (counts.get("to", decide), counts.get("blocked", 0)) != (decide, blocked):
            notes.append(
                f"design summary {want['summary']!r}; rules {decide} to decide · "
                f"{blocked} blocked"
            )
    return notes


def judge_outbound(
    want: Mapping[str, Any], cards: Sequence[Json], extra: Mapping[str, Any]
) -> list[str]:
    notes = _split_cards(want, cards)
    if want["disposition"] == "none":
        return [f"rules make {len(cards)} card(s); design none"] if cards else []
    got = _rows(cards)
    for row in sorted(set(got) - set(want["rows"])):
        notes.append(f"{row}: rules make a card; design has none")
    per_row = want.get("perRow", {})
    for row in want["rows"]:
        card = got.get(row)
        expected = per_row.get(row, want["disposition"])
        if card is None:
            notes.append(f"{row}: design {expected}; rules make no card")
            continue
        if card["disposition"] != expected:
            notes.append(
                f"{row}: design {expected}, rules {card['disposition']}"
                + (f" ({card['blockedReason']})" if card.get("blockedReason") else "")
            )
        reason = want.get("blockedReason")
        if (
            reason
            and card["disposition"] == expected
            and reason != card["blockedReason"]
        ):
            notes.append(
                f"{row}: design reason {reason!r}, rules {card['blockedReason']!r}"
            )
        skipped = want.get("rowFlags", {}).get(row, {}).get("skippedLastUpdate")
        if bool(skipped) != bool(card.get("skippedLastUpdate")):
            notes.append(f"{row}: design skippedLastUpdate={bool(skipped)}")
        if bool(want.get("marker")) != bool(card.get("marker")):
            notes.append(f"{row}: design marker={bool(want.get('marker'))}")
    if bool(want.get("newerVersion")) != bool(extra.get("newerVersion")):
        notes.append(f"design newerVersion={bool(want.get('newerVersion'))}")
    if "summary" in want:
        counts = _summary_counts(want["summary"])
        selected = sum(1 for c in cards if c["disposition"] == "selected")
        blocked = sum(1 for c in cards if c["disposition"] == "blocked")
        if (counts.get("selected", 0), counts.get("blocked", 0)) != (selected, blocked):
            notes.append(
                f"design summary {want['summary']!r}; rules {selected} selected · "
                f"{blocked} blocked"
            )
    return notes


def scenario_history(folder: Path) -> Json:
    future = folder / "future.json"
    history = _load(future) if future.exists() else {}
    previous = folder / "previous-review.json"
    if previous.exists():
        review = _load(previous)
        earlier = _load(folder.parent / review["example"] / "inbound.json")
        history["deferred"] = deferred_rows(
            inbound_review(earlier, answers=review["answers"])
        )
    return history


def run(root: Path) -> list[Json]:
    index = _load(root / "index.json")
    report: list[Json] = []
    for eid in index["live"]:
        folder = root / eid
        design = _load(folder / "design.json")
        future = scenario_history(folder)
        entry: Json = {"id": eid, "story": design["story"]}
        ran = False
        if "inbound" in design and (folder / "inbound.json").exists():
            cards = inbound_review(_load(folder / "inbound.json"), future)["cards"]
            entry["inbound"] = {
                "notes": judge_inbound(design["inbound"], cards),
                "cards": cards,
            }
            ran = True
        if "outbound" in design and (folder / "outbound.json").exists():
            latest = folder / "latest-script.json"
            cards, extra = outbound_cards(
                _load(folder / "outbound.json"),
                future,
                latest_document=_load(latest) if latest.exists() else None,
            )
            entry["outbound"] = {
                "notes": judge_outbound(design["outbound"], cards, extra),
                "cards": cards,
            }
            ran = True
        notes = entry.get("inbound", {}).get("notes", []) + entry.get(
            "outbound", {}
        ).get("notes", [])
        entry["verdict"] = (DIFFERS if notes else SAME) if ran else NOT_RUN
        entry["notExpressible"] = design.get("notExpressible", [])
        report.append(entry)
    return report


def _cell(side: Mapping[str, Any] | None) -> str:
    if side is None:
        return "-"
    shown = ", ".join(
        "+".join(c["rows"])
        + (" blocked" if c.get("blocked") or c.get("disposition") == "blocked" else "")
        for c in side["cards"]
    )
    return (shown or "no cards") + (
        " — " + "; ".join(side["notes"]) if side["notes"] else ""
    )


def table(report: Sequence[Mapping[str, Any]]) -> str:
    lines = [
        "| ID | Result | #123 inbound cards | S05 outbound cards |",
        "|---|---|---|---|",
    ]
    for entry in report:
        if entry["verdict"] == NOT_RUN:
            why = "; ".join(entry["notExpressible"])
            lines.append(f"| {entry['id']} | {NOT_RUN} | {why} | |")
            continue
        lines.append(
            f"| {entry['id']} | {entry['verdict']} | {_cell(entry.get('inbound'))} | "
            f"{_cell(entry.get('outbound'))} |"
        )
    return "\n".join(lines)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    parser.add_argument("--json", action="store_true", help="full results as JSON")
    args = parser.parse_args(argv)
    report = run(args.root)
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(table(report))
        counts: dict[str, int] = {}
        for entry in report:
            counts[entry["verdict"]] = counts.get(entry["verdict"], 0) + 1
        print("\n" + ", ".join(f"{k}: {v}" for k, v in sorted(counts.items())))
    return 0


if __name__ == "__main__":
    sys.exit(main())
