"""Local baseline memory and the app Update plan."""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
import re
import tempfile
from collections.abc import Callable, Mapping
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any
from uuid import UUID, uuid4

from . import timeline_update_native as native
from .build_jobs import BuildJobError, NeedsAction, UncertainResult
from .build_stage_receipt import hash_file
from .build_timeline_once import _external_resolve, exclusive_resolve_build
from .narration.models import canonical_json_bytes
from .timeline_baseline import BACKUP_NAME, RECORD_NAME, load_baseline
from .workflow_v2 import WorkflowV2Error, _current_readback_target

if TYPE_CHECKING:
    from .update_timeline_cli import UpdatePreview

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
    project_name: str
    project_uid: str
    timeline_uid: str
    files: dict[str, str]
    verified_at_ns: int

    def public(self) -> dict[str, str]:
        return {"id": self.id, "timelineName": self.timeline_name}


class UpdateBaselines:
    def __init__(self, root: Path | None = None) -> None:
        self.root = root or Path.home() / ".local/state/vera/update-baselines"

    def _path(self, project_id: str, document_id: str) -> Path:
        return self.root / (_key(project_id, document_id) + ".json")

    def remember(
        self,
        folder: Path,
        *,
        verified_at_ns: int | None = None,
        replaces: str | None = None,
    ) -> None:
        """Register a baseline only after a build or update verified it."""
        baseline = load_baseline(folder, allow_missing_media=True)
        project_id = baseline.document["projectId"]
        document_id = baseline.document["id"]
        path = self._path(project_id, document_id)
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        files = {
            name: hash_file(baseline.root / name)
            for name in (
                "row-timeline-map.json",
                "v2-attestation.json",
                RECORD_NAME,
                BACKUP_NAME,
            )
            if (baseline.root / name).exists()
        }
        when = (
            verified_at_ns
            if verified_at_ns is not None
            else (baseline.root / "row-timeline-map.json").stat().st_mtime_ns
        )
        descriptor = os.open(
            path.with_suffix(".lock"), os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600
        )
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX)
            previous = self.get(project_id, document_id)
            if replaces is not None and (previous is None or previous.id != replaces):
                return
            if previous and (
                previous.verified_at_ns > when
                or (previous.folder == baseline.root and previous.files == files)
            ):
                return
            self._replace(
                path,
                {
                    "id": str(uuid4()),
                    "projectId": project_id,
                    "documentId": document_id,
                    "folder": str(baseline.root),
                    "timelineName": baseline.saved["timelineName"],
                    "projectName": baseline.saved["projectName"],
                    "resolveProjectId": baseline.saved["resolveProjectId"],
                    "timelineId": baseline.saved["timelineId"],
                    "files": files,
                    "verifiedAtNs": when,
                },
            )
        finally:
            os.close(descriptor)

    def _replace(self, path: Path, value: dict[str, Any]) -> None:
        with tempfile.NamedTemporaryFile(dir=self.root, delete=False) as file:
            temporary = Path(file.name)
            try:
                file.write(json.dumps(value).encode())
                file.flush()
                os.fsync(file.fileno())
                os.replace(temporary, path)
            finally:
                temporary.unlink(missing_ok=True)
        descriptor = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)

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
            record["projectName"],
            record["resolveProjectId"],
            record["timelineId"],
            record["files"],
            record["verifiedAtNs"],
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
        resolve_factory: Callable[[], Any] | None = None,
        prepared_inputs: Callable[[Mapping[str, Any]], Path] | None = None,
    ) -> None:
        self.baselines = baselines or UpdateBaselines()
        self.resolve_factory = resolve_factory or _external_resolve
        # The app apply route is qualified with an injected Resolve only.
        self.apply_resolve_factory = resolve_factory
        self.prepared_inputs = prepared_inputs

    def _target(self, baseline: RememberedBaseline) -> tuple[str | None, str | None]:
        try:
            resolve = self.resolve_factory()
        except _PLAN_ERRORS:
            return None, "resolve_closed"
        if resolve is None:
            return None, "resolve_closed"
        try:
            _, timeline, _, _ = _current_readback_target(
                resolve,
                project_name=baseline.project_name,
                timeline_name=baseline.timeline_name,
                project_uid=baseline.project_uid,
                timeline_uid=baseline.timeline_uid,
            )
        except WorkflowV2Error:
            return None, "another_timeline_open"
        return native.plan_fingerprint(resolve, timeline), None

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
            with exclusive_resolve_build():
                observation["timelineDigest"], refusal = self._target(remembered)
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
        evidence: dict[str, Any] | None = None,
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
        if evidence is not None:
            evidence.update(
                inputs=str(inputs.absolute()),
                packageDigest=preview.package_digest,
                baselineFiles=dict(preview.baseline_files),
            )
            result["inputDigest"] = digest(evidence)
        return {
            **result,
            "rows": plan_rows(preview),
            "timelineDigest": preview.timeline_digest,
        }


def digest(value: Any) -> str:
    return "sha256:" + hashlib.sha256(canonical_json_bytes(value)).hexdigest()


def public_reason(reason: str) -> str:
    reason = " ".join(reason.split())
    if _LOCAL_PATH.search(reason):
        return "Check the local preparation for this row on the Resolve Mac."
    return reason[:4096]


def plan_rows(preview: UpdatePreview) -> list[dict[str, Any]]:
    selected = set(preview.selected)
    moved = {row["rowId"] for row in preview.moved}
    rows = []
    for row in preview.rows:
        row_id = row["rowId"]
        selection = row.get("selection", {})
        reason = row.get("leftOut") or row["refusal"] or row.get("conflictReason")
        moves = []
        if row_id in selected:
            disposition = "will_update"
            reason = selection.get("reason")
            moves = [
                item["rowId"]
                for item in selection.get("moves", [])
                if item["rowId"] in moved
            ]
        elif row_id in moved:
            disposition = "also_moves"
        elif reason:
            disposition = "refused"
        else:
            continue
        if reason:
            reason = public_reason(reason)
        rows.append(
            {
                "rowId": row_id,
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
    return rows


def remember_update_baseline(folder: Path) -> None:
    # This extra index is for the app. The verified CLI output remains usable
    # directly when the index is unavailable.
    with suppress(*_PLAN_ERRORS, KeyError, TypeError):
        UpdateBaselines().remember(folder)
