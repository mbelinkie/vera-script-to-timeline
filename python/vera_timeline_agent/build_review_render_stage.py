"""Opt-in local review render ports. No installed service calls these adapters."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import time
from collections.abc import Callable
from concurrent.futures import Future
from contextlib import AbstractContextManager
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
from typing import Any, TypeVar
from uuid import uuid4

from .build_composition import (
    EffectState,
    FrozenBuildSnapshot,
    Inspection,
    StageEvidence,
)
from .build_jobs import (
    BuildJobError,
    NeedsAction,
    StageContext,
    UncertainResult,
    publish_immutable_output,
)
from .build_package_stage import VerifyPackageStagePort, package_root
from .build_stage_receipt import canonical_json, hash_file, read_receipt, require_hash
from .build_studio_stage import _verified_result
from .build_timeline_once import exclusive_resolve_build
from .resolve_inventory import _SHARING
from .workflow_v2 import (
    WorkflowV2Error,
    _assert_readback_target,
    _frame_rate,
    load_verified_package_v2,
)

RENDER_ADAPTER = "resolve-review-render"
VERIFY_ADAPTER = "ffprobe-review-mp4"
VERSION = "v2"
_RENDER_STAGE = "rendering_mp4"
_VERIFY_STAGE = "verifying_mp4"
_TIMELINE_STAGE = "verifying_timeline"
_RENDER_LIMIT = 120.0
_MP4_BRAND = "isom"  # The MP4 major brand measured in #329.
_T = TypeVar("_T")


class _NativeDeadline:
    def __init__(self) -> None:
        self.end = time.monotonic() + _RENDER_LIMIT
        self.expired = Event()
        self.job_id: str | None = None

    def _timeout(self) -> UncertainResult:
        job = f"Resolve job {self.job_id!r}" if self.job_id else "Resolve render queue"
        return UncertainResult(f"Resolve review render timed out; inspect {job}")

    def check(self) -> None:
        if self.expired.is_set() or self.remaining() <= 0:
            raise self._timeout()

    def remaining(self) -> float:
        return max(0.0, self.end - time.monotonic())

    def call(self, action: Callable[..., _T], *args: Any) -> _T:
        self.check()
        result = action(*args)
        self.check()
        return result

    def run(self, action: Callable[[], _T]) -> _T:
        result: Future[_T] = Future()

        def work() -> None:
            try:
                result.set_result(self.call(action))
            except BaseException as error:
                result.set_exception(error)

        # A native call may still be outstanding after the caller times out.
        # The worker holds the Resolve owner until that call returns; call()
        # then stops it from dispatching any follow-up native operations.
        worker = Thread(target=work, name="vera-review-render", daemon=True)
        worker.start()
        worker.join(self.remaining())
        if worker.is_alive():
            self.expired.set()
            raise self._timeout()
        self.check()
        return result.result()


@dataclass(frozen=True)
class SavedReviewPreset:
    name: str
    fingerprint: str
    # Supplied by a trusted caller who checked the exact preset's delivery
    # settings. An inventory name or fingerprint alone cannot rule out upload.
    local_only: bool = False


@dataclass(frozen=True)
class _Timeline:
    receipt_digest: str
    inputs: dict[str, Path]
    project_uid: str
    timeline_uid: str
    name: str
    start: int
    frames: int
    width: int
    height: int
    rate: Fraction


def _require_adapter(
    context: StageContext, snapshot: FrozenBuildSnapshot, stage: str, adapter: str
) -> None:
    if context.stage != stage:
        raise BuildJobError(f"wrong review stage for {adapter}")
    if snapshot.adapter_versions.get(adapter) != VERSION:
        raise BuildJobError("stale/unapproved stage adapter version")


def _timeline(context: StageContext, snapshot: FrozenBuildSnapshot) -> _Timeline:
    if (
        context.job_kind != "build"
        or snapshot.mode != "studio"
        or snapshot.project_id != context.project_id
        or snapshot.snapshot_id != context.snapshot_id
    ):
        raise BuildJobError("review MP4 requires the same verified Studio build")
    receipt_path = context.output_path.parent.parent / _TIMELINE_STAGE / "output"
    receipt_digest = hash_file(receipt_path)
    raw_receipt = receipt_path.read_bytes()
    if hashlib.sha256(raw_receipt).hexdigest() != receipt_digest:
        raise BuildJobError("verified timeline receipt changed while reading it")
    receipt = read_receipt(raw_receipt)
    if any(
        receipt.get(key) != value
        for key, value in {
            "projectId": context.project_id,
            "jobId": context.job_id,
            "snapshotId": snapshot.snapshot_id,
            "snapshotSha256": snapshot.sha256,
            "stage": _TIMELINE_STAGE,
            "stageKey": hashlib.sha256(
                f"{context.project_id}\0{context.job_id}\0{_TIMELINE_STAGE}".encode()
            ).hexdigest(),
        }.items()
    ):
        raise BuildJobError("timeline receipt belongs to another build")
    root = snapshot.write_root / context.job_id
    attestation = VerifyPackageStagePort.attestation(context, snapshot)
    readback = root / _TIMELINE_STAGE / "native-readback.json"
    native_result = root / "building_resolve_timeline" / "native-result.json"
    digest = hash_file(attestation)
    if (
        receipt["packageAttestationSha256"] != digest
        or receipt["outputs"].get("nativeReadback") != hash_file(readback)
        or receipt["inputs"].get("nativeResult") != hash_file(native_result)
    ):
        raise BuildJobError("verified timeline evidence changed")
    package = load_verified_package_v2(attestation, digest)
    if (
        package.root != package_root(context, snapshot)
        or package.attestation["buildId"] != snapshot.build_id
        or not _verified_result(
            json.loads(readback.read_bytes()), package.attestation, digest
        )
    ):
        raise BuildJobError("review MP4 requires a completed timeline readback")
    row_map = json.loads(native_result.read_bytes()).get("rowTimelineMap", {})
    project_uid = row_map.get("resolveProjectId")
    timeline_uid = row_map.get("timelineId")
    if not all(
        isinstance(uid, str) and uid.strip() for uid in (project_uid, timeline_uid)
    ):
        raise NeedsAction("verified timeline is missing reopened Resolve identities")
    geometry = package.view["timeline"]
    return _Timeline(
        receipt_digest,
        {
            "timelineReadback": readback,
            "timelineBuild": native_result,
            "attestation": attestation,
        },
        project_uid,
        timeline_uid,
        package.attestation["timelineName"],
        geometry["startFrame"],
        geometry["durationFrames"],
        geometry["width"],
        geometry["height"],
        Fraction(*_frame_rate(geometry)),
    )


def _stage_dir(
    context: StageContext, snapshot: FrozenBuildSnapshot, stage: str
) -> Path:
    if Path(context.job_id).name != context.job_id or context.job_id in ("", ".."):
        raise BuildJobError("invalid review build identity")
    path = snapshot.write_root / context.job_id / stage
    if not path.is_absolute() or any(p.is_symlink() for p in (path, *path.parents)):
        raise BuildJobError("untrusted review output directory")
    return path


def _record(path: Path) -> dict[str, Any]:
    hash_file(path)
    raw = path.read_bytes()
    data = json.loads(raw)
    if not isinstance(data, dict) or canonical_json(data) != raw:
        raise BuildJobError("invalid review render record")
    return data


def _mp4_name(filename: object) -> bool:
    return (
        isinstance(filename, str)
        and Path(filename).name == filename
        and Path(filename).suffix.lower() == ".mp4"
        and "\\" not in filename
        and "\0" not in filename
    )


def _mp4(folder: Path, filename: str) -> Path:
    if not _mp4_name(filename) or folder.is_symlink():
        raise BuildJobError("queued review output has an unsafe MP4 filename")
    path = folder / filename
    if list(folder.iterdir()) != [path] or not path.is_file() or path.is_symlink():
        raise BuildJobError("render must produce exactly one regular MP4")
    return path


def _output_facts(path: Path) -> dict[str, Any]:
    digest = hash_file(path)
    size = path.stat().st_size
    if not size:
        raise BuildJobError("review MP4 is empty")
    return {"sha256": digest, "sizeBytes": size}


def _job_rows(deadline: _NativeDeadline, project: Any) -> dict[str, dict[str, Any]]:
    rows = deadline.call(project.GetRenderJobList)
    if not isinstance(rows, (list, tuple)):
        raise UncertainResult("Resolve render queue is unreadable")
    result: dict[str, dict[str, Any]] = {}
    for row in rows:
        job_id = row.get("JobId") if isinstance(row, dict) else None
        if not isinstance(job_id, str) or not job_id or job_id in result:
            raise UncertainResult("Resolve render queue has an ambiguous job ID")
        result[job_id] = row
    return result


def _status(deadline: _NativeDeadline, project: Any, job_id: str) -> object:
    answer = deadline.call(project.GetRenderJobStatus, job_id)
    return answer.get("JobStatus") if isinstance(answer, dict) else None


class RenderMp4StagePort:
    def __init__(
        self,
        resolve: Callable[[], Any],
        preset: SavedReviewPreset,
        *,
        owner: Callable[[], AbstractContextManager[None]] = exclusive_resolve_build,
    ) -> None:
        self.resolve = resolve
        self.preset = preset
        self.owner = owner

    def _refuse(self, reason: str) -> NeedsAction:
        return NeedsAction(f"Render preset {self.preset.name!r}: {reason}")

    def _selection(
        self, deadline: _NativeDeadline, resolve: Any, timeline: _Timeline
    ) -> tuple[Any, Any]:
        manager = deadline.call(resolve.GetProjectManager)
        try:
            deadline.call(
                _assert_readback_target,
                manager,
                timeline.project_uid,
                timeline.timeline_uid,
            )
        except WorkflowV2Error as error:
            raise NeedsAction(
                "open the previously verified timeline in Resolve"
            ) from error
        project = deadline.call(manager.GetCurrentProject)
        selected = deadline.call(project.GetCurrentTimeline)
        if (
            deadline.call(selected.GetStartFrame),
            deadline.call(selected.GetEndFrame),
        ) != (
            timeline.start,
            timeline.start + timeline.frames,
        ):
            raise NeedsAction("current Resolve timeline bounds differ from the receipt")
        return manager, project

    def _export_fingerprint(
        self, deadline: _NativeDeadline, resolve: Any, name: str, target: Path
    ) -> str:
        if deadline.call(resolve.ExportRenderPreset, name, str(target)) is not True:
            raise self._refuse("preset settings could not be exported")
        try:
            if target.is_dir() and not target.is_symlink():
                (target,) = target.iterdir()
            return hash_file(target)
        except (OSError, BuildJobError, ValueError) as error:
            raise self._refuse("preset export is unreadable") from error

    def _load(
        self, deadline: _NativeDeadline, resolve: Any, project: Any, root: Path
    ) -> None:
        preset = self.preset
        if preset.local_only is not True or _SHARING.search(preset.name):
            raise self._refuse("may upload or has no verified local-only settings")
        require_hash(preset.fingerprint, f"render preset {preset.name!r} fingerprint")
        names = deadline.call(project.GetRenderPresetList)
        if not isinstance(names, (list, tuple)) or names.count(preset.name) != 1:
            raise self._refuse("saved preset is missing or ambiguous")
        with TemporaryDirectory(dir=root, prefix="preset-") as scratch:
            if (
                self._export_fingerprint(
                    deadline, resolve, preset.name, Path(scratch) / "saved.xml"
                )
                != preset.fingerprint
            ):
                raise self._refuse("saved preset fingerprint changed")

            codecs = deadline.call(project.GetRenderCodecs, "mov")
            if not isinstance(codecs, dict) or not codecs:
                raise self._refuse(
                    "Resolve did not offer a MOV codec for the load check"
                )
            deadline.call(
                project.SetCurrentRenderFormatAndCodec,
                "mov",
                next(iter(codecs.values())),
            )
            current = deadline.call(project.GetCurrentRenderFormatAndCodec)
            if not isinstance(current, dict) or current.get("format") != "mov":
                raise self._refuse("Resolve did not switch to MOV for the load check")
            if deadline.call(project.LoadRenderPreset, preset.name) is not True:
                raise self._refuse("Resolve did not load the saved preset")
            current = deadline.call(project.GetCurrentRenderFormatAndCodec)
            if not isinstance(current, dict) or current.get("format") != "mp4":
                raise self._refuse("loading did not select single-clip MP4")
            if deadline.call(project.GetCurrentRenderMode) != 1:
                raise self._refuse("loading did not select single-clip MP4")
            self._confirm_loaded(deadline, resolve, project, Path(scratch))

    def _confirm_loaded(
        self, deadline: _NativeDeadline, resolve: Any, project: Any, scratch: Path
    ) -> None:
        # Exporting the original name again only reads the library. Save the
        # active settings under a fresh name and require an exact byte match.
        name = f"VERA-review-{uuid4().hex}"
        names = deadline.call(project.GetRenderPresetList)
        if not isinstance(names, (list, tuple)) or name in names:
            raise self._refuse("Resolve cannot prove the loaded preset fingerprint")
        if deadline.call(project.SaveAsNewRenderPreset, name) is not True:
            raise self._refuse("Resolve cannot prove the loaded preset fingerprint")
        try:
            if (
                self._export_fingerprint(
                    deadline, resolve, name, scratch / "loaded.xml"
                )
                != self.preset.fingerprint
            ):
                raise self._refuse(
                    "loaded preset fingerprint differs from the approved bytes"
                )
        finally:
            try:
                deadline.call(project.DeleteRenderPreset, name)
                remaining = deadline.call(project.GetRenderPresetList)
                if not isinstance(remaining, (list, tuple)) or name in remaining:
                    raise UncertainResult(
                        "temporary preset is still present or unreadable"
                    )
            except Exception as error:
                raise UncertainResult(
                    f"Render preset {self.preset.name!r}: "
                    f"inspect temporary preset {name!r}"
                ) from error

    def _check_row(
        self,
        deadline: _NativeDeadline,
        project: Any,
        job_id: str,
        folder: Path,
        timeline: _Timeline,
    ) -> str:
        row = _job_rows(deadline, project).get(job_id)
        if row is None:
            raise UncertainResult(f"Resolve queue did not show job {job_id!r}")
        if row.get("TargetDir") != str(folder):
            raise self._refuse(
                "queued output folder differs from VERA's private folder"
            )
        filename = row.get("OutputFilename")
        if not isinstance(filename, str) or not _mp4_name(filename):
            raise self._refuse("queued filename is not a local MP4 basename")
        if (
            row.get("TimelineName") != timeline.name
            or row.get("MarkIn") != timeline.start
            or row.get("MarkOut") != timeline.start + timeline.frames - 1
        ):
            raise self._refuse("queued job does not cover the full verified timeline")
        return filename

    def _intent(self, timeline: _Timeline) -> dict[str, str]:
        return {
            "timelineReceiptSha256": timeline.receipt_digest,
            "presetName": self.preset.name,
            "presetFingerprint": self.preset.fingerprint,
        }

    def _reservation(self, directory: Path, intent: dict[str, str]) -> bool:
        folder = directory / "output"
        return (
            set(directory.iterdir()) == {folder, directory / "intent.json"}
            and _record(directory / "intent.json") == intent
            and folder.is_dir()
            and folder.resolve() == folder
            and folder.stat().st_mode & 0o777 == 0o700
            and not any(folder.iterdir())
        )

    def _complete(
        self, context: StageContext, directory: Path, dispatch: dict[str, Any]
    ) -> None:
        path = _mp4(directory / "output", dispatch["filename"])
        context.renew_lease()
        publish_immutable_output(
            directory / "result.json",
            canonical_json({**dispatch, **_output_facts(path)}),
        )

    def _reconcile_render(
        self,
        deadline: _NativeDeadline,
        timeline: _Timeline,
        folder: Path,
        job_id: str,
        filename: str,
    ) -> bool:
        with self.owner():
            _, project = self._selection(
                deadline, deadline.call(self.resolve), timeline
            )
            return (
                self._check_row(deadline, project, job_id, folder, timeline) == filename
                and _status(deadline, project, job_id) == "Complete"
            )

    def inspect(
        self, context: StageContext, snapshot: FrozenBuildSnapshot
    ) -> Inspection:
        _require_adapter(context, snapshot, _RENDER_STAGE, RENDER_ADAPTER)
        timeline = _timeline(context, snapshot)
        directory = _stage_dir(context, snapshot, _RENDER_STAGE)
        if not directory.exists():
            return Inspection(EffectState.ABSENT)

        reason = f"Render preset {self.preset.name!r}: inspect the Resolve render queue"
        try:
            intent = self._intent(timeline)
            if self._reservation(directory, intent):
                return Inspection(EffectState.ABSENT)
            job_id = _record(directory / "queued.json")["resolveJobId"]
            if not isinstance(job_id, str) or not job_id:
                return Inspection(EffectState.UNCERTAIN, reason=reason)
            reason = (
                f"Render preset {self.preset.name!r}: inspect Resolve job {job_id!r}"
            )
            dispatch = _record(directory / "dispatch.json")
            if (
                dispatch.get("intent") != intent
                or _record(directory / "intent.json") != intent
                or _record(directory / "dispatch-started.json") != intent
                or dispatch.get("resolveJobId") != job_id
            ):
                return Inspection(EffectState.UNCERTAIN, reason=reason)
            result_path = directory / "result.json"
            if not result_path.exists() and not result_path.is_symlink():
                deadline = _NativeDeadline()
                deadline.job_id = job_id
                if not deadline.run(
                    lambda: self._reconcile_render(
                        deadline,
                        timeline,
                        directory / "output",
                        job_id,
                        dispatch["filename"],
                    )
                ):
                    return Inspection(EffectState.UNCERTAIN, reason=reason)
                self._complete(context, directory, dispatch)
            result = _record(result_path)
            path = _mp4(directory / "output", dispatch["filename"])
            if result != {**dispatch, **_output_facts(path)}:
                return Inspection(EffectState.UNCERTAIN, reason=reason)
        except UncertainResult as error:
            return Inspection(EffectState.UNCERTAIN, reason=f"{reason}. {error}")
        except Exception:
            return Inspection(EffectState.UNCERTAIN, reason=reason)
        return Inspection(
            EffectState.VERIFIED,
            StageEvidence(
                RENDER_ADAPTER,
                VERSION,
                timeline.inputs,
                {"renderResult": result_path, "mp4": path},
            ),
        )

    def execute(self, context: StageContext, snapshot: FrozenBuildSnapshot) -> None:
        _require_adapter(context, snapshot, _RENDER_STAGE, RENDER_ADAPTER)
        timeline = _timeline(context, snapshot)
        directory = _stage_dir(context, snapshot, _RENDER_STAGE)
        deadline = _NativeDeadline()
        dispatch = deadline.run(
            lambda: self._render(deadline, context, snapshot, timeline, directory)
        )
        self._complete(context, directory, dispatch)

    def _render(
        self,
        deadline: _NativeDeadline,
        context: StageContext,
        snapshot: FrozenBuildSnapshot,
        timeline: _Timeline,
        directory: Path,
    ) -> dict[str, Any]:
        intent = self._intent(timeline)
        folder = directory / "output"
        with self.owner():
            reserved = directory.exists()
            if reserved and not self._reservation(directory, intent):
                raise UncertainResult(
                    "review render already dispatched or reservation is unsafe"
                )
            resolve = deadline.call(self.resolve)
            manager, project = self._selection(deadline, resolve, timeline)
            if deadline.call(project.IsRenderingInProgress) is not False:
                raise NeedsAction("Resolve is rendering or its render state is unknown")
            try:
                self._load(deadline, resolve, project, snapshot.write_root)
            except (BuildJobError, NeedsAction, UncertainResult):
                raise
            except Exception as error:
                raise self._refuse(
                    "Resolve could not read or load the preset"
                ) from error
            context.renew_lease()
            if not reserved:
                directory.mkdir(mode=0o700, parents=True)
                folder.mkdir(mode=0o700)
                publish_immutable_output(
                    directory / "intent.json", canonical_json(intent)
                )
                parent_fd = os.open(directory.parent, os.O_RDONLY)
                try:
                    os.fsync(parent_fd)
                finally:
                    os.close(parent_fd)
            if (
                deadline.call(
                    project.SetRenderSettings,
                    {"TargetDir": str(folder), "SelectAllFrames": True},
                )
                is not True
            ):
                raise self._refuse("Resolve refused VERA's output folder or full range")
            deadline.call(
                _assert_readback_target,
                manager,
                timeline.project_uid,
                timeline.timeline_uid,
            )
            existing = _job_rows(deadline, project)
            context.renew_lease()
            publish_immutable_output(
                directory / "dispatch-started.json", canonical_json(intent)
            )
            try:
                # Retain a returned job ID even if this particular call ran late.
                deadline.check()
                job_id = project.AddRenderJob()
                if not isinstance(job_id, str) or not job_id or job_id in existing:
                    raise UncertainResult("Resolve did not identify a new render job")
                deadline.job_id = job_id
                publish_immutable_output(
                    directory / "queued.json", canonical_json({"resolveJobId": job_id})
                )
                deadline.check()
                filename = self._ready_to_start(
                    deadline, manager, project, timeline, folder, job_id
                )
                dispatch = {
                    "intent": intent,
                    "resolveJobId": job_id,
                    "filename": filename,
                }
                publish_immutable_output(
                    directory / "dispatch.json", canonical_json(dispatch)
                )
                context.renew_lease()
                if deadline.call(project.StartRendering, [job_id], False) is not True:
                    raise UncertainResult(
                        f"Resolve did not confirm starting job {job_id!r}"
                    )
                while True:
                    status = _status(deadline, project, job_id)
                    if status == "Complete":
                        return dispatch
                    if status in ("Failed", "Cancelled"):
                        break
                    context.renew_lease()
                    deadline.expired.wait(min(0.5, deadline.remaining()))
            except (NeedsAction, UncertainResult):
                raise
            except Exception as error:
                job = (
                    f"job {deadline.job_id!r}"
                    if deadline.job_id
                    else "the render queue"
                )
                raise UncertainResult(
                    f"Resolve render outcome is uncertain; inspect {job}"
                ) from error
            raise BuildJobError(f"Resolve review render ended with {status}")

    def _ready_to_start(
        self,
        deadline: _NativeDeadline,
        manager: Any,
        project: Any,
        timeline: _Timeline,
        folder: Path,
        job_id: str,
    ) -> str:
        try:
            filename = self._check_row(deadline, project, job_id, folder, timeline)
            deadline.call(
                _assert_readback_target,
                manager,
                timeline.project_uid,
                timeline.timeline_uid,
            )
            if deadline.call(project.IsRenderingInProgress) is not False:
                raise UncertainResult(f"Resolve became busy; inspect job {job_id!r}")
            if folder.resolve() != folder or any(folder.iterdir()):
                raise self._refuse("private render folder changed before start")
            if self._check_row(deadline, project, job_id, folder, timeline) != filename:
                raise UncertainResult(
                    f"Resolve changed the filename for job {job_id!r}"
                )
            return filename
        except NeedsAction as refusal:
            try:
                deadline.call(
                    _assert_readback_target,
                    manager,
                    timeline.project_uid,
                    timeline.timeline_uid,
                )
                if deadline.call(project.IsRenderingInProgress) is not False:
                    raise UncertainResult("Resolve render state changed")
                deadline.call(project.DeleteRenderJob, job_id)
                if job_id in _job_rows(deadline, project):
                    raise UncertainResult("refused job is still in the queue")
            except Exception as error:
                raise UncertainResult(
                    f"{refusal}; removal unconfirmed, inspect Resolve job {job_id!r}"
                ) from error
            raise


def _check_mp4(path: Path, timeline: _Timeline, size: int) -> None:
    try:
        result = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-protocol_whitelist",
                "file",
                "-count_frames",
                "-show_entries",
                "format=format_name,size:format_tags=major_brand:"
                "stream=codec_type,width,height,avg_frame_rate,nb_read_frames:"
                "stream_disposition=attached_pic",
                "-of",
                "json",
                str(path),
            ],
            capture_output=True,
            check=True,
            timeout=120,
        )
    except FileNotFoundError as error:
        raise NeedsAction("ffprobe is required to verify the review MP4") from error
    except (OSError, subprocess.SubprocessError) as error:
        raise BuildJobError("ffprobe could not read the review MP4") from error
    if result.stderr:
        raise BuildJobError("ffprobe found decoding errors in the review MP4")
    try:
        data = json.loads(result.stdout)
        container = data["format"]
        brand = container["tags"]["major_brand"]
        videos = [s for s in data["streams"] if s["codec_type"] == "video"]
        audio = any(
            s["codec_type"] == "audio" and int(s.get("nb_read_frames", 0)) > 0
            for s in data["streams"]
        )
        if (
            "mp4" not in container["format_name"].split(",")
            or brand != _MP4_BRAND
            or int(container["size"]) != size
            or len(videos) != 1
        ):
            raise BuildJobError(
                "review output is not one nonempty MP4 with the supported brand "
                "and one video stream"
            )
        video = videos[0]
        if (
            video["disposition"]["attached_pic"] != 0
            or (video["width"], video["height"]) != (timeline.width, timeline.height)
            or Fraction(video["avg_frame_rate"]) != timeline.rate
            or int(video["nb_read_frames"]) != timeline.frames
            or not audio
        ):
            raise BuildJobError(
                "review MP4 raster, rate, frame count or audio differs "
                "from the verified timeline"
            )
    except (KeyError, TypeError, ValueError, ZeroDivisionError) as error:
        raise BuildJobError(
            "ffprobe returned incomplete review MP4 metadata"
        ) from error


class VerifyMp4StagePort:
    def _expected(
        self, context: StageContext, snapshot: FrozenBuildSnapshot
    ) -> tuple[_Timeline, Path, Path, dict[str, Any]]:
        _require_adapter(context, snapshot, _VERIFY_STAGE, VERIFY_ADAPTER)
        timeline = _timeline(context, snapshot)
        render = _stage_dir(context, snapshot, _RENDER_STAGE)
        result_path = render / "result.json"
        result = _record(result_path)
        if result["intent"]["timelineReceiptSha256"] != timeline.receipt_digest:
            raise BuildJobError("review render belongs to another timeline receipt")
        path = _mp4(render / "output", result["filename"])
        facts = _output_facts(path)
        if any(result.get(key) != value for key, value in facts.items()):
            raise BuildJobError("rendered MP4 changed before verification")
        return (
            timeline,
            result_path,
            path,
            {
                **facts,
                "filename": path.name,
                "renderResultSha256": hash_file(result_path),
                "width": timeline.width,
                "height": timeline.height,
                "frameRate": str(timeline.rate),
                "frameCount": timeline.frames,
                "audioPresent": True,
            },
        )

    def inspect(
        self, context: StageContext, snapshot: FrozenBuildSnapshot
    ) -> Inspection:
        timeline, result, path, expected = self._expected(context, snapshot)
        receipt = _stage_dir(context, snapshot, _VERIFY_STAGE) / "mp4-receipt.json"
        if not receipt.exists() and not receipt.is_symlink():
            return Inspection(EffectState.ABSENT)
        if _record(receipt) != expected:
            raise BuildJobError("verified MP4 receipt differs from rendered bytes")
        return Inspection(
            EffectState.VERIFIED,
            StageEvidence(
                VERIFY_ADAPTER,
                VERSION,
                {**timeline.inputs, "renderResult": result, "mp4": path},
                {"verifiedMp4": receipt},
            ),
        )

    def execute(self, context: StageContext, snapshot: FrozenBuildSnapshot) -> None:
        timeline, _, path, expected = self._expected(context, snapshot)
        receipt = _stage_dir(context, snapshot, _VERIFY_STAGE) / "mp4-receipt.json"
        _check_mp4(path, timeline, expected["sizeBytes"])
        if hash_file(path) != expected["sha256"]:
            raise BuildJobError("rendered MP4 changed while ffprobe was reading it")
        context.renew_lease()
        publish_immutable_output(receipt, canonical_json(expected))
