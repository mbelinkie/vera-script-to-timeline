"""Mac check: add, remove and move rows of a finished timeline in Resolve (#593).

It builds one new throwaway project per case from the
synthetic media ``prepare_three_rows.py --rows-in-place`` writes, sets hand
work by script, runs the update command, reopens the project and reads it back.
It never opens or deletes a project it did not build. Stop at the first
failure; nothing is retried.

From the repository root, with Resolve Studio 21.2.0 build 6 open:

    export PYTHONPATH="$PWD"
    export RESOLVE_APP="/absolute/path/DaVinci Resolve.app"
    HERE=docs/investigations/issue-593
    uv run --frozen python $HERE/prepare_three_rows.py /tmp/vera-593 --rows-in-place
    uv run --frozen python $HERE/check_rows_in_place.py /tmp/vera-593 added
    # then the other cases

Afterwards delete the projects it names, by hand, by exact name.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from vera_timeline_agent.build_timeline_once import (
    _external_resolve,
    exclusive_resolve_build,
)
from vera_timeline_agent.timeline_update_native import (
    live_items,
    snapshot,
    timeline_by_uid,
    unexpected_changes,
)

CASES = ("longer", "shorter", "added", "removed", "moved", "mixed")
PREFIX = "VERA Delivery "
NOTE = "his own marker"
NOTE_OFFSET = 7


def read(path: Path) -> Any:
    return json.loads(path.read_text())


def run(module: str, *arguments: str) -> None:
    command = [sys.executable, "-m", f"vera_timeline_agent.{module}", *arguments]
    print("$", " ".join(command))
    subprocess.run(command, check=True, timeout=600)


def throwaway(resolve: Any, folder: Path) -> tuple[Any, Any]:
    """The project this script built, and its timeline. Anything else stops."""
    saved = read(folder / "row-timeline-map.json")
    project = resolve.GetProjectManager().GetCurrentProject()
    if (
        project is None
        or project.GetUniqueId() != saved["resolveProjectId"]
        or project.GetName() != saved["projectName"]
        or not project.GetName().startswith(PREFIX)
    ):
        raise SystemExit("STOP: the open project is not this check's throwaway")
    return project, timeline_by_uid(project, saved["timelineId"])


def hand_work(project: Any, timeline: Any, folder: Path, row: str) -> dict[str, Any]:
    """Finish one later row by script: colour, zoom, grade, level, a hand trim,
    and a marker of the editor's own on the ruler above it."""
    if not project.SetCurrentTimeline(timeline):
        raise SystemExit("STOP: could not select the throwaway timeline")
    saved = read(folder / "row-timeline-map.json")
    ids = [
        item["resolveItemId"]
        for saved_row in saved["rows"]
        if saved_row["rowId"] == row
        for item in saved_row["items"]
        if item["trackKind"] == "video"
    ]
    picture = live_items(timeline)[ids[0]][2]
    voice = next(
        live_items(timeline)[item["resolveItemId"]][2]
        for saved_row in saved["rows"]
        if saved_row["rowId"] == row
        for item in saved_row["items"]
        if item["trackKind"] == "audio"
    )
    done = {
        "colour": picture.SetClipColor("Orange"),
        "zoom": picture.SetProperty("ZoomX", 1.3),
        "grade": picture.SetCDL(
            {
                "NodeIndex": "1",
                "Slope": "1 1 1",
                "Offset": "0 0 0",
                "Power": "1 1 1",
                "Saturation": "0",
            }
        ),
        "level": voice.SetProperty("AudioVolume", -6.0),
        "marker": timeline.AddMarker(
            picture.GetStart(False) + NOTE_OFFSET, "Red", NOTE, NOTE, 1, ""
        ),
        "trim": picture.SetRightOffset(picture.GetRightOffset() + 12),
    }
    print("hand work set by script:", done)
    if not all(done.values()) or not project.GetName().startswith(PREFIX):
        raise SystemExit("STOP: the hand work was not accepted")
    return {
        "id": ids[0],
        "voice": voice.GetUniqueId(),
        "length": picture.GetDuration(False),
    }


def expected(view: Mapping[str, Any]) -> list[tuple[Any, ...]]:
    slots = {track["id"]: (track["kind"], track["index"]) for track in view["tracks"]}
    return sorted(
        (
            *slots[event["trackId"]],
            event["recordRange"]["startFrame"],
            event["recordRange"]["durationFrames"],
        )
        for event in view["events"]
    )


def problems(
    timeline: Any,
    view: Mapping[str, Any],
    hand: Mapping[str, Any],
    before: Mapping[str, Any],
    archive: Any,
    archived: Mapping[str, Any],
) -> list[str]:
    """What the reopened timeline and archive got wrong. Empty means a pass."""
    found: list[str] = []
    held = []
    for uid, (kind, index, item) in live_items(timeline).items():
        if kind == "video" and item.GetType() == "transition":
            continue
        length = item.GetDuration(False)
        if uid == hand["id"]:
            if length != hand["length"]:
                found.append("the hand trim was not kept")
            length += 12  # Compare it at the length VERA gave it.
        held.append((kind, index, item.GetStart(False), length))
    if sorted(held) != expected(view):
        found.append(f"clips are at {sorted(held)}, expected {expected(view)}")
    old = {row["id"]: row for row in before["items"]}
    new = {row["id"]: row for row in snapshot(timeline)["items"]}
    if hand["id"] not in new:
        found.append("the finished clip was recreated")
    else:
        kept = ("clipColor", "properties", "colorNodes", "sourceStart", "mediaId")
        found += [
            f"the finished clip's {key} changed"
            for key in kept
            if old[hand["id"]][key] != new[hand["id"]][key]
        ]
        # His own marker stays on his row; each heading stays on its own.
        markers = {int(f): m["note"] for f, m in timeline.GetMarkers().items()}
        wanted = {marker["frame"]: marker["note"] for marker in view["markers"]}
        wanted[new[hand["id"]]["start"] + NOTE_OFFSET] = NOTE
        if markers != wanted:
            found.append(f"markers are at {markers}, expected {wanted}")
    if hand["voice"] not in new:
        found.append("the finished narration was recreated")
    elif old[hand["voice"]]["properties"] != new[hand["voice"]]["properties"]:
        found.append("the finished narration's level changed")
    found += [
        f"archive: {problem}"
        for problem in unexpected_changes(archived, snapshot(archive), {})
    ]
    return found


def authored_markers(manifest: Mapping[str, Any], finished_row: str) -> dict[int, str]:
    """The independently compiled section frames and the marker on row D."""
    markers = {
        event["recordRange"]["startFrame"]: event["marker"]["text"]
        for event in manifest["events"]
        if event["kind"] == "script_marker"
    }
    picture = next(
        event
        for event in manifest["events"]
        if event["kind"] == "primary_visual"
        and event["provenance"]["blockId"] == finished_row
    )
    markers[picture["recordRange"]["startFrame"] + NOTE_OFFSET] = NOTE
    return markers


def by_name(project: Any, name: str) -> Any:
    timelines = [
        project.GetTimelineByIndex(index)
        for index in range(1, project.GetTimelineCount() + 1)
    ]
    return next(timeline for timeline in timelines if timeline.GetName() == name)


def main(argv: Sequence[str] | None = None) -> int:
    command = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    command.add_argument("root", type=Path)
    command.add_argument("case", choices=CASES)
    args = command.parse_args(argv)
    app = Path(os.environ["RESOLVE_APP"])
    root = args.root.resolve()
    build, update = root / f"build-{args.case}", root / f"update-{args.case}"
    original, changed = root / "original", root / args.case

    def command_line(folder: Path, output: Path) -> list[str]:
        return [
            "--script",
            str(folder / "script-document.json"),
            "--inputs",
            str(folder),
            "--output",
            str(output),
            "--resolve-app",
            str(app),
        ]

    run("build_timeline_cli", *command_line(original, build))
    blocks = read(original / "script-document.json")["activeDraft"]["blocks"]
    rows = [block["id"] for block in blocks if block["type"] == "narration"]
    with exclusive_resolve_build():
        project, timeline = throwaway(_external_resolve(app), build)
        print("throwaway project:", project.GetName())
        hand = hand_work(project, timeline, build, rows[3])  # Row D.
        before = snapshot(timeline)
        if not _external_resolve(app).GetProjectManager().SaveProject():
            raise SystemExit("STOP: the throwaway project did not save")
    # Row D is trimmed by hand in every case. "mixed" moves D itself,
    # so VERA should refuse that one change and carry out the others.
    run(
        "update_timeline_cli",
        "--baseline-output",
        str(build),
        *command_line(changed, update),
        "--all-safe-rows",
    )
    report = read(update / "update-report.json")
    print(json.dumps(report, indent=2))
    if args.case == "mixed":
        reasons = [row["reason"] for row in report["rowsRefused"]]
        ok = len(reasons) == 1 and "Review Resolve changes first" in reasons[0]
        if not ok:
            print(f"FAIL: {reasons}")
            return 1
    with exclusive_resolve_build():
        project, timeline = throwaway(_external_resolve(app), update)
        from vera_timeline_agent.timeline_baseline import load_baseline

        archive = by_name(project, report["archiveTimeline"])
        archived = {**before, "items": _renumbered(before, snapshot(archive))}
        wrong = problems(
            timeline, load_baseline(update).view, hand, before, archive, archived
        )
        if args.case == "moved":
            for label, actual, authored in (
                ("updated", timeline, changed),
                ("archive", archive, original),
            ):
                wanted = authored_markers(
                    read(authored / "expected-manifest.json"), rows[3]
                )
                seen = {int(f): m["note"] for f, m in actual.GetMarkers().items()}
                print(f"{label} markers: {seen}; independently expected {wanted}")
                if seen != wanted:
                    wrong.append(f"{label} markers differ from the authored script")
    if not report["baselineComplete"] and args.case != "mixed":
        wrong.append("the update says some rows are still out of sync")
    print("PASS" if not wrong else "FAIL:\n  " + "\n  ".join(wrong))
    return 1 if wrong else 0


def _renumbered(
    before: Mapping[str, Any], archive: Mapping[str, Any]
) -> list[dict[str, Any]]:
    """The timeline before the update, under the archive copy's own clip IDs."""
    if len(before["items"]) != len(archive["items"]):
        return list(before["items"])
    return [
        {**row, "id": twin["id"]}
        for row, twin in zip(before["items"], archive["items"], strict=True)
    ]


if __name__ == "__main__":
    raise SystemExit(main())
