"""Apply exactly one reviewed plan through the existing timeline updater."""

from __future__ import annotations

import json
import tempfile
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from pathlib import Path
from typing import Any

from . import update_timeline_cli as cli
from .build_jobs import NeedsAction
from .build_stage_receipt import hash_file
from .build_timeline_once import _read_json
from .timeline_baseline import Baseline, baseline_evidence, load_baseline, read_record
from .timeline_update import LENGTH_CHANGE
from .timeline_update_baseline import publish
from .update_plan_job import (
    _PLAN_ERRORS,
    UpdatePlanJob,
    digest,
    plan_rows,
    public_reason,
)


class UpdateRefusal(NeedsAction):
    """Bounded reason safe to return to the app."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def report(status: str, reason: str | None = None) -> dict[str, Any]:
    return {
        "status": status,
        "reason": reason,
        "backupTimeline": None,
        "backupAvailable": False,
        "updated": [],
        "kept": [],
        "moved": [],
        "outOfSync": [],
        "refused": [],
        "uncertain": [],
    }


def apply_reviewed_update(
    planner: UpdatePlanJob,
    manifest: Mapping[str, Any],
    plan_root: Path,
    root: Path,
    authorize: Callable[[], None],
) -> dict[str, Any]:
    resolve_factory = planner.apply_resolve_factory
    if resolve_factory is None:
        raise NeedsAction("an injected Resolve driver is required for app Update")
    update = manifest["update"]
    project_id = manifest["projectId"]
    document_id = json.loads(manifest["documentJson"])["id"]
    try:
        saved = _read_json(plan_root / "plan.json")
        frozen_script = plan_root / "document.json"
        script = frozen_script
        evidence = saved["evidence"]
        plan = saved["result"]
        script_digest = "sha256:" + hash_file(frozen_script)
        if script_digest != manifest["documentDigest"]:
            return report("refused", "script_changed")
        if (
            plan["refusal"] is not None
            or digest(evidence) != plan["inputDigest"]
            or digest(
                {
                    **plan,
                    "scriptDigest": script_digest,
                    "snapshotDigest": saved["snapshotDigest"],
                }
            )
            != update["planDigest"]
        ):
            return report("refused", "plan_changed")
        build_document_digest = evidence.get("buildDocumentDigest")
        if build_document_digest is not None:
            script = plan_root / "build-document.json"
            if hash_file(script) != build_document_digest:
                return report("refused", "plan_changed")
    except (*_PLAN_ERRORS, KeyError, TypeError):
        return report("refused", "plan_changed")
    try:
        remembered = planner.baselines.get(project_id, document_id)
        if (
            remembered is None
            or remembered.public() != plan["baseline"]
            or any(
                hash_file(Path(path)) != expected
                for path, expected in evidence["baselineFiles"].items()
            )
        ):
            return report("refused", "baseline_changed")
    except (*_PLAN_ERRORS, KeyError, TypeError):
        return report("refused", "baseline_changed")

    target, refusal = planner._observe(project_id, document_id)
    if refusal == "resolve_closed":
        return report("refused", refusal)
    if target["baseline"] != plan["baseline"] or refusal == "baseline_unavailable":
        return report("refused", "baseline_changed")
    if target["timelineDigest"] != plan["timelineDigest"]:
        return report("refused", "timeline_changed")

    rows = {row["rowId"]: row for row in plan["rows"]}
    requested = update["rows"]
    rejected = [
        {"rowId": row["rowId"], "reason": row["reason"]}
        for row in plan["rows"]
        if row["disposition"] == "refused"
    ]
    if requested != "all_safe":
        for row_id in requested:
            row = rows.get(row_id)
            if row is None or row["disposition"] == "also_moves":
                rejected.append(
                    {
                        "rowId": row_id,
                        "reason": (row and row["reason"])
                        or "This row has no safe update in the reviewed plan.",
                    }
                )

    def choose(preview: cli.UpdatePreview) -> cli.Choice:
        if preview.timeline_digest != plan["timelineDigest"]:
            raise UpdateRefusal("timeline_changed")
        if preview.baseline_files != evidence["baselineFiles"]:
            raise UpdateRefusal("baseline_changed")
        if (
            preview.package_digest != evidence["packageDigest"]
            or plan_rows(preview) != plan["rows"]
        ):
            raise UpdateRefusal("plan_changed")
        if requested == "all_safe":
            return "safe"
        allowed = set(preview.selected)
        return [row_id for row_id in requested if row_id in allowed]

    # Interrupted preflight can leave an unused compiler folder. Each run has
    # its own output, while the first possible native effect gets one marker.
    output = Path(tempfile.mkdtemp(dir=root, prefix="attempt-")) / "output"
    backup = root / "backup"
    started = root / "started.json"

    def before_write(
        name: str,
        selected: Sequence[str],
        moved: Sequence[Mapping[str, str]],
        baseline: Baseline,
    ) -> None:
        shown_moves = {
            affected for row_id in selected for affected in rows[row_id]["moves"]
        }
        if requested == "all_safe":
            shown_moves.update(
                row["rowId"]
                for row in plan["rows"]
                if row["disposition"] == "also_moves"
            )
        if any(row["rowId"] not in shown_moves for row in moved):
            raise UpdateRefusal("selection_unavailable")
        authorize()
        if "sha256:" + hash_file(frozen_script) != script_digest:
            raise UpdateRefusal("script_changed")
        if (
            build_document_digest is not None
            and hash_file(script) != build_document_digest
        ):
            raise UpdateRefusal("plan_changed")
        latest = planner.baselines.get(project_id, document_id)
        if latest is None or latest.id != remembered.id:
            raise UpdateRefusal("baseline_changed")
        timeline_digest, refusal = planner._target(latest)
        if refusal == "resolve_closed":
            raise UpdateRefusal(refusal)
        if timeline_digest != plan["timelineDigest"]:
            raise UpdateRefusal("timeline_changed")
        try:
            files = baseline_evidence(baseline)
        except OSError as error:
            raise UpdateRefusal("baseline_changed") from error
        if files != evidence["baselineFiles"]:
            raise UpdateRefusal("baseline_changed")
        publish(
            started,
            {
                "snapshotDigest": manifest["snapshotDigest"],
                "baselineId": remembered.id,
                "baselineFolder": str(remembered.folder),
                "archive": name,
                "output": str(output),
                "selected": list(selected),
                "moved": [row["rowId"] for row in moved],
                "reviewRows": plan["rows"],
                "rejected": rejected,
            },
        )

    try:
        result = cli.update_once(
            cli.UpdateOptions(
                remembered.folder, script, output, inputs=Path(evidence["inputs"])
            ),
            lambda _: None,
            resolve_factory=resolve_factory,
            prepare=cli.prepare_current,
            emit=lambda _: None,
            review=cli.ReviewedUpdate(choose, before_write, backup, manifest["jobId"]),
        )
    except UpdateRefusal as error:
        return report("refused", error.reason)
    except cli.ResolveClosed:
        return report("refused", "resolve_closed")
    except Exception as error:
        if started.exists():
            return recover_update(planner, manifest, root)
        if not isinstance(error, _PLAN_ERRORS):
            raise
        # A late change can invalidate the target between observation and CLI
        # preflight. Diagnose it without another write or exposing local paths.
        latest_target, refusal = planner._observe(project_id, document_id)
        if refusal == "resolve_closed":
            return report("refused", refusal)
        if (
            latest_target["baseline"] != plan["baseline"]
            or refusal == "baseline_unavailable"
        ):
            return report("refused", "baseline_changed")
        if latest_target["timelineDigest"] != plan["timelineDigest"]:
            return report("refused", "timeline_changed")
        unavailable = report("refused", "selection_unavailable")
        unavailable["refused"] = rejected
        return unavailable

    if started.exists():
        return recover_update(planner, manifest, root)
    return _public_report(result, rejected)


def _verified_report(
    output: Path, started: Mapping[str, Any], attempt: Mapping[str, Any]
) -> dict[str, Any] | None:
    if attempt["completed"] is not True or "completedReport" not in attempt:
        return None
    record = read_record(output)
    if record is None or (
        record["previousBaseline"] != started["baselineFolder"]
        or record["timelineId"] != attempt["plan"]["target"]
        or record["archiveTimeline"] != started["archive"]
        or ("updatedRows" in record and record["updatedRows"] != started["selected"])
    ):
        return None
    baseline = load_baseline(output, allow_missing_media=True)
    if (
        baseline.package is None
        or baseline.package.manifest["document"]["contentHash"]
        != attempt["plan"]["source"]
    ):
        return None
    return _public_report(attempt["completedReport"], started["rejected"])


def recover_update(
    planner: UpdatePlanJob, manifest: Mapping[str, Any], root: Path
) -> dict[str, Any]:
    """Read the durable attempt after a restart. Never call the updater here."""
    started = _read_json(root / "started.json")
    if started["snapshotDigest"] != manifest["snapshotDigest"]:
        raise ValueError("the update attempt belongs to another job")
    output = Path(started["output"])
    saved_report = output / "update-report.json"
    if saved_report.is_file():
        local = _read_json(saved_report)
        result = _public_report(local, started["rejected"])
        if local["status"] == "updated":
            if local["baselineSaved"]:
                with suppress(*_PLAN_ERRORS, KeyError, TypeError):
                    planner.baselines.remember(output, replaces=started["baselineId"])
            return result
    else:
        result = report("stopped", "write_unconfirmed")
        affected = list(dict.fromkeys([*started["selected"], *started["moved"]]))
        outcomes = {}
        verified = None
        with suppress(*_PLAN_ERRORS, KeyError, TypeError):
            attempt = _read_json(output / "update-attempt.json")
            outcomes = {item["change"]: item["status"] for item in attempt["outcomes"]}
            verified = _verified_report(output, started, attempt)
        if verified is not None:
            with suppress(*_PLAN_ERRORS, KeyError, TypeError):
                planner.baselines.remember(output, replaces=started["baselineId"])
            return verified
        unattempted = {
            row_id
            for row_id in affected
            if outcomes.get(row_id, outcomes.get(LENGTH_CHANGE)) == "unattempted"
        }
        result["uncertain"] = [
            row_id for row_id in affected if row_id not in unattempted
        ]
        result["refused"] = started["rejected"]
        result["outOfSync"] = [
            {
                "rowId": row["rowId"],
                "reason": "This row was outside the interrupted update.",
            }
            for row in started["reviewRows"]
            if row["disposition"] == "will_update"
            and (row["rowId"] not in started["selected"] or row["rowId"] in unattempted)
        ]

    result["backupTimeline"] = started["archive"]
    backup = root / "backup"
    with suppress(*_PLAN_ERRORS, KeyError, TypeError):
        baseline = load_baseline(backup, allow_missing_media=True)
        if baseline.saved["timelineName"] == started["archive"]:
            planner.baselines.remember(backup, replaces=started["baselineId"])
            current = planner.baselines.get(
                baseline.document["projectId"], baseline.document["id"]
            )
            result["backupAvailable"] = current is not None and current.folder == backup
    return result


def _public_report(
    local: Mapping[str, Any], rejected: list[dict[str, str]]
) -> dict[str, Any]:
    stopped = local["status"] == "uncertain"
    result = (
        report("stopped", "write_unconfirmed") if stopped else report(local["status"])
    )
    result.update(
        backupTimeline=local["archiveTimeline"],
        updated=[row["rowId"] for row in local["rowsUpdated"]],
        kept=local["handWorkKept"],
        moved=[row["rowId"] for row in local["rowsMovedAlong"]],
        outOfSync=[
            {"rowId": row["rowId"], "reason": public_reason(row["reason"])}
            for row in local["rowsOutOfSync"]
        ],
        refused=list(
            {
                row["rowId"]: {
                    "rowId": row["rowId"],
                    "reason": public_reason(row["reason"]),
                }
                for row in [*local["rowsRefused"], *rejected]
            }.values()
        ),
        uncertain=[row["rowId"] for row in local["rowsUncertain"]],
        notChecked=[public_reason(fact) for fact in local["handWorkNotChecked"]],
    )
    refused = {row["rowId"] for row in result["refused"]}
    result["outOfSync"] = [
        row for row in result["outOfSync"] if row["rowId"] not in refused
    ]
    return result
