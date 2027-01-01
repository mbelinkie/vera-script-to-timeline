"""Build one VERA v2 script in Resolve Studio (foreground command)."""

from __future__ import annotations

import argparse
import os
import shlex
import sys
from collections.abc import Sequence
from pathlib import Path

from .build_jobs import BuildJobError, NeedsAction, UncertainResult
from .build_music_warnings import publish_latest_music_warnings
from .build_timeline_once import BuildOptions, StageTimings, build_once
from .update_plan_job import remember_update_baseline


def parser() -> argparse.ArgumentParser:
    command = argparse.ArgumentParser(description=__doc__)
    command.add_argument("--script", type=Path, help="v2 script JSON")
    command.add_argument(
        "--inputs", type=Path, help="directory of previously prepared v2 inputs"
    )
    command.add_argument(
        "--output", type=Path, help="new, unused local output directory"
    )
    command.add_argument(
        "--publish-report",
        type=Path,
        help="publish a successful build report without rebuilding the timeline",
    )
    command.add_argument(
        "--existing-project", help="add a new timeline to this named project"
    )
    command.add_argument(
        "--allow-unverified-2997",
        action="store_true",
        help="allow a native 29.97 fps check in the named existing 29.97 project",
    )
    command.add_argument(
        "--recover-assembly",
        type=Path,
        help="explicitly recover a failed existing-project build using its receipt",
    )
    command.add_argument(
        "--resolve-app",
        type=Path,
        metavar="BUNDLE.app",
        help="select a Resolve Studio app bundle (default: standard installation)",
    )
    command.add_argument(
        "--package-timings",
        action="store_true",
        help="print optional package hash/copy/slate/audio/verification sub-timings",
    )
    command.add_argument(
        "--package-cache",
        type=Path,
        metavar="FOLDER",
        help="override the disposable per-user source media package cache",
    )
    return command


def main(argv: Sequence[str] | None = None) -> int:
    command = parser()
    args = command.parse_args(argv)
    if args.allow_unverified_2997 and args.existing_project is None:
        command.error("--allow-unverified-2997 requires --existing-project")
    if args.publish_report is not None:
        if (
            args.script is not None
            or args.output is not None
            or args.recover_assembly is not None
        ):
            command.error(
                "--publish-report cannot be combined with --script or --output"
            )
        published, reason = publish_latest_music_warnings(args.publish_report)
        if published:
            print("Latest build warnings published in VERA.")
            return 0
        print(f"Build report was not published to VERA: {reason}", file=sys.stderr)
        return 2
    if args.script is None or args.output is None:
        command.error("--script and --output are required for a Resolve build")
    if args.existing_project is not None and (
        not args.existing_project.strip()
        or args.existing_project != args.existing_project.strip()
        or len(args.existing_project) > 128
        or any(ord(char) < 32 for char in args.existing_project)
    ):
        print("Build refused: invalid existing project name", file=sys.stderr)
        return 2
    if args.recover_assembly is not None and args.existing_project is None:
        command.error("--recover-assembly requires --existing-project")
    options = BuildOptions(
        script=args.script,
        inputs=args.inputs,
        output=args.output,
        existing_project=args.existing_project,
        package_cache=args.package_cache,
        resolve_app=args.resolve_app,
        recover_assembly=args.recover_assembly,
        allow_unverified_2997=args.allow_unverified_2997,
    )
    timings = StageTimings(package_detail=args.package_timings)
    try:
        completed = build_once(options, timings=timings)
        remember_update_baseline(options.output)
        for warning in completed.named_transition_cuts:
            print(f"Named transition built as cut_insufficient_handles: {warning}")
        for warning in completed.music_warnings:
            print(f"Music warning: {warning}")
        if completed.graphic_background_warning:
            print(completed.graphic_background_warning)
        for warning in completed.narration_trim_warnings:
            print(f"Narration trim not used: {warning}")
        for warning in completed.omitted_notes:
            print(warning)
        for warning in completed.table_highlight_warnings:
            print(warning)
        for event_id, outcome in completed.bar_removal_outcomes:
            print(f"Black bar removal for {event_id}: {outcome}")
        token_configured = bool(os.environ.get("VERA_STT_QA_AUTHORING_TOKEN"))
        if token_configured:
            published, publish_reason = publish_latest_music_warnings(
                options.output / "build-report.json"
            )
        else:
            published, publish_reason = True, ""
        timings.finish(
            frames=completed.frames,
            numerator=completed.numerator,
            denominator=completed.denominator,
            passed=True,
        )
        if not published:
            report_arg = shlex.quote(str(options.output / "build-report.json"))
            print(
                "The timeline was verified. Latest build warnings were not published "
                f"to VERA: {publish_reason}. Retry publishing with "
                f"--publish-report {report_arg}",
                file=sys.stderr,
            )
        elif token_configured:
            print("Latest build warnings published in VERA.")
        print(
            "New timeline in named Studio project saved and independently verified."
            if options.existing_project is not None
            else "New Studio project saved and independently verified."
        )
        return 0
    except (BuildJobError, NeedsAction, UncertainResult) as error:
        timings.fail()
        print(f"Build refused: {error}", file=sys.stderr)
        return 2
    except (OSError, ValueError) as error:
        timings.fail()
        print(f"Build refused: {type(error).__name__} in local inputs", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
