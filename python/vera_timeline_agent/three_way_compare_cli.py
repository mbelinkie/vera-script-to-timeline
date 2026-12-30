"""Compare a verified saved build, offline #101 observation and freshly compiled script.

This command never opens Resolve or creates, modifies or delivers a timeline.
Its output is review evidence, NOT permission to apply changes.
"""

from __future__ import annotations

import argparse
import hashlib
import subprocess
import sys
import tempfile
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any, Literal, cast

from .build_compiler_bridge import BridgeOutput, invoke_bridge
from .build_jobs import BuildJobError, NeedsAction
from .build_stage_receipt import canonical_json
from .inbound_write import reconcile_script
from .music_input import match_row_audio_treatment
from .readback_timeline_cli import _load_readback_package, _read_saved_row_map
from .review_corrections import corrected_rows, current_corrections
from .review_memory import last_review, memory_path, remember_review
from .review_narration import older_read
from .review_recheck import CHANGED_AGAIN, NOT_CHECKED, changed_again
from .review_target_rules import (
    inbound_review,
    outbound_refused_rows,
    outbound_resolve_rows,
)
from .row_timeline_map import SCHEMA_VERSION_V2, validate_saved_row_map
from .three_way_compare import compare_three_way_rows
from .timeline_baseline import (
    Baseline,
    finished_row_audio_treatment,
    load_baseline,
    read_record,
    word_timing,
)
from .v2_package import _compiler_hash
from .workflow_v2 import _read_regular, _regular_absolute, _strict_object

_MAX_JSON = 16 * 1024 * 1024
_EXAMPLE = (
    Path(__file__).resolve().parents[2] / "tests/data/three_way_compare/example.json"
)
Bridge = Callable[[Literal["compile"], Path, Path], BridgeOutput]


def _json_file(path: Path, label: str) -> dict[str, Any]:
    return _strict_object(_read_regular(path, label, max_bytes=_MAX_JSON), label)


def _assert_current_compiler(
    document: Mapping[str, Any],
    dependencies: Mapping[str, Any],
    manifest: Mapping[str, Any],
    report: Mapping[str, Any],
) -> None:
    """Pin the new manifest to the exact document and prepared dependencies."""
    if document.get("schemaVersion") != "script-document/v2":
        raise ValueError("current script must be a v2 document")
    if dependencies.get("schemaVersion") != "compiler-dependencies/v2":
        raise ValueError("current dependencies must be prepared v2 inputs")
    if manifest.get("schemaVersion") != "timeline-manifest/v2":
        raise ValueError("compiler did not return a v2 manifest")
    if (
        report.get("schemaVersion") != "build-report/v2"
        or report.get("status") != "ready"
    ):
        raise ValueError("compiler report is not ready")
    binding = dependencies.get("document")
    m_binding = manifest.get("document")
    r_binding = report.get("document")
    if (
        not isinstance(binding, Mapping)
        or not isinstance(m_binding, Mapping)
        or not isinstance(r_binding, Mapping)
    ):
        raise ValueError("compiler document identity is missing")
    document_hash = document.get("liveContentHash")
    if document_hash != _compiler_hash(
        {k: v for k, v in document.items() if k != "liveContentHash"}
    ):
        raise ValueError("current script content hash is stale")
    identity = (
        document.get("id"),
        document.get("projectId"),
        document_hash,
        document.get("liveHeadSequence"),
    )
    for source in (binding, m_binding, r_binding):
        if (
            source.get("documentId"),
            source.get("projectId"),
            source.get("contentHash"),
            source.get("liveHeadSequence"),
        ) != identity:
            raise ValueError("compiler document identity differs from current script")
        if (
            source.get("revision"),
            source.get("textHash"),
            source.get("settingsHash"),
        ) != (
            binding.get("revision"),
            binding.get("textHash"),
            binding.get("settingsHash"),
        ):
            raise ValueError(
                "compiler revision or source hashes differ from dependencies"
            )
    build = dependencies.get("build")
    if not isinstance(build, Mapping) or (
        manifest.get("buildId") != build.get("buildId")
        or manifest.get("id") != build.get("manifestId")
        or report.get("buildId") != build.get("buildId")
        or report.get("id") != build.get("reportId")
        or not isinstance(report.get("manifest"), Mapping)
        or report["manifest"].get("id") != manifest.get("id")
        or report["manifest"].get("contentHash") != _compiler_hash(manifest)
    ):
        raise ValueError(
            "compiled build/manifest/report identity differs from prepared inputs"
        )
    if report.get("dependenciesHash") != _compiler_hash(dependencies):
        raise ValueError(
            "compiled report dependencies hash differs from prepared inputs"
        )


def _validate_reconciled_script(replacement: bytes) -> None:
    """Validate the exact new bytes before either persistent write.

    Row/token ownership is checked by the writer, but restoring a deleted row
    can also reclaim a visual sequence now owned by another row. Use the
    canonical authoring validator, which knows the allowed identity sharing.
    """
    validator = (
        Path(__file__).resolve().parents[2]
        / "packages/contracts/src/script-validator-cli.ts"
    )
    with tempfile.TemporaryDirectory(prefix="vera-reconcile-") as scratch:
        candidate = Path(scratch) / "script-document.json"
        candidate.write_bytes(replacement)
        try:
            result = subprocess.run(
                ["node", str(validator), str(candidate)],
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            raise ValueError("Cannot validate the reconciled script") from error
        if result.returncode != 0:
            raise ValueError(
                "Cannot save the reconciled script: "
                + (result.stdout + result.stderr).strip()
            )


def compare_offline(
    baseline_output: Path,
    observation: Path,
    script: Path,
    dependencies: Path,
    *,
    bridge: Bridge = invoke_bridge,
    inbound: bool = False,
    answers: Mapping[str, str] | None = None,
    reconciled_script: Path | None = None,
    outbound: bool = False,
    offline_sources: Sequence[str] = (),
    latest_observation: Path | None = None,
    presenter: Mapping[str, bool] | None = None,
) -> dict[str, Any]:
    """Classify without acquiring any native lock or contacting Resolve."""
    root = _regular_absolute(baseline_output, "verified build output", directory=True)
    if read_record(root) is not None:
        # An in-place update folder (#104) composes its baseline.
        baseline = load_baseline(root, allow_missing_media=True)
        saved = baseline.saved
        baseline_manifest: dict[str, Any] = baseline.manifest
        baseline_document = baseline.document
    else:
        loaded = _read_saved_row_map(root)
        if (
            loaded is None
            or loaded.get("schemaVersion") != SCHEMA_VERSION_V2
            or loaded.get("version") != 2
        ):
            raise ValueError("a verified v2 row-timeline-map.json baseline is required")
        saved = loaded
        package = _load_readback_package(root, allow_missing_media=True)
        validate_saved_row_map(package.manifest, package.view, saved)
        # --existing-project saves the user's project name, not the attested one.
        if saved.get("timelineName") != package.attestation.get("timelineName"):
            raise ValueError("baseline target differs from attested delivery")
        baseline_manifest = package.manifest
        baseline_document = _json_file(
            package.root
            / "Builds"
            / package.manifest["buildId"]
            / "script-document.json",
            "attested original script",
        )
        baseline = Baseline(
            root,
            baseline_manifest,
            package.view,
            saved,
            baseline_document,
            False,
            package,
        )
    observed = _json_file(observation, "saved #101 observation")
    if "status" in observed or observed.get("rows") is None:
        raise ValueError(
            "expected a complete #101 observation, not a build/readback status"
        )
    current_path = _regular_absolute(script, "current script", directory=False)
    dependencies_path = _regular_absolute(
        dependencies, "current compiler dependencies", directory=False
    )
    current_bytes = _read_regular(current_path, "current script", max_bytes=_MAX_JSON)
    dep_bytes = _read_regular(
        dependencies_path, "current compiler dependencies", max_bytes=_MAX_JSON
    )
    current = _strict_object(current_bytes, "current script")
    prepared = _strict_object(dep_bytes, "current compiler dependencies")
    if current.get("id") != baseline_document.get("id") or current.get(
        "projectId"
    ) != baseline_document.get("projectId"):
        raise ValueError(
            "current script belongs to a different baseline document/project"
        )
    if observed.get("buildId") != saved.get("buildId") or observed.get(
        "timelineId"
    ) != saved.get("timelineId"):
        raise ValueError("observation is for a different build or original timeline")
    compiled_bytes = dep_bytes
    if current.get("rowAudioSpans"):
        frozen = finished_row_audio_treatment(root)
        if prepared.get("rowAudioTreatment") != frozen:
            match_row_audio_treatment(prepared, frozen)
            compiled_bytes = canonical_json(prepared)
    with tempfile.TemporaryDirectory(prefix="vera-compare-") as scratch:
        compiled_path = dependencies_path
        if compiled_bytes is not dep_bytes:
            compiled_path = Path(scratch).resolve() / "compiler-dependencies.json"
            compiled_path.write_bytes(compiled_bytes)
        result = bridge("compile", current_path, compiled_path)
    if (
        result.document_sha256 != hashlib.sha256(current_bytes).hexdigest()
        or result.dependencies_sha256 != hashlib.sha256(compiled_bytes).hexdigest()
    ):
        raise ValueError("compiler did not pin the supplied current inputs")
    if (
        _read_regular(current_path, "current script", max_bytes=_MAX_JSON)
        != current_bytes
        or _read_regular(
            dependencies_path, "current compiler dependencies", max_bytes=_MAX_JSON
        )
        != dep_bytes
    ):
        raise ValueError("current compiler inputs changed while being compiled")
    compiled = result.result
    manifest = compiled.get("manifest")
    report = compiled.get("report")
    if not isinstance(manifest, dict) or not isinstance(report, dict):
        raise ValueError("compiler did not return manifest and report objects")
    if (
        _strict_object(compiled["manifestJson"].encode("utf-8"), "compiler manifest")
        != manifest
        or _strict_object(compiled["reportJson"].encode("utf-8"), "compiler report")
        != report
    ):
        raise ValueError("compiler JSON bytes differ from the returned objects")
    _assert_current_compiler(current, prepared, manifest, report)
    comparison = compare_three_way_rows(
        baseline_manifest, saved, baseline_document, manifest, current, observed
    )
    snapshots = {
        "baselineManifest": baseline_manifest,
        "baselineDocument": baseline_document,
        "currentManifest": manifest,
        "currentDocument": current,
    }
    review = {
        **snapshots,
        "baselineMap": saved,
        "observation": older_read(observed),
        "baselineWordTiming": word_timing(baseline),
    }
    memory = memory_path(current, saved)
    history = last_review(memory)
    history["presenter"] = {**history["presenter"], **(presenter or {})}
    if inbound:
        inbound_result = inbound_review(review, history, answers)
        recheck = NOT_CHECKED
        if latest_observation and not latest_observation.samefile(observation):
            recheck = changed_again(
                observed, _json_file(latest_observation, "later #101 observation")
            )
        comparison["resolveRecheck"] = recheck
        if recheck["status"] == "changed":
            inbound_result["canReconcile"] = False
            if reconciled_script is not None:
                raise ValueError(CHANGED_AGAIN)
        comparison["inboundReview"] = inbound_result
        if reconciled_script is not None:
            replacement = reconcile_script(
                current_bytes, review, answers or {}, history
            )
            if replacement != current_bytes:
                _validate_reconciled_script(replacement)
            with reconciled_script.open("xb") as target:
                target.write(replacement)
            remember_review(memory, inbound_result, review, history)
    if inbound and outbound and comparison["inboundReview"]["cannotTell"]:
        # Keep the inbound cards, but never offer an update over an unplaced clip.
        comparison["outboundReviewBlocked"] = (
            "VERA can't bound the conflict. Reconcile Resolve changes before "
            "updating the timeline. Resolve could not read the timing of a clip."
        )
    elif outbound:
        comparison["outboundReviewInput"] = outbound_review_input(
            review,
            offline_sources,
            {**last_review(memory), "presenter": history["presenter"]},
        )
    return comparison


def outbound_review_input(
    review: dict[str, Any],
    offline_sources: Sequence[str] = (),
    history: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Supply S05 with editorial conflicts and missing media by source identity.

    A row answered Keep current script is no longer a conflict: it goes back to
    the script. If Resolve changed it again since, it is a conflict once more.
    """
    corrections, stale = current_corrections(review, history or {})
    missing = {
        item["resolveItemId"]
        for row in review["observation"]["rows"]
        for item in row["items"]
        if item.get("offline")
    }
    events = {
        item["eventId"]
        for row in review["baselineMap"]["rows"]
        for item in row["items"]
        if item["resolveItemId"] in missing
    }
    sources = set(offline_sources)
    for event in review["baselineManifest"]["events"]:
        if event["eventId"] in events and (
            source := event["provenance"].get("sourceId")
        ):
            sources.add(source)
    return {
        "baselineDocument": review["baselineDocument"],
        "baselineManifest": review["baselineManifest"],
        "currentDocument": review["currentDocument"],
        "currentManifest": review["currentManifest"],
        "resolveChangedRows": sorted(
            outbound_resolve_rows(review) - corrected_rows(corrections)
        ),
        "cannotUpdateRows": outbound_refused_rows(review),
        "resolveCorrections": corrections,
        "staleCorrections": sorted(corrected_rows(stale)),
        "offlineSourceIds": sorted(sources),
    }


def example_comparison() -> dict[str, Any]:
    """Fabricated fixture only: not an attested build or live observation."""
    case = _json_file(_EXAMPLE, "synthetic example fixture")
    result = compare_three_way_rows(
        case["baselineManifest"],
        case["baselineMap"],
        case["baselineDocument"],
        case["currentManifest"],
        case["currentDocument"],
        case["observation"],
    )
    result["exampleOnly"] = (
        "Fabricated offline demonstration, NOT a verified build. "
        "both_compatible is testable only by synthetic injection; "
        "the production #327 preservation allow-list is empty."
    )
    return result


def parser() -> argparse.ArgumentParser:
    command = argparse.ArgumentParser(description=__doc__)
    command.add_argument(
        "--baseline-output", type=Path, help="checked previous build result directory"
    )
    command.add_argument("--observation", type=Path, help="saved #101 observation JSON")
    command.add_argument("--script", type=Path, help="current script-document-v2 JSON")
    command.add_argument(
        "--dependencies",
        type=Path,
        help="current prepared compiler-dependencies-v2 JSON",
    )
    command.add_argument(
        "--example",
        action="store_true",
        help="show fabricated SDK-free sample (no verified package)",
    )
    command.add_argument(
        "--inbound",
        action="store_true",
        help="include inbound review cards and offline clip IDs",
    )
    command.add_argument(
        "--answers",
        type=Path,
        help="JSON object keyed by first row of each inbound card",
    )
    command.add_argument(
        "--reconciled-script",
        type=Path,
        help="write a new script after all decidable cards are answered",
    )
    command.add_argument(
        "--outbound", action="store_true", help="include S05 review input"
    )
    command.add_argument(
        "--latest-observation",
        type=Path,
        help="a read-back made just before reconciling, to notice later edits",
    )
    command.add_argument(
        "--presenter-visible",
        action="append",
        default=[],
        metavar="MEDIA_ID",
        help="Resolve media somebody checked and saw the presenter in, repeatable",
    )
    command.add_argument(
        "--presenter-not-visible",
        action="append",
        default=[],
        metavar="MEDIA_ID",
        help="Resolve media somebody checked without the presenter, repeatable",
    )
    command.add_argument(
        "--offline-source",
        action="append",
        default=[],
        help="missing source ID, repeatable with --outbound",
    )
    return command


def main(argv: Sequence[str] | None = None) -> int:
    command = parser()
    args = command.parse_args(argv)
    if (args.answers and not args.inbound) or (
        args.reconciled_script and not args.answers
    ):
        command.error(
            "--answers requires --inbound and --reconciled-script requires --answers"
        )
    if (
        args.latest_observation or args.presenter_visible or args.presenter_not_visible
    ) and not args.inbound:
        command.error("--latest-observation and --presenter-* require --inbound")
    if set(args.presenter_visible) & set(args.presenter_not_visible):
        command.error("the same media can't both show and not show the presenter")
    if args.offline_source and not args.outbound:
        command.error("--offline-source requires --outbound")
    inputs = (args.baseline_output, args.observation, args.script, args.dependencies)
    if (
        args.example
        and (
            args.inbound or args.outbound or any(value is not None for value in inputs)
        )
    ) or (not args.example and any(value is None for value in inputs)):
        command.error("use --example alone or supply all four offline file options")
    try:
        output = (
            example_comparison()
            if args.example
            else compare_offline(
                *(cast(Path, path) for path in inputs),
                inbound=args.inbound,
                answers=_json_file(args.answers, "answers") if args.answers else None,
                reconciled_script=args.reconciled_script,
                outbound=args.outbound,
                offline_sources=args.offline_source,
                latest_observation=args.latest_observation,
                presenter={
                    **dict.fromkeys(args.presenter_visible, True),
                    **dict.fromkeys(args.presenter_not_visible, False),
                },
            )
        )
        sys.stdout.buffer.write(canonical_json(output))
    except (
        ValueError,
        OSError,
        BuildJobError,
        NeedsAction,
        KeyError,
        TypeError,
        UnicodeError,
    ) as error:
        print(f"Cannot compare: {error}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
