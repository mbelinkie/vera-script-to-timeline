"""Mac check: is closing without saving a way back after a stopped update? (#593)

NOT YET RUN on Resolve. ``stop`` builds a throwaway project, finishes row D by
script, saves, and runs a real update that is made to stop after every edit
and before VERA saves. A person then closes the project without saving and
opens it again, as the message says. ``rerun`` runs the same update again and
says which of two things happened:

- ``PASS: closing without saving brought the timeline back``, or
- ``REFUSED: Resolve had kept the partial edit``, with nothing changed again.

From the repository root, with Resolve Studio 21.2.0 build 6 open. NAME says
which way Live Save was set in Resolve's preferences, ``on`` or ``off``:

    uv run --frozen python $HERE/check_stopped_update.py /tmp/vera-593 stop NAME
    uv run --frozen python $HERE/check_stopped_update.py /tmp/vera-593 rerun NAME
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any
from unittest import mock

from check_rows_in_place import (
    _renumbered,
    by_name,
    hand_work,
    problems,
    read,
    run,
    throwaway,
)
from vera_timeline_agent.build_jobs import UncertainResult
from vera_timeline_agent.build_timeline_once import (
    _external_resolve,
    exclusive_resolve_build,
)
from vera_timeline_agent.timeline_baseline import load_baseline
from vera_timeline_agent.timeline_update_native import (
    NativeUpdateError,
    fingerprint,
    snapshot,
)
from vera_timeline_agent.update_timeline_cli import UpdateOptions, update_once

CASE = "added"


def stop_before_saving(options: UpdateOptions, **given: Any) -> str:
    """Make every edit of the update, then fail where VERA would save it."""

    def fail(*_: Any) -> Any:
        raise NativeUpdateError("stopped on purpose by this check")

    where = "vera_timeline_agent.timeline_update_native.save_close_reopen"
    with mock.patch(where, fail):
        try:
            update_once(options, lambda _: "safe", **given)
        except UncertainResult as error:
            return str(error)
    raise SystemExit("STOP: the update was not stopped")


def stop(root: Path, name: str, app: Path) -> int:
    original, changed = root / "original", root / CASE
    build = root / f"build-stopped-{name}"
    run(
        "build_timeline_cli",
        *("--script", str(original / "script-document.json")),
        *("--inputs", str(original), "--output", str(build)),
        *("--resolve-app", str(app)),
    )
    blocks = read(original / "script-document.json")["activeDraft"]["blocks"]
    rows = [block["id"] for block in blocks if block["type"] == "narration"]
    with exclusive_resolve_build():
        resolve = _external_resolve(app)
        project, timeline = throwaway(resolve, build)
        hand = hand_work(project, timeline, build, rows[3])  # Row D.
        if not resolve.GetProjectManager().SaveProject():
            raise SystemExit("STOP: the throwaway project did not save")
        before = snapshot(timeline)
    message = stop_before_saving(
        UpdateOptions(
            baseline_output=build,
            script=changed / "script-document.json",
            inputs=changed,
            output=root / f"update-stopped-{name}",
            resolve_app=app,
        )
    )
    with exclusive_resolve_build():
        _, timeline = throwaway(_external_resolve(app), build)
        if fingerprint(snapshot(timeline)) == fingerprint(before):
            raise SystemExit("STOP: nothing had been edited when it stopped")
    (root / f"stopped-{name}.json").write_text(
        json.dumps({"hand": hand, "before": before}, indent=2) + "\n"
    )
    print("VERA said:", message)
    print(
        f"\nNow, in Resolve, on {project.GetName()!r}: wait one minute, close the "
        "project and choose not to save, open it again, then run `rerun`. Note "
        "whether Resolve asked about saving at all."
    )
    return 0


def rerun(root: Path, name: str, app: Path) -> int:
    changed, build = root / CASE, root / f"build-stopped-{name}"
    update = root / f"update-rerun-{name}"
    stopped = read(root / f"stopped-{name}.json")
    with exclusive_resolve_build():
        _, timeline = throwaway(_external_resolve(app), build)
        opened = fingerprint(snapshot(timeline))
    done = subprocess.run(
        [
            *(sys.executable, "-m", "vera_timeline_agent.update_timeline_cli"),
            *("--baseline-output", str(build)),
            *("--script", str(changed / "script-document.json")),
            *("--inputs", str(changed), "--output", str(update)),
            *("--resolve-app", str(app), "--all-safe-rows"),
        ],
        capture_output=True,
        text=True,
        timeout=600,
    )
    print(done.stdout + done.stderr)
    with exclusive_resolve_build():
        project, timeline = throwaway(_external_resolve(app), build)
        if done.returncode == 2 and "stopped partway" in done.stderr:
            if fingerprint(snapshot(timeline)) != opened:
                print("FAIL: the refused rerun changed the timeline")
                return 1
            print("REFUSED: Resolve had kept the partial edit. Nothing changed again.")
            return 0
        if done.returncode != 0:
            print("FAIL: the rerun neither worked nor was refused for the stop")
            return 1
        report = read(update / "update-report.json")
        archive = by_name(project, report["archiveTimeline"])
        before = stopped["before"]
        archived = {**before, "items": _renumbered(before, snapshot(archive))}
        wrong = problems(
            timeline,
            load_baseline(update).view,
            stopped["hand"],
            before,
            archive,
            archived,
        )
    print(
        "FAIL:\n  " + "\n  ".join(wrong)
        if wrong
        else "PASS: closing without saving brought the timeline back"
    )
    return 1 if wrong else 0


def main(argv: Sequence[str] | None = None) -> int:
    command = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    command.add_argument("root", type=Path)
    command.add_argument("step", choices=("stop", "rerun"))
    command.add_argument("name", choices=("on", "off"), help="Live Save's setting")
    args = command.parse_args(argv)
    step = stop if args.step == "stop" else rerun
    return step(args.root.resolve(), args.name, Path(os.environ["RESOLVE_APP"]))


if __name__ == "__main__":
    raise SystemExit(main())
