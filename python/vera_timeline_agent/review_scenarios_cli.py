"""Run the TL#137 review examples through VERA's existing three-way rules (TL#1403).

Each example in ``tests/data/review_scenarios/<ID>/`` holds the #102 three-way
input (``inbound.json`` for the #123 review, ``outbound.json`` for the S05
review), the #104 delivery views, and ``design.json``: what the hand-decided
#137 design shows. The rules run unchanged:

* inbound: ``three_way_compare.compare_three_way_rows``;
* outbound: the same comparison, then ``timeline_update.plan_rows`` (on a
  Resolve that can move and trim clips, 21.2, unless ``--resolve-21-1``),
  ``choose_rows(..., "safe")``, ``freeze_plan`` and ``global_gaps``.

The table says, per example, whether the rules reach the design's result:
Match, Mismatch, or No rule yet. Inbound outcome choices (Accept Resolve /
Keep current script / Combine / Defer) have no rule anywhere yet (#102 leaves
adopting Resolve changes out on purpose), so they are reported once as a
candidate rule rather than marking every example.

    uv run python -m vera_timeline_agent.review_scenarios_cli
    uv run python -m vera_timeline_agent.review_scenarios_cli --json
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from .three_way_compare import compare_three_way_rows
from .timeline_update import (
    UpdatePlanError,
    choose_rows,
    freeze_plan,
    global_gaps,
    plan_rows,
)

DEFAULT_ROOT = (
    Path(__file__).resolve().parents[2] / "tests" / "data" / "review_scenarios"
)
MATCH, MISMATCH, NO_RULE, NOT_RUN = "Match", "Mismatch", "No rule yet", "Not run"
_RANK = {MISMATCH: 3, NO_RULE: 2, MATCH: 1, NOT_RUN: 0}

Json = dict[str, Any]


def _load(path: Path) -> Json:
    value = json.loads(path.read_text())
    if not isinstance(value, dict):
        raise ValueError(f"{path} is not a JSON object")
    return value


def _compare(fixture: Mapping[str, Any]) -> Json:
    return compare_three_way_rows(
        fixture["baselineManifest"],
        fixture["baselineMap"],
        fixture["baselineDocument"],
        fixture["currentManifest"],
        fixture["currentDocument"],
        fixture["observation"],
    )


def run_inbound(fixture: Mapping[str, Any]) -> Json:
    comparison = _compare(fixture)
    rows = {
        row["rowId"]: {
            "state": row["state"],
            "blocked": row["blocked"],
            "shiftFrames": row["shiftFrames"],
            "hazards": row["hazards"],
            "reason": row["reason"],
        }
        for row in comparison["rows"]
        if row["state"] != "unchanged" or row["blocked"]
    }
    return {
        "rows": rows,
        "globalConflict": comparison.get("globalConflict"),
        "unassigned": [
            item["name"]
            for row in fixture["observation"]["rows"]
            if row["rowId"] is None
            for item in row["items"]
        ],
    }


def run_outbound(
    fixture: Mapping[str, Any], delivery: Mapping[str, Any], *, can_retime: bool
) -> Json:
    comparison = _compare(fixture)
    plans = plan_rows(
        baseline_manifest=fixture["baselineManifest"],
        baseline_view=delivery["baselineView"],
        baseline_document=fixture["baselineDocument"],
        current_manifest=fixture["currentManifest"],
        current_view=delivery["currentView"],
        current_document=fixture["currentDocument"],
        saved_map=fixture["baselineMap"],
        comparison=comparison,
        observation=fixture["observation"],
        takes=delivery["takes"],
        can_retime=can_retime,
    )
    selected = choose_rows(plans, "safe")
    frozen = None
    if selected:
        try:
            frozen = freeze_plan(
                plans,
                selected,
                source="script-v4",
                target="timeline-v4",
                baseline="timeline-v3",
            )
        except UpdatePlanError as error:  # pragma: no cover - reported, not hidden
            frozen = {"error": str(error)}
    states = {row["rowId"]: row for row in comparison["rows"]}
    rows = {}
    for plan in plans:
        disposition = (
            "blocked"
            if plan["refusal"] is not None
            else "selected"
            if plan["rowId"] in selected
            else "skipped"
        )
        three_way = states[plan["rowId"]]
        rows[plan["rowId"]] = {
            "disposition": disposition,
            "state": three_way["state"],
            "scriptChange": three_way["scriptChange"],
            "shiftFrames": three_way["shiftFrames"],
            "conflict": plan["conflict"],
            "refusal": plan["refusal"],
            "routes": sorted({edit.get("route", "none") for edit in plan["edits"]}),
            "group": plan["group"],
        }
    return {
        "rows": rows,
        "sectionMarkerChanges": {
            key: value["scriptChange"]
            for key, value in comparison.get("sectionMarkerChanges", {}).items()
            if value["scriptChange"] != "unchanged"
        },
        "globalGaps": global_gaps(
            delivery["baselineView"], delivery["currentView"], comparison
        ),
        "frozenPlan": None
        if frozen is None
        else frozen.get("error")
        or [
            {
                "id": item["change"]["id"],
                "disposition": item["disposition"],
                "rows": sorted(
                    {e["rowId"] for e in item["change"]["edits"] if "rowId" in e}
                ),
            }
            for item in frozen["changes"]
        ],
    }


def judge_inbound(
    design: Mapping[str, Any], result: Mapping[str, Any]
) -> tuple[str, list[str]]:
    want = design["inbound"]
    notes: list[str] = []
    verdict = MATCH
    rows = result["rows"]
    per_row = want.get("perRow", {})
    for row_id in want["rows"]:
        got = rows.get(row_id)
        expected_blocked = want.get("blocked") or per_row.get(row_id) == "blocked"
        if expected_blocked:
            verdict = max(verdict, NO_RULE, key=_RANK.__getitem__)
            notes.append(
                f"{row_id}: design Blocked; the rules have no inbound Blocked rule "
                f"(rules: {got['state'] if got else 'unchanged'})"
            )
            continue
        expected = want.get("states", {}).get(
            row_id, want.get("state", "resolve_changed")
        )
        if got is None:
            verdict = MISMATCH
            notes.append(
                f"{row_id}: rules see no change; design shows a Resolve change"
            )
        elif got["state"] != expected:
            verdict = MISMATCH
            notes.append(f"{row_id}: rules {got['state']}, design {expected}")
    extra = [row for row in rows if row not in want["rows"]]
    if extra:
        verdict = MISMATCH
        notes.append(
            f"rules also flag {len(extra)} other row(s) as changed: {', '.join(extra)}"
        )
    for flag, text in (
        ("dormant", "dormant hidden visuals"),
        ("carriedOver", "'Deferred last review' carry-over"),
        ("compatible", "compatible both-sides change (Combine)"),
    ):
        if want.get(flag):
            if flag != "compatible":
                verdict = max(verdict, NO_RULE, key=_RANK.__getitem__)
            notes.append(f"no rule for {text}")
    if result["unassigned"]:
        notes.append(
            "Resolve clip(s) not tied to one row: " + ", ".join(result["unassigned"])
        )
    return verdict, notes


def judge_outbound(
    design: Mapping[str, Any], result: Mapping[str, Any]
) -> tuple[str, list[str]]:
    want = design["outbound"]
    notes: list[str] = []
    verdict = MATCH
    rows = result["rows"]
    if want.get("marker"):
        verdict = MISMATCH if result["globalGaps"] else MATCH
        notes.append(
            "design Selected; rules: "
            + ("; ".join(result["globalGaps"]) or "no gap")
            + f" (markers {result['sectionMarkerChanges']})"
        )
        return verdict, notes
    if want["disposition"] == "none":
        if rows:
            verdict = MISMATCH
            notes.append(f"rules plan {len(rows)} row(s); design says already current")
        return verdict, notes
    per_row = want.get("perRow", {})
    for row_id in want["rows"]:
        expected = per_row.get(row_id, want["disposition"])
        got = rows.get(row_id)
        if got is None:
            verdict = MISMATCH
            notes.append(f"{row_id}: not in the rules' plan; design {expected}")
            continue
        if got["disposition"] != expected:
            verdict = MISMATCH
            why = got["refusal"] or (
                "conflict, left out of 'all safe'" if got["conflict"] else ""
            )
            notes.append(
                f"{row_id}: rules {got['disposition']}, design {expected}: {why}"
            )
    blocked_extra = [
        row
        for row, got in rows.items()
        if row not in want["rows"] and got["disposition"] == "blocked"
    ]
    if blocked_extra:
        notes.append(f"{len(blocked_extra)} shifted row(s) also refused")
    moving = [row for row in rows if row not in want["rows"]]
    if moving and not blocked_extra:
        notes.append(f"{len(moving)} later row(s) move with it")
    if want.get("newerVersion"):
        verdict = max(verdict, NO_RULE, key=_RANK.__getitem__)
        notes.append("no rule raises 'Newer script version available'")
    return verdict, notes


def run(root: Path, *, can_retime: bool = True) -> list[Json]:
    index = _load(root / "index.json")
    report: list[Json] = []
    for eid in index["live"]:
        folder = root / eid
        design = _load(folder / "design.json")
        entry: Json = {
            "id": eid,
            "story": design["story"],
            "notExpressible": design.get("notExpressible", []),
        }
        verdicts = []
        if "inbound" in design and (folder / "inbound.json").exists():
            result = run_inbound(_load(folder / "inbound.json"))
            verdict, notes = judge_inbound(design, result)
            entry["inbound"] = {"verdict": verdict, "notes": notes, "result": result}
            verdicts.append(verdict)
        if "outbound" in design and (folder / "outbound.json").exists():
            result = run_outbound(
                _load(folder / "outbound.json"),
                _load(folder / "outbound.delivery.json"),
                can_retime=can_retime,
            )
            verdict, notes = judge_outbound(design, result)
            entry["outbound"] = {"verdict": verdict, "notes": notes, "result": result}
            verdicts.append(verdict)
        entry["verdict"] = max(verdicts, key=_RANK.__getitem__) if verdicts else NOT_RUN
        report.append(entry)
    for eid, why in index["retired"].items():
        report.append(
            {"id": eid, "story": why, "verdict": "Retired", "notExpressible": []}
        )
    return report


def _cell(side: Mapping[str, Any] | None) -> str:
    if side is None:
        return "-"
    return (
        f"{side['verdict']}: " + "; ".join(side["notes"])
        if side["notes"]
        else side["verdict"]
    )


def table(report: Sequence[Mapping[str, Any]]) -> str:
    lines = ["| ID | Verdict | #123 inbound | S05 outbound |", "|---|---|---|---|"]
    for entry in report:
        inbound, outbound = entry.get("inbound"), entry.get("outbound")
        if entry["verdict"] == NOT_RUN:
            inbound = outbound = None
            reason = "; ".join(entry["notExpressible"])
            lines.append(f"| {entry['id']} | {NOT_RUN} | {reason} | |")
            continue
        lines.append(
            f"| {entry['id']} | {entry['verdict']} | "
            f"{_cell(inbound)} | {_cell(outbound)} |"
        )
    return "\n".join(lines)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    parser.add_argument("--json", action="store_true", help="full results as JSON")
    parser.add_argument(
        "--resolve-21-1",
        action="store_true",
        help="plan for a Resolve that cannot move or trim clips in place",
    )
    args = parser.parse_args(argv)
    report = run(args.root, can_retime=not args.resolve_21_1)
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
