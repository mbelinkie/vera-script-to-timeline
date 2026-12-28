"""The disabled review ports use local synthetic media and a fake Resolve queue."""

from __future__ import annotations

import hashlib
import json
import subprocess
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, contextmanager, nullcontext
from dataclasses import dataclass, field, replace
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from typing import Any

import pytest
from vera_timeline_agent import build_review_render_stage as review
from vera_timeline_agent.build_composition import (
    BuildComposition,
    EffectState,
    FrozenBuildSnapshot,
    Inspection,
    SnapshotRepository,
    StageEvidence,
)
from vera_timeline_agent.build_jobs import (
    ALL_STAGES,
    BuildJobStore,
    BuildRequest,
    NeedsAction,
    StageContext,
)
from vera_timeline_agent.build_stage_receipt import canonical_json, hash_file
from vera_timeline_agent.workflow_v2 import VerifiedPackageV2

_PRESET_BYTES = b"<LocalReviewPreset />"
_PRESET = review.SavedReviewPreset(
    "Local Review", hashlib.sha256(_PRESET_BYTES).hexdigest(), local_only=True
)
_START = 86400
_FRAMES = 48
_PREDECESSORS = ALL_STAGES[: ALL_STAGES.index("rendering_mp4")]


class PowerLoss(BaseException):
    pass


@dataclass
class FakeResolve:
    name: str
    output: bytes = b"synthetic output"
    format: str = "mp4"
    terminal_status: str = "Complete"
    refusal: str = ""
    saved_preset: bytes = _PRESET_BYTES
    loaded_preset: bytes = b""
    temporary_presets: dict[str, bytes] = field(default_factory=dict)
    lose_power: bool = False
    add_count: int = 0
    starts: list[list[str]] = field(default_factory=list)
    settings: dict[str, Any] = field(default_factory=dict)
    rows: dict[str, dict[str, Any]] = field(
        default_factory=lambda: {"someone-else": {"JobId": "someone-else"}}
    )
    events: list[str] = field(default_factory=list)

    def GetProjectManager(self) -> FakeResolve:
        return self

    def GetCurrentProject(self) -> FakeResolve:
        return self

    def GetCurrentTimeline(self) -> FakeResolve:
        return self

    def GetUniqueId(self) -> str:
        return "opened-uid"

    def GetStartFrame(self) -> int:
        return _START + (self.refusal == "bounds")

    def GetEndFrame(self) -> int:
        return _START + _FRAMES

    def GetRenderPresetList(self) -> list[str]:
        saved = "another preset" if self.refusal == "missing" else _PRESET.name
        return [saved, *self.temporary_presets]

    def ExportRenderPreset(self, name: str, target: str) -> bool:
        if self.refusal == "export":
            return False
        if name == _PRESET.name:
            content = (
                b"<EditedPreset />" if self.refusal == "changed" else self.saved_preset
            )
        else:
            content = self.temporary_presets[name]
        Path(target).write_bytes(content)
        return True

    def GetRenderCodecs(self, format_name: str) -> dict[str, str]:
        assert format_name == "mov"
        return {"ProRes 422": "prores"}

    def SetCurrentRenderFormatAndCodec(self, format_name: str, codec: str) -> bool:
        assert (format_name, codec) == ("mov", "prores")
        self.events.append("mov")
        self.format = format_name
        return True

    def GetCurrentRenderFormatAndCodec(self) -> dict[str, str]:
        self.events.append("read-format")
        return {"format": self.format}

    def LoadRenderPreset(self, name: str) -> bool:
        assert self.format == "mov" and name == _PRESET.name
        self.events.append("load")
        if self.refusal == "load":
            return False
        if self.refusal != "no-op":
            self.format = "mp4"
            self.loaded_preset = self.saved_preset
        return True

    def SaveAsNewRenderPreset(self, name: str) -> bool:
        if self.refusal == "no-proof":
            return False
        assert name != _PRESET.name and name not in self.temporary_presets
        self.temporary_presets[name] = self.loaded_preset
        return True

    def DeleteRenderPreset(self, name: str) -> bool:
        del self.temporary_presets[name]
        return True

    def GetCurrentRenderMode(self) -> int:
        return 0 if self.refusal == "clips" else 1

    def SetRenderSettings(self, settings: dict[str, Any]) -> bool:
        assert set(settings) == {"TargetDir", "SelectAllFrames"}
        assert settings["SelectAllFrames"] is True
        assert Path(settings["TargetDir"]).stat().st_mode & 0o777 == 0o700
        self.events.append("settings")
        self.settings = settings
        return self.refusal != "settings"

    def IsRenderingInProgress(self) -> bool:
        return self.refusal == "busy"

    def AddRenderJob(self) -> str:
        self.add_count += 1
        if self.refusal == "old-job":
            return "someone-else"
        self.rows["ours"] = {
            "JobId": "ours",
            "TargetDir": (
                "/elsewhere"
                if self.refusal in ("folder", "delete")
                else self.settings["TargetDir"]
            ),
            "OutputFilename": (
                "../review.mp4" if self.refusal == "filename" else "review.mp4"
            ),
            "TimelineName": self.name,
            "MarkIn": _START,
            "MarkOut": _START + _FRAMES - (2 if self.refusal == "range" else 1),
        }
        return "ours"

    def GetRenderJobList(self) -> list[dict[str, Any]]:
        return list(self.rows.values())

    def DeleteRenderJob(self, job_id: str) -> bool:
        assert job_id == "ours"
        if self.refusal != "delete":
            del self.rows[job_id]
        # Even a successful return does not prove the row disappeared.
        return True

    def StartRendering(self, jobs: list[str], interactive: bool) -> bool:
        assert jobs == ["ours"] and interactive is False
        self.starts.append(jobs)
        if self.terminal_status == "Complete":
            folder = Path(self.settings["TargetDir"])
            (folder / "review.mp4").write_bytes(self.output)
            if self.refusal == "extra-file":
                (folder / "another.mp4").write_bytes(self.output)
        if self.lose_power:
            raise PowerLoss
        return self.refusal != "start"

    def GetRenderJobStatus(self, job_id: str) -> dict[str, str]:
        assert job_id == "ours"
        return {"JobStatus": self.terminal_status}


@dataclass(frozen=True)
class Predecessor:
    inputs: dict[str, Path]
    outputs: dict[str, Path]
    attestation: Path | None = None

    def inspect(
        self, context: StageContext, snapshot: FrozenBuildSnapshot
    ) -> Inspection:
        return Inspection(
            EffectState.VERIFIED,
            StageEvidence("fixture", "v1", self.inputs, self.outputs, self.attestation),
        )

    def execute(self, context: StageContext, snapshot: FrozenBuildSnapshot) -> None:
        pytest.fail("predecessor evidence already exists")


@dataclass
class Case:
    store: BuildJobStore
    composition: BuildComposition
    request: BuildRequest
    job: str
    root: Path
    resolve: FakeResolve
    clock: list[float]

    def step(self) -> bool:
        return self.store.run_one("project", self.job, "worker", self.composition)

    def status(self) -> dict[str, Any]:
        status = self.store.status("project", self.job)
        stage = next(s for s in status["stages"] if s["name"] == "verifying_timeline")
        assert stage["status"] == "complete"
        assert Path(stage["path"]).is_file()
        return status

    def render_port(
        self,
        preset: review.SavedReviewPreset = _PRESET,
        *,
        owner: Callable[[], AbstractContextManager[None]] = nullcontext,
    ) -> None:
        self.composition.ports["rendering_mp4"] = review.RenderMp4StagePort(
            lambda: self.resolve, preset, owner=owner
        )


@pytest.fixture
def case(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, request: pytest.FixtureRequest
) -> Case:
    clock = [0.0]
    store = BuildJobStore(tmp_path / "jobs", clock=lambda: clock[0])
    inputs = tmp_path / "inputs"
    inputs.mkdir()
    source = inputs / "document"
    source.write_text("{}")
    repo = SnapshotRepository(
        tmp_path / "snapshot",
        read_roots=(inputs,),
        write_root=tmp_path / "results",
        live_head=lambda _: (1, "a" * 64, "rev"),
        live_settings=lambda _: "b" * 64,
    )
    adapter_versions = {"fixture": "v1", review.VERIFY_ADAPTER: review.VERSION}
    render_version = getattr(request, "param", review.VERSION)
    if render_version is not None:
        adapter_versions[review.RENDER_ADAPTER] = render_version
    snapshot = repo.freeze(
        project_id="project",
        mode="studio",
        build_id="build",
        build_class="preview",
        settings_hash="b" * 64,
        inputs={"document": source, "dependencies": source},
        adapter_versions=adapter_versions,
    )
    build_request = BuildRequest(
        "project", snapshot.snapshot_id, "idempotency", "studio", render=True
    )
    # Exercise the durable stage graph directly, below the submission gate.
    job = store.submit(build_request)
    root = snapshot.write_root / job
    root.mkdir()

    def write(name: str, value: dict[str, Any]) -> Path:
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(canonical_json(value))
        return path

    target = {"buildId": "build", "projectName": "Target", "timelineName": "Target"}
    attestation = write("v2-attestation.json", target)
    readback = {
        **target,
        "status": "verified",
        "verified": True,
        "discrepancies": [],
        "attestationSha256": hash_file(attestation),
    }
    readback_path = write("verifying_timeline/native-readback.json", readback)
    native_result = write(
        "building_resolve_timeline/native-result.json",
        {
            **readback,
            "rowTimelineMap": {
                "resolveProjectId": "opened-uid",
                "timelineId": "opened-uid",
            },
        },
    )

    def package(path: Path, digest: str) -> VerifiedPackageV2:
        # Only the upstream package decoder is replaced. The composition still
        # publishes and checks the real stage receipt and predecessor hashes.
        assert path == attestation and digest == hash_file(attestation)
        return VerifiedPackageV2(
            root / "package",
            {},
            {
                "timeline": {
                    "startFrame": _START,
                    "durationFrames": _FRAMES,
                    "width": 64,
                    "height": 48,
                    "frameRate": {"numerator": 24, "denominator": 1},
                }
            },
            target,
        )

    monkeypatch.setattr(review, "load_verified_package_v2", package)
    composition = BuildComposition(
        repo,
        {
            stage: Predecessor({"document": source}, {"effect": attestation})
            for stage in _PREDECESSORS
        },
    )
    composition.ports["verifying_timeline"] = Predecessor(
        {"nativeResult": native_result}, {"nativeReadback": readback_path}, attestation
    )
    composition.ports["verifying_mp4"] = review.VerifyMp4StagePort()
    prepared = Case(
        store, composition, build_request, job, root, FakeResolve("Target"), clock
    )
    prepared.render_port()
    for _ in _PREDECESSORS:
        assert prepared.step()
    return prepared


def test_public_submission_stays_disabled(case: Case) -> None:
    with pytest.raises(NeedsAction, match="require separately verified #71 adapters"):
        case.composition.submit(case.store, case.request)


def _movie(
    case: Case,
    frames: int,
    *,
    rate: int = 24,
    audio: bool = True,
    width: int = 64,
    container: str = "mp4",
) -> bytes:
    path = case.root / "source.mp4"
    command = [
        "ffmpeg",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        f"color=s={width}x48:r={rate}",
    ]
    if audio:
        command += ["-f", "lavfi", "-i", "anullsrc=r=48000", "-c:a", "aac"]
    subprocess.run(
        [
            *command,
            "-c:v",
            "libx264",
            "-threads",
            "1",
            "-frames:v",
            str(frames),
            "-t",
            str(frames / rate),
            "-f",
            container,
            str(path),
        ],
        check=True,
        timeout=15,
    )
    return path.read_bytes()


@pytest.mark.slow
def test_review_mp4_success_leaves_other_queue_entry_alone(case: Case) -> None:
    case.resolve.output = _movie(case, _FRAMES)
    assert case.step()
    assert case.step()
    assert case.status()["status"] == "complete"
    assert case.resolve.events == [
        "mov",
        "read-format",
        "load",
        "read-format",
        "settings",
    ]
    assert case.resolve.rows["someone-else"] == {"JobId": "someone-else"}
    assert not case.resolve.temporary_presets
    assert case.resolve.add_count == 1 and case.resolve.starts == [["ours"]]
    result = case.root / "verifying_mp4/mp4-receipt.json"
    receipt = json.loads(result.read_bytes())
    assert receipt == {
        "filename": "review.mp4",
        "width": 64,
        "height": 48,
        "frameRate": "24",
        "frameCount": 48,
        "audioPresent": True,
        "sizeBytes": len(case.resolve.output),
        "sha256": hashlib.sha256(case.resolve.output).hexdigest(),
        "renderResultSha256": hash_file(case.root / "rendering_mp4/result.json"),
    }


@pytest.mark.parametrize(
    ("refusal", "reason", "queued"),
    [
        ("missing", "missing", 0),
        ("export", "exported", 0),
        ("changed", "fingerprint changed", 0),
        ("load", "did not load", 0),
        ("no-op", "did not select", 0),
        ("clips", "single-clip", 0),
        ("no-proof", "cannot prove the loaded preset fingerprint", 0),
        ("settings", "refused", 0),
        ("folder", "output folder differs", 1),
        ("filename", "not a local MP4 basename", 1),
        ("range", "full verified timeline", 1),
    ],
)
def test_preset_refusals(case: Case, refusal: str, reason: str, queued: int) -> None:
    case.resolve.refusal = refusal
    previous_rows = case.resolve.rows.copy()
    assert not case.step()
    state = case.status()
    assert state["status"] == "waiting"
    assert _PRESET.name in state["lastError"] and reason in state["lastError"]
    assert case.resolve.add_count == queued and not case.resolve.starts
    assert case.resolve.rows == previous_rows


def test_load_refuses_preset_edited_after_export_even_if_edit_is_reverted(
    case: Case, monkeypatch: pytest.MonkeyPatch
) -> None:
    switch = case.resolve.SetCurrentRenderFormatAndCodec
    load = case.resolve.LoadRenderPreset

    def switch_and_edit(format_name: str, codec: str) -> bool:
        case.resolve.saved_preset = b"<EditedPreset />"
        return switch(format_name, codec)

    def load_and_revert(name: str) -> bool:
        loaded = load(name)
        case.resolve.saved_preset = _PRESET_BYTES
        return loaded

    monkeypatch.setattr(case.resolve, "SetCurrentRenderFormatAndCodec", switch_and_edit)
    monkeypatch.setattr(case.resolve, "LoadRenderPreset", load_and_revert)
    assert not case.step()
    state = case.status()
    assert state["status"] == "waiting"
    assert (
        _PRESET.name in state["lastError"]
        and "loaded preset fingerprint" in state["lastError"]
    )
    assert case.resolve.add_count == 0 and not case.resolve.starts
    assert not case.resolve.temporary_presets


def test_refused_job_with_unconfirmed_removal_reports_id_on_resume(case: Case) -> None:
    case.resolve.refusal = "delete"
    assert not case.step()
    state = case.status()
    assert state["status"] == "waiting"
    assert (
        "removal unconfirmed" in state["lastError"] and "'ours'" in state["lastError"]
    )
    assert set(case.resolve.rows) == {"someone-else", "ours"}
    case.store.resume("project", case.job)
    assert not case.step()
    assert "'ours'" in case.status()["lastError"]
    assert case.resolve.add_count == 1 and not case.resolve.starts


@pytest.mark.parametrize("case", [None, "v1"], indirect=True)
def test_missing_or_stale_snapshot_render_pin_refuses_before_resolve_writes(
    case: Case,
) -> None:
    assert not case.step()
    assert "stale/unapproved stage adapter version" in case.status()["lastError"]
    assert (
        not case.resolve.events
        and not case.resolve.starts
        and case.resolve.add_count == 0
    )


def test_resume_reuses_reservation_after_settings_refusal(case: Case) -> None:
    case.resolve.refusal = "settings"
    assert not case.step()
    assert case.status()["status"] == "waiting"
    directory = case.root / "rendering_mp4"
    assert (directory / "intent.json").is_file()
    assert not (directory / "dispatch-started.json").exists()
    assert case.resolve.add_count == 0
    case.resolve.refusal = ""
    case.store.resume("project", case.job)
    case.render_port()
    assert case.step()
    assert (directory / "dispatch-started.json").is_file()
    assert case.resolve.add_count == 1 and case.resolve.starts == [["ours"]]


def test_interrupted_queue_dispatch_cannot_be_retried(
    case: Case, monkeypatch: pytest.MonkeyPatch
) -> None:
    add = case.resolve.AddRenderJob
    directory = case.root / "rendering_mp4"

    def queue_then_lose_response() -> str:
        assert (directory / "dispatch-started.json").is_file()
        add()
        raise OSError("Resolve disconnected before returning the job ID")

    monkeypatch.setattr(case.resolve, "AddRenderJob", queue_then_lose_response)
    assert not case.step()
    assert case.status()["status"] == "waiting"
    assert not (directory / "queued.json").exists()
    monkeypatch.setattr(case.resolve, "AddRenderJob", add)
    case.store.resume("project", case.job)
    assert not case.step()
    assert case.status()["status"] == "waiting"
    assert set(case.resolve.rows) == {"someone-else", "ours"}
    assert case.resolve.add_count == 1 and not case.resolve.starts


@pytest.mark.parametrize(
    "preset",
    [
        replace(_PRESET, local_only=False),
        replace(_PRESET, name="YouTube Review"),
    ],
)
def test_may_upload_refuses_by_name(
    case: Case, preset: review.SavedReviewPreset
) -> None:
    case.render_port(preset)
    assert not case.step()
    message = case.status()["lastError"]
    assert preset.name in message and "may upload" in message
    assert not case.resolve.events and case.resolve.add_count == 0


@pytest.mark.parametrize("refusal", ["bounds", "busy", "old-job"])
def test_refuses_to_start_when_resolve_state_differs(case: Case, refusal: str) -> None:
    case.resolve.refusal = refusal
    assert not case.step()
    assert case.status()["status"] == "waiting"
    assert not case.resolve.starts


def test_timeout_waits_and_resume_can_only_inspect(
    case: Case, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = [0.0]
    monkeypatch.setattr(review, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    status = case.resolve.GetRenderJobStatus

    def late_poll(job_id: str) -> dict[str, str]:
        clock[0] += review._RENDER_LIMIT + 1
        return status(job_id)

    monkeypatch.setattr(case.resolve, "GetRenderJobStatus", late_poll)
    case.resolve.terminal_status = "Rendering"
    assert not case.step()
    assert "timed out" in case.status()["lastError"]
    assert not case.step()
    monkeypatch.setattr(case.resolve, "GetRenderJobStatus", status)
    case.store.resume("project", case.job)
    case.render_port()
    assert not case.step()
    assert case.status()["status"] == "waiting"
    assert case.resolve.add_count == 1 and case.resolve.starts == [["ours"]]


def test_complete_status_after_deadline_requires_reconciliation(
    case: Case, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = [0.0]
    monkeypatch.setattr(review, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    status = case.resolve.GetRenderJobStatus

    def late_complete(job_id: str) -> dict[str, str]:
        clock[0] += review._RENDER_LIMIT + 1
        return status(job_id)

    monkeypatch.setattr(case.resolve, "GetRenderJobStatus", late_complete)
    assert not case.step()
    assert "timed out" in case.status()["lastError"]
    assert not (case.root / "rendering_mp4/result.json").exists()
    monkeypatch.setattr(case.resolve, "GetRenderJobStatus", status)
    case.store.resume("project", case.job)
    assert case.step()
    assert case.resolve.add_count == 1 and case.resolve.starts == [["ours"]]


@pytest.mark.parametrize("method", ["StartRendering", "GetRenderJobStatus"])
def test_stalled_native_call_times_out_while_retaining_resolve_owner(
    case: Case, monkeypatch: pytest.MonkeyPatch, method: str
) -> None:
    entered, unblock, released = Event(), Event(), Event()
    native = getattr(case.resolve, method)

    @contextmanager
    def owner() -> Iterator[None]:
        try:
            yield
        finally:
            released.set()

    def stalled(*args: Any) -> Any:
        entered.set()
        assert unblock.wait(5)
        return native(*args)

    monkeypatch.setattr(review, "_RENDER_LIMIT", 0.5)
    monkeypatch.setattr(case.resolve, method, stalled)
    case.render_port(owner=owner)
    try:
        assert not case.step()
        assert entered.is_set() and not released.is_set()
        state = case.status()
        assert state["status"] == "waiting"
        assert "timed out" in state["lastError"] and "'ours'" in state["lastError"]
    finally:
        unblock.set()
        assert released.wait(5)
    assert not (case.root / "rendering_mp4/result.json").exists()
    assert case.resolve.add_count == 1 and case.resolve.starts == [["ours"]]


@pytest.mark.parametrize("native_status", ["Cancelled", "Failed"])
def test_failed_or_cancelled_render_keeps_timeline_success(
    case: Case, native_status: str
) -> None:
    case.resolve.terminal_status = native_status
    assert not case.step()
    assert case.status()["status"] == "failed"
    assert native_status in case.status()["lastError"]
    case.store.resume("project", case.job)
    assert not case.step()
    assert case.resolve.starts == [["ours"]]


def test_cancelling_before_render_leaves_existing_jobs_alone(case: Case) -> None:
    assert case.store.cancel("project", case.job) == "canceled"
    assert not case.step()
    assert case.status()["status"] == "canceled"
    assert not case.resolve.starts and case.resolve.add_count == 0


def test_cancel_during_render_stops_at_stage_boundary(
    case: Case, monkeypatch: pytest.MonkeyPatch
) -> None:
    start = case.resolve.StartRendering

    def start_and_cancel(jobs: list[str], interactive: bool) -> bool:
        assert case.store.cancel("project", case.job) == "cancel_requested"
        return start(jobs, interactive)

    monkeypatch.setattr(case.resolve, "StartRendering", start_and_cancel)
    assert case.step()
    assert case.status()["status"] == "canceled"
    assert not case.step()
    assert not (case.root / "verifying_mp4/mp4-receipt.json").exists()
    assert case.resolve.starts == [["ours"]]


@pytest.mark.slow
def test_restart_after_render_finishes_before_receipt_repairs_once(case: Case) -> None:
    case.resolve.output = _movie(case, _FRAMES)
    case.resolve.lose_power = True
    with pytest.raises(PowerLoss):
        case.step()
    render = case.root / "rendering_mp4"
    assert (render / "output/review.mp4").is_file()
    assert not (render / "result.json").exists()
    case.clock[0] += 301
    case.store = BuildJobStore(case.store.root, clock=lambda: case.clock[0])
    case.render_port()
    assert case.step()
    assert (render / "result.json").is_file()
    assert case.status()["status"] == "queued"
    assert case.step()
    assert case.status()["status"] == "complete"
    assert case.resolve.add_count == 1 and case.resolve.starts == [["ours"]]


@pytest.mark.slow
@pytest.mark.parametrize(
    ("frames", "rate", "audio", "width"),
    [(47, 24, True, 64), (48, 25, True, 64), (48, 24, False, 64), (48, 24, True, 80)],
)
def test_mp4_with_wrong_frame_count_rate_raster_or_audio_is_not_verified(
    case: Case, frames: int, rate: int, audio: bool, width: int
) -> None:
    case.resolve.output = _movie(case, frames, rate=rate, audio=audio, width=width)
    assert case.step()
    assert not case.step()
    assert case.status()["status"] == "failed"
    assert "differs from the verified timeline" in case.status()["lastError"]
    assert not (case.root / "verifying_mp4/mp4-receipt.json").exists()


@pytest.mark.slow
def test_3gp_with_mp4_filename_cannot_get_an_mp4_receipt(case: Case) -> None:
    case.resolve.output = _movie(case, _FRAMES, container="3gp")
    assert case.step()
    assert not case.step()
    assert case.status()["status"] == "failed"
    assert "supported brand" in case.status()["lastError"]
    assert not (case.root / "verifying_mp4/mp4-receipt.json").exists()


def test_two_files_cannot_recover_as_completed(case: Case) -> None:
    case.resolve.refusal = "extra-file"
    assert not case.step()
    case.store.resume("project", case.job)
    assert not case.step()
    assert case.status()["status"] == "waiting"
    assert case.resolve.starts == [["ours"]]
