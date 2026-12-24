"""Keep current script queues a correction for Resolve (accepted #137 addendum, T2/T3).

The answer is about one edit the editor made, not about the row for ever. Each
queued correction remembers what Resolve held when it was answered. If Resolve has
changed that row again, the correction is stale and the row needs a new review.
Nothing here writes to Resolve: carrying a correction out belongs to #593.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping, Sequence
from typing import Any

from .review_target_rules import KEEP, inbound_cards, resolve_changes
from .review_transitions import (
    NEIGHBOR_UNPROVED,
    REPLACEMENT_UNPROVED,
    boundary_rows,
    planned,
)

Json = dict[str, Any]


def _covered(card: Mapping[str, Any]) -> list[str]:
    return list(card.get("coveredRows", card["rows"]))


def _what_resolve_holds(
    case: Mapping[str, Any],
    history: Mapping[str, Any],
    resolve: Mapping[str, Any],
    card: Mapping[str, Any],
) -> tuple[list[Any], list[str]]:
    """This card's edit, placed relative to its own row so a ripple isn't a change."""
    if "boundaryRows" in card:
        after = card["after"] or {}
        return [card["before"], after], [
            t["resolveItemId"] for t in after.get("all", [after]) if t
        ]
    rows, order = _covered(card), resolve["nowOrder"]
    seen = {
        i["resolveItemId"]: i for r in case["observation"]["rows"] for i in r["items"]
    }
    facts: list[Any] = []
    touched: set[str] = set()
    for saved in case["baselineMap"]["rows"]:
        row = saved["rowId"]
        if row not in rows:
            continue
        before = order[: order.index(row)][-1:] if row in resolve["moved"] else None
        slide = resolve["slides"].get(row, 0)
        for item in saved["items"]:
            now = seen.get(item["resolveItemId"], {"status": ["removed"]})
            changes = {k: v["after"] for k, v in now.get("changes", {}).items()}
            if framing := history.get("framing", {}).get(item["resolveItemId"]):
                changes["framing"] = framing["after"]
            moved = changes.pop("startFrame", item["startFrame"]) - item["startFrame"]
            moved -= slide
            gone = "removed" in now["status"]
            facts.append(
                [
                    row,
                    before,
                    item["resolveItemId"],
                    None if gone else [moved, changes, now.get("cannotRead", [])],
                ]
            )
            if gone or changes or moved or before is not None:
                touched.add(item["resolveItemId"])
    for entry in resolve["added"]:
        if entry["owner"] not in rows and not set(entry["covers"]) & set(rows):
            continue
        item = entry["item"]
        beside = entry["after"] or entry["owner"]
        start = resolve["starts"].get(beside, 0)
        facts.append(
            [
                beside,
                {k: v for k, v in item.items() if k not in ("startFrame", "offline")},
                item["startFrame"] - start,
            ]
        )
        touched.add(item["resolveItemId"])
    return sorted(facts, key=repr), sorted(touched)


def _correction(
    case: Mapping[str, Any],
    history: Mapping[str, Any],
    resolve: Mapping[str, Any],
    card: Mapping[str, Any],
) -> Json:
    facts, items = _what_resolve_holds(case, history, resolve, card)
    # A new build starts from new clips, so an answer never outlives its own.
    build = case["baselineMap"].get("buildId")
    state = json.dumps([build, _covered(card), card["kinds"], facts], sort_keys=True)
    reason = None
    if "boundaryRows" in card:
        if card.get("cannotAccept"):
            reason = card["cannotAccept"]
        elif card["before"] and card["after"]:
            reason = REPLACEMENT_UNPROVED
    else:
        beside = {
            row
            for key, plan in planned(case["baselineManifest"]).items()
            if plan["fits"]
            for row in boundary_rows(key)
        }
        if beside & set(_covered(card)):
            reason = NEIGHBOR_UNPROVED
    after = next(
        (e["after"] for e in resolve["added"] if e["owner"] == card["rows"][0]), None
    )
    return {
        "rows": _covered(card),
        "kinds": card["kinds"],
        "afterRowId": after if card["kinds"] == ["new-row"] else None,
        "resolveItemIds": items,
        "cannotUpdate": reason,
        "resolveState": hashlib.sha256(state.encode()).hexdigest(),
    }


def corrections_for(
    case: Mapping[str, Any], history: Mapping[str, Any], cards: Sequence[Json]
) -> list[Json]:
    """What Resolve must change back for the cards answered Keep current script."""
    resolve = resolve_changes(case, history)
    return [
        _correction(case, history, resolve, c)
        for c in cards
        if c.get("decision") == KEEP
    ]


def current_corrections(
    case: Mapping[str, Any], history: Mapping[str, Any]
) -> tuple[list[Json], list[Json]]:
    """Queued corrections that still describe Resolve, and those that don't."""
    queued = history.get("corrections", [])
    if not queued:
        return [], []
    resolve = resolve_changes(case, history)
    now = {
        _correction(case, history, resolve, card)["resolveState"]
        for card in inbound_cards(case, history)
        if not card["blocked"]
    }
    live = [c for c in queued if c["resolveState"] in now]
    return live, [c for c in queued if c["resolveState"] not in now]


def corrected_rows(corrections: Sequence[Mapping[str, Any]]) -> set[str]:
    return {row for c in corrections for row in c["rows"]}
