"""Mac-only baseline memory and the read-only app Update job."""

from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
from collections.abc import Callable, Mapping
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

from . import timeline_update_native as native
from .build_jobs import BuildJobError, NeedsAction, UncertainResult
from .build_stage_receipt import hash_file
from .build_timeline_once import _external_resolve, exclusive_resolve_build
from .timeline_baseline import RECORD_NAME, Baseline, load_baseline
from .workflow_v2 import WorkflowV2Error, _current_readback_target

_LOCAL_PATH = re.compile(r"(?:file://|(?:^|[\s\x27\x22(])(?:/[^\s]|[A-Za-z]:[\\/]))")
_PLAN_ERRORS = (
    BuildJobError,
    NeedsAction,
    UncertainResult,
    OSError,
    ValueError,
    native.NativeUpdateError,
)


def _key(project_id: str, document_id: str) -> str:
    return hashlib.sha256(json.dumps([project_id, document_id]).encode()).hexdigest()


@dataclass(frozen=True)
class RememberedBaseline:
    id: str
    folder: Path
    timeline_name: str
    files: dict[str, str]

    def public(self) -> dict[str, str]:
        return {"id": self.id, "timelineName": self.timeline_name}


class UpdateBaselines:
    def __init__(self, root: Path | None = None) -> None:
        self.root = root or Path.home() / ".local/state/vera/update-baselines"

    def _path(self, project_id: str, document_id: str) -> Path:
        return self.root / (_key(project_id, document_id) + ".json")

    def remember(self, folder: Path) -> None:
        """Register a baseline only after a build or update verified it."""
        baseline = load_baseline(folder, allow_missing_media=True)
        project_id, document_id = (
            baseline.document["projectId"],
            baseline.document["id"],
        )
        path = self._path(project_id, document_id)
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        files = {
            name: hash_file(baseline.root / name)
            for name in ("row-timeline-map.json", "v2-attestation.json", RECORD_NAME)
            if (baseline.root / name).exists()
        }
        previous = self.get(project_id, document_id)
        if previous and previous.folder == baseline.root and files == previous.files:
            return
        with tempfile.NamedTemporaryFile(dir=self.root, delete=False) as file:
            temporary = Path(file.name)
            try:
                file.write(
                    json.dumps(
                        {
                            "id": str(uuid4()),
                            "projectId": project_id,
                            "documentId": document_id,
                            "folder": str(baseline.root),
                            "timelineName": baseline.saved["timelineName"],
                            "files": files,
                        }
                    ).encode()
                )
                file.flush()
                os.fsync(file.fileno())
                os.replace(temporary, path)
            finally:
                temporary.unlink(missing_ok=True)

    def get(self, project_id: str, document_id: str) -> RememberedBaseline | None:
        path = self._path(project_id, document_id)
        try:
            record = json.loads(path.read_bytes())
        except FileNotFoundError:
            return None
        return RememberedBaseline(
            record["id"],
            Path(record["folder"]),
            record["timelineName"],
            record["files"],
        )

    def documents(self, project_id: str) -> list[str]:
        documents = []
        for path in self.root.glob("*.json"):
            try:
                record = json.loads(path.read_bytes())
                if record["projectId"] == project_id:
                    documents.append(str(UUID(record["documentId"])))
            except (OSError, ValueError, KeyError, TypeError):
                continue
        return documents


class UpdatePlanJob:
    """Preparation uses existing local compiler inputs and never acquires media."""

    def __init__(
        self,
        baselines: UpdateBaselines | None = None,
        *,
        resolve_factory: Callable[[], Any] = _external_resolve,
        prepared_inputs: Callable[[Mapping[str, Any]], Path] | None = None,
    ) -> None:
        self.baselines = baselines or UpdateBaselines()
        self.resolve_factory = resolve_factory
        self.prepared_inputs = prepared_inputs

    def _target(self, baseline: Baseline) -> tuple[str | None, str | None]:
        try:
            resolve = self.resolve_factory()
        except _PLAN_ERRORS:
            return None, "resolve_closed"
        if resolve is None:
            return None, "resolve_closed"
        saved = baseline.saved
        try:
            _, timeline, _, _ = _current_readback_target(
                resolve,
                project_name=saved["projectName"],
                timeline_name=saved["timelineName"],
                project_uid=saved["resolveProjectId"],
                timeline_uid=saved["timelineId"],
            )
        except WorkflowV2Error:
            return None, "another_timeline_open"
        return "sha256:" + native.fingerprint(native.snapshot(timeline)), None

    def _observe(
        self, project_id: str, document_id: str
    ) -> tuple[dict[str, Any], str | None]:
        observation: dict[str, Any] = {
            "documentId": document_id,
            "baseline": None,
            "timelineDigest": None,
        }
        try:
            remembered = self.baselines.get(project_id, document_id)
            if remembered is None:
                return observation, "no_earlier_build"
            observation["baseline"] = remembered.public()
            if any(
                hash_file(remembered.folder / name) != digest
                for name, digest in remembered.files.items()
            ):
                return observation, "baseline_unavailable"
            baseline = load_baseline(remembered.folder, allow_missing_media=True)
            if (
                baseline.document["projectId"],
                baseline.document["id"],
                baseline.saved["timelineName"],
            ) != (
                project_id,
                document_id,
                remembered.timeline_name,
            ):
                return observation, "baseline_unavailable"
            with exclusive_resolve_build():
                observation["timelineDigest"], refusal = self._target(baseline)
            return observation, refusal
        except (*_PLAN_ERRORS, KeyError, TypeError):
            return observation, "baseline_unavailable"

    def observe(self, project_id: str, document_id: str) -> dict[str, Any]:
        return self._observe(project_id, document_id)[0]

    def plan(
        self,
        manifest: Mapping[str, Any],
        script: Path,
        scratch: Path,
        *,
        prepare_inputs: Callable[[], Path] | None = None,
    ) -> dict[str, Any]:
        from .build_timeline_once import StageTimings, _companion, _read_json
        from .update_timeline_cli import UpdateOptions, plan_update, prepare_current
        from .workflow_v2 import VerifiedPackageV2

        project_id = manifest["projectId"]
        document_id = json.loads(manifest["documentJson"])["id"]
        target, refusal = self._observe(project_id, document_id)
        target.pop("documentId")
        result = {**target, "refusal": refusal, "rows": []}
        if refusal:
            return result
        remembered = self.baselines.get(project_id, document_id)
        if remembered is None or remembered.public() != target["baseline"]:
            return {**result, "refusal": "baseline_unavailable"}

        def prepare(options: UpdateOptions, timings: StageTimings) -> VerifiedPackageV2:
            if prepare_inputs or self.prepared_inputs:
                assert options.inputs is not None
                dependencies = _companion(options.inputs, "compiler-dependencies.json")
                if (
                    dependencies is None
                    or _read_json(dependencies)["document"]["settingsHash"]
                    != manifest["settingsDigest"]
                ):
                    raise BuildJobError(
                        "prepared settings differ from the frozen settings"
                    )
            package = prepare_current(options, timings)
            identity = package.manifest["document"]
            if (
                identity["documentId"],
                identity["revision"],
                identity["projectId"],
            ) != (
                document_id,
                manifest["documentRevision"],
                project_id,
            ):
                raise BuildJobError("prepared inputs differ from the frozen script")
            return package

        try:
            if prepare_inputs is not None:
                inputs = prepare_inputs()
            elif self.prepared_inputs is not None:
                inputs = self.prepared_inputs(manifest)
            else:
                inputs = script.parent
            with tempfile.TemporaryDirectory(dir=scratch, prefix="plan-") as directory:
                preview = plan_update(
                    UpdateOptions(
                        remembered.folder,
                        script,
                        Path(directory) / "output",
                        inputs=inputs,
                    ),
                    resolve_factory=self.resolve_factory,
                    prepare=prepare,
                )
        except (*_PLAN_ERRORS, KeyError, TypeError):
            # The CLI's diagnostics can include local paths. Use a bounded reason
            # for app-level failures and send only the row decisions themselves.
            _, refusal = self._observe(project_id, document_id)
            return {**result, "refusal": refusal or "planning_unavailable"}
        moved = {row["rowId"] for row in preview.moved}
        rows = []
        for row in preview.rows:
            selection = row.get("selection", {})
            reason = row["refusal"]
            moves = [item["rowId"] for item in selection.get("moves", [])]
            if reason:
                disposition = "refused"
            elif row["rowId"] in moved and selection.get("kind") == "follows":
                disposition = "also_moves"
            elif row["edits"] or row.get("own"):
                disposition = "will_update"
                reason = (
                    row.get("conflictReason")
                    or row.get("leftOut")
                    or selection.get("reason")
                )
            else:
                continue
            if reason:
                reason = " ".join(reason.split())
                if _LOCAL_PATH.search(reason):
                    reason = (
                        "Check the local preparation for this row on the Resolve Mac."
                    )
            rows.append(
                {
                    "rowId": row["rowId"],
                    "disposition": disposition,
                    "reason": reason,
                    "moves": moves,
                }
            )
        included = {item["rowId"] for item in rows}
        rows.extend(
            {
                "rowId": row["rowId"],
                "disposition": "also_moves",
                "reason": None,
                "moves": [],
            }
            for row in preview.moved
            if row["rowId"] not in included
        )
        return {**result, "rows": rows, "timelineDigest": preview.timeline_digest}


def remember_update_baseline(folder: Path) -> None:
    # This extra index is for the app. The verified CLI output remains usable
    # directly when the index is unavailable.
    with suppress(*_PLAN_ERRORS, KeyError, TypeError):
        UpdateBaselines().remember(folder)
