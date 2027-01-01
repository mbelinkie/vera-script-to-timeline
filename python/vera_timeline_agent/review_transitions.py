"""Picture transitions in both reviews (T24, the accepted #137 addendum T1-T8).

A transition belongs to the divider between two rows, never to a row. Its card is
named after that boundary ("r14|r15"; "|r1" is the opening), so it can never share
an answer with either row. A boundary that did not exist before starts as Cut and
inherits nothing. Only an effect whose settings Resolve reports in full can be
written into the script. For every other one the review says what it can't read.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from itertools import pairwise
from typing import Any
from uuid import NAMESPACE_URL, uuid5

from .transition_delivery_v2 import QUALIFIED_SWISH, is_swish

Json = dict[str, Any]

# Without Accept, an unreadable transition can only stay as it is (T8).
KEEP_OR_DEFER = ["Keep current script", "Defer"]
UNKNOWN_EFFECT = "Unknown transition · settings not readable"
NOT_AT_A_DIVIDER = "This transition is not between two rows, so a script can't hold it."
ODD_LENGTH = "A script transition needs an even number of frames."
OPENING_FADE = "VERA can't tell whether this opening fade can be rebuilt."
REPLACEMENT_UNPROVED = "Replacing a transition in Resolve is not proved yet."
NEIGHBOR_UNPROVED = "Changing a row next to a transition is not proved yet."
WONT_FIT = (
    "The requested transition is too long for the adjacent clips or available "
    "handles. Shorten it or choose Cut."
)
_VALUES = ("effect", "durationFrames", "alignment", "angle")


def boundary_id(before: str | None, after: str) -> str:
    return f"{before or ''}|{after}"


def boundary_rows(boundary: str) -> list[str]:
    return [row for row in boundary.split("|") if row]


def is_boundary(row: str) -> bool:
    return "|" in row


def planned(manifest: Mapping[str, Any]) -> dict[str, Json]:
    """The transitions a build was asked for, by boundary."""
    out: dict[str, Json] = {}
    for plan in manifest.get("transitions", []):
        out[boundary_id(plan.get("fromRowId"), plan["toRowId"])] = {
            "effect": "Swish" if is_swish(plan) else plan["effectIdentity"]["name"],
            "durationFrames": plan["requestedDurationFrames"],
            "alignment": plan["alignment"],
            **({"angle": plan["angle"]} if "angle" in plan else {}),
            "fits": plan["disposition"] == "apply",
        }
    return out


def _values(transition: Mapping[str, Any] | None) -> Json | None:
    if transition is None:
        return None
    return {k: transition[k] for k in _VALUES if k in transition}


def root_track(manifest: Mapping[str, Any]) -> int:
    root = manifest.get("roles", {}).get("primaryRootTrackId")
    return next((t["index"] for t in manifest.get("tracks", []) if t["id"] == root), 1)


def _effect(found: Mapping[str, Any]) -> Any:
    """What the script calls it: Swish is Resolve's own Fusion Pan Left."""
    pan = found.get("name") == QUALIFIED_SWISH["name"] and found.get("builtIn") is False
    return "Swish" if pan else found.get("name")


def _read(found: Mapping[str, Any], cut: int) -> Json:
    """One observed transition at one cut, with a reason if a script can't hold it."""
    start, end = found["startFrame"], found["endFrame"]
    alignment = {
        (True, False): "left",
        (False, True): "right",
    }.get((end == cut, start == cut)) or ("center" if start + end == 2 * cut else None)
    value: Json = {
        "resolveItemId": found["resolveItemId"],
        "effect": _effect(found),
        "durationFrames": end - start,
        "alignment": alignment,
    }
    # A Fusion transition can carry a built-in one's name (RK-40), and only
    # Cross Dissolve has no other settings to miss.
    known = found.get("name") == "Cross Dissolve" and found.get("builtIn") is True
    if not known or alignment is None:
        value["cannotAccept"] = UNKNOWN_EFFECT
    elif (end - start) % 2:
        value["cannotAccept"] = ODD_LENGTH
    return value


def resolve_transitions(
    observation: Mapping[str, Any],
    manifest: Mapping[str, Any],
    now_order: Sequence[str],
    spans: Mapping[str, tuple[int, int]],
    new_rows: Sequence[tuple[int, int]],
) -> Json:
    """Which boundaries' transitions the editor changed, and what can't be placed.

    ``changes`` maps a boundary to its values before and after. ``parted`` lists
    built transitions whose two rows no longer meet, which the card for the row
    change covers. An observation made before transitions were read has none of
    this and is reported as ``unread``.
    """
    before = {k: v for k, v in planned(manifest).items() if v["fits"]}
    out: Json = {
        "changes": {},
        "parted": [],
        "unplaced": [],
        "unread": "transitions" not in observation,
        "unreadAngles": [],
    }
    if out["unread"]:
        return out
    # Every place two rows follow each other, and the frame of the cut if they meet.
    cuts: dict[str, int | None] = {}
    if now_order:
        cuts[boundary_id(None, now_order[0])] = spans[now_order[0]][0]
    for left, right in pairwise(now_order):
        end, start = spans[left][1], spans[right][0]
        if any(end <= s and e <= start for s, e in new_rows):
            continue
        cuts[boundary_id(left, right)] = start if start == end else None
    root = root_track(manifest)
    now: dict[str, list[Json]] = {}
    for found in observation["transitions"]:
        start, end = found.get("startFrame"), found.get("endFrame")
        if start is None or end is None or end <= start:
            out["unplaced"].append(found["resolveItemId"])
            continue
        at = [
            key
            for key, cut in cuts.items()
            if cut is not None and start <= cut <= end and found["trackIndex"] == root
        ]
        if len(at) == 1:
            cut = cuts[at[0]]
            assert cut is not None
            now.setdefault(at[0], []).append(_read(found, cut))
            continue
        # Inside a row, or on another track: name it by the row it sits in.
        row = next((r for r in now_order if spans[r][0] <= start < spans[r][1]), None)
        if row is None or at:
            out["unplaced"].append(found["resolveItemId"])
            continue
        value = {
            "resolveItemId": found["resolveItemId"],
            "effect": found.get("name"),
            "durationFrames": end - start,
            "cannotAccept": NOT_AT_A_DIVIDER,
        }
        # Perhaps a built one whose cut has moved away under it: never "removed".
        built = [
            key
            for key in before
            if key in cuts and cuts[key] is None and row in boundary_rows(key)
        ]
        if built and found["trackIndex"] == root:
            value["cannotAccept"] = UNKNOWN_EFFECT
        now.setdefault(built[0] if built else boundary_id(row, row), []).append(value)
    for key in before.keys() - cuts.keys():
        out["parted"].append(key)
    for key in sorted(before.keys() | now.keys()):
        if key in out["parted"]:
            continue
        old, seen = before.get(key), now.get(key, [])
        new = seen[0] if len(seen) == 1 else None
        if len(seen) > 1:
            new = {"cannotAccept": seen[0].get("cannotAccept", UNKNOWN_EFFECT)}
            new["all"] = seen
        if old and new and all(old[k] == new.get(k) for k in _VALUES[:3]):
            built_in = new.get("cannotAccept") is None
            # This read sees neither a wipe's angle nor a swish's blur.
            if built_in or old["effect"] in ("Edge Wipe", "Swish"):
                if "angle" in old:
                    # Its span is as built, but this read can't see the angle.
                    out["unreadAngles"].append(key)
                continue
        if new and "cannotAccept" not in new and key.startswith("|"):
            new["cannotAccept"] = OPENING_FADE
        out["changes"][key] = {"before": _values(old), "after": new}
    return out


def _kind(change: Mapping[str, Any]) -> str:
    if change["after"] is None:
        return "transition-removed"
    if change["after"].get("cannotAccept"):
        return "transition-unknown"
    return "transition-changed" if change["before"] else "transition-added"


def inbound_transition_cards(
    transitions: Mapping[str, Any],
    order: Sequence[str],
    script_changed: set[str],
    decide: list[str],
) -> list[Json]:
    cards = []
    changes = transitions["changes"]
    for key in sorted(changes, key=lambda k: order.index(boundary_rows(k)[-1])):
        change = changes[key]
        reason = (change["after"] or {}).get("cannotAccept")
        cards.append(
            {
                "direction": "inbound",
                "rows": [key],
                "boundaryRows": boundary_rows(key),
                "kinds": [_kind(change)],
                "before": change["before"],
                "after": change["after"],
                "state": "both_conflict"
                if key in script_changed
                else "resolve_changed",
                "blocked": False,
                "choices": KEEP_OR_DEFER if reason else decide,
                **({"cannotAccept": reason} if reason else {}),
            }
        )
    return cards


def script_transition_changes(
    baseline: Mapping[str, Any], current: Mapping[str, Any]
) -> dict[str, tuple[Json | None, Json | None]]:
    old, new = planned(baseline), planned(current)
    return {
        key: (old.get(key), new.get(key))
        for key in sorted(old.keys() | new.keys())
        if old.get(key) != new.get(key)
    }


def _edge(manifest: Mapping[str, Any], row: str, track: str) -> list[tuple[Any, ...]]:
    """A row's length and the clips on the transition's track, from its start."""
    events = [
        e
        for e in manifest["events"]
        if e["provenance"].get("blockId") == row
        and e["kind"] not in ("music", "script_marker")
    ]
    start = min((e["recordRange"]["startFrame"] for e in events), default=0)
    end = max((e["recordRange"]["endFrame"] for e in events), default=0)
    return [
        (end - start,),
        *sorted(
            (
                e["recordRange"]["startFrame"] - start,
                e["recordRange"]["endFrame"] - start,
                repr(e.get("sourceRange")),
                e["provenance"].get("deliveredSourceHash"),
            )
            for e in events
            if e["trackId"] == track
        ),
    ]


def unproved_neighbors(
    fixture: Mapping[str, Any], order: Sequence[str], placed: Sequence[str]
) -> tuple[set[str], set[str]]:
    """T5 outbound: rows whose change touches a transition, and parted boundaries.

    ``placed`` are the rows the script added or moved.
    """
    old, new = fixture["baselineManifest"], fixture["currentManifest"]
    rows: set[str] = set()
    parted: set[str] = set()
    for plan in old.get("transitions", []):
        if plan["disposition"] != "apply":
            continue
        before, after = plan.get("fromRowId"), plan["toRowId"]
        ends = [r for r in (before, after) if r]
        place = {r: order.index(r) for r in ends if r in order}
        together = len(place) == len(ends) and (
            place[after] == (place[before] + 1 if before else 0)
        )
        if not together:
            parted.add(boundary_id(before, after))
            rows.update(ends)
            if len(place) == len(ends):
                first = place[before] + 1 if before else 0
                rows.update(r for r in order[first : place[after]] if r in placed)
        for row in ends:
            if _edge(old, row, plan["trackId"]) != _edge(new, row, plan["trackId"]):
                rows.add(row)
    return rows, parted


def _row_before(resolve: Mapping[str, Any], row: str) -> list[str | None]:
    now = resolve["nowOrder"]
    return [now[now.index(row) - 1] if now.index(row) else None]


def beside_resolve_transitions(
    fixture: Mapping[str, Any],
    resolve: Mapping[str, Any],
    order: Sequence[str],
    placed: Sequence[str],
) -> dict[str, str]:
    """Why script changes next to a transition the editor added or changed wait.

    ``order`` is the script's rows now and ``placed`` those it added or moved. Such
    a row would part the two joined rows if nothing that stays put lies between.
    """
    refused: dict[str, str] = {}
    # Rows a new one can't be told apart from, because Resolve has none there.
    loose = {*placed, *resolve["moved"]} | (set(order) - set(resolve["nowOrder"]))
    script = script_transition_changes(
        fixture["baselineManifest"], fixture["currentManifest"]
    )
    # A clip put in a gap has no divider yet, so its transition is named by a row.
    gaps = {e["after"] for e in resolve["added"] if e["kind"] == "new-row"}
    for key, change in resolve["transitions"]["changes"].items():
        if change["after"] is None:
            continue
        before, _, after = key.partition("|")
        refused.update(dict.fromkeys(boundary_rows(key), NEIGHBOR_UNPROVED))
        if before == after and not gaps & {before, *_row_before(resolve, before)}:
            continue  # Inside one row, so nothing goes between.
        for row, step in ((before, 1), (after, -1)):
            if row not in order:
                continue
            place = order.index(row) + step
            while 0 <= place < len(order) and order[place] in loose:
                if order[place] in placed:
                    refused[order[place]] = NEIGHBOR_UNPROVED
                place += step
        for other, (_, new) in script.items():
            left, _, right = other.partition("|")
            if new and other == key:
                refused[other] = REPLACEMENT_UNPROVED
            elif (before and left == before) or right == after:
                refused[other] = NEIGHBOR_UNPROVED
    return refused


def outbound_transition_cards(
    fixture: Mapping[str, Any], order: Sequence[str], parted: set[str]
) -> list[Json]:
    changes = script_transition_changes(
        fixture["baselineManifest"], fixture["currentManifest"]
    )
    cards: list[Json] = []
    for key, (old, new) in changes.items():
        # A parted transition goes with the row change that parted it.
        if key in parted and new is None:
            continue
        reason = None
        if new and not new["fits"]:
            reason = WONT_FIT
        elif new and old and old["fits"]:
            reason = REPLACEMENT_UNPROVED
        kind = "removed" if new is None else "changed" if old else "added"
        cards.append(
            {
                "direction": "outbound",
                "rows": [key],
                "boundaryRows": boundary_rows(key),
                "kinds": [f"transition-{kind}"],
                "before": _values(old),
                "after": _values(new),
                "transitionReason": reason,
            }
        )
    cards.sort(key=lambda c: _position(c["boundaryRows"][-1], order))
    return cards


def _position(row: str, order: Sequence[str]) -> int:
    return order.index(row) if row in order else len(order)


def write_transition(document: Json, boundary: str, after: Json | None) -> None:
    """Record one accepted transition, or Cut, exactly as Resolve has it."""
    if after and after.get("cannotAccept"):
        raise ValueError(f"Cannot accept {boundary}: {after['cannotAccept']}")
    pairs = document.get("rowTransitions", [])
    kept = [
        p for p in pairs if boundary_id(p.get("fromRowId"), p["toRowId"]) != boundary
    ]
    if after:
        before, _, row = boundary.partition("|")
        identity = f"{document['id']}:transition:{boundary}:{after['resolveItemId']}"
        kept.append(
            {
                "id": str(uuid5(NAMESPACE_URL, identity)),
                "fromRowId": before,
                "toRowId": row,
                "effect": after["effect"],
                "settings": {
                    "durationFrames": after["durationFrames"],
                    "alignment": after["alignment"],
                },
                "state": "active",
            }
        )
    if kept:
        document["rowTransitions"] = kept
    else:
        document.pop("rowTransitions", None)


def settle_transitions(document: Json, written: set[str]) -> None:
    """After rows moved, no transition may claim a divider that is gone.

    As in the script page, one whose rows parted is kept for review. One whose
    row was removed goes with it.
    """
    rows = [b for b in document["activeDraft"]["blocks"] if b.get("type") != "section"]
    ids = [b["id"] for b in rows]
    parked = {r["id"] for b in document.get("stash", []) for r in b.get("rows", [])}
    dividers = {boundary_id(a, b) for a, b in pairwise(ids)}
    if ids:
        dividers.add(boundary_id(None, ids[0]))
    kept = []
    for pair in document.get("rowTransitions", []):
        ends = [r for r in (pair.get("fromRowId"), pair["toRowId"]) if r]
        key = boundary_id(pair.get("fromRowId"), pair["toRowId"])
        if all(r in ids for r in ends):
            if key not in dividers and pair.get("state") == "active":
                if key in written:
                    raise ValueError(
                        f"Cannot accept the transition at {key}: its rows are not "
                        "next to each other in the script. Accept their move first."
                    )
                pair["state"] = "needs_review"
        elif not all(r in ids or r in parked for r in ends):
            if key in written:
                raise ValueError(
                    f"Cannot accept the transition at {key}: one of its rows is "
                    "not in the script."
                )
            continue
        kept.append(pair)
    if kept:
        document["rowTransitions"] = kept
    else:
        document.pop("rowTransitions", None)
