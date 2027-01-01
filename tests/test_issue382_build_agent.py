"""#382: fake server and fake #157 stages, never real Resolve or providers."""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass, field
from email.message import Message
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from threading import Thread
from time import sleep
from typing import Any, cast
from urllib.request import Request
from urllib.response import addinfourl

import pytest
from vera_timeline_agent.build_agent_service import (
    AgentCredentials,
    AgentTransportRefusal,
    LocalBuildAgentService,
    LoopbackBuildTransport,
)
from vera_timeline_agent.build_composition import (
    EffectState,
    FrozenBuildSnapshot,
    Inspection,
    StageEvidence,
)
from vera_timeline_agent.build_jobs import (
    CORE_STAGES,
    BuildJobError,
    BuildStageProblem,
    StageContext,
    StagePending,
    publish_immutable_output,
)
from vera_timeline_agent.build_problems import BuildProblemCode
from vera_timeline_agent.build_submission_inputs import (
    DEFAULT_IMAGE_BACKGROUND,
    DEFAULT_PRESENTER_FRAMING,
    AcceptedSourceFile,
    FrozenInputRefusal,
    checked_compiler_dependencies,
    video_format_timeline,
)
from vera_timeline_agent.update_plan_job import UpdateBaselines, UpdatePlanJob
from vera_timeline_agent.v2_package import _compiler_hash
from vera_timeline_agent.wall_countdown import countdown_digest

PROJECT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
JOB = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
TARGET = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
SNAPSHOT = "sha256:" + "f" * 64
FIXTURE = Path(__file__).parent / "data/authoring_v2/compiler-dependencies-v2.json"


def digest(raw: str) -> str:
    return "sha256:" + hashlib.sha256(raw.encode()).hexdigest()


def manifest(mode: str = "free") -> dict[str, Any]:
    document_data = {"projectId": PROJECT, "id": JOB}
    document = json.dumps(
        {**document_data, "liveContentHash": _compiler_hash(document_data)}
    )
    settings = json.dumps({"projectId": PROJECT, "profile": "synthetic"})
    return {
        "projectId": PROJECT,
        "jobId": JOB,
        "targetId": TARGET,
        "snapshotDigest": SNAPSHOT,
        "documentJson": document,
        "documentDigest": digest(document),
        "documentRevision": 2,
        "settingsJson": settings,
        "settingsDigest": digest(settings),
        "settingsRevision": 1,
        "selectedSources": [],
        "buildClass": "preview",
        "mode": mode,
    }


def complete_dependencies(value: dict[str, Any]) -> dict[str, Any]:
    """An explicit complete synthetic fixture, not a production default."""
    result = cast(dict[str, Any], json.loads(FIXTURE.read_text()))
    result["build"]["buildId"] = value["jobId"]
    result["build"]["buildClass"] = value["buildClass"]
    result["document"].update(
        {
            "documentId": json.loads(value["documentJson"])["id"],
            "projectId": value["projectId"],
            "revision": value["documentRevision"],
            "contentHash": json.loads(value["documentJson"])["liveContentHash"],
            "settingsHash": value["settingsDigest"],
        }
    )
    result["authoringDefaults"]["settingsHash"] = value["settingsDigest"]
    result["occurrenceResolutions"] = []
    result["preparedMedia"] = []
    result["timeline"]["frameRate"] = {"numerator": 24000, "denominator": 1001}
    return result


def test_exact_video_format_mapping() -> None:
    rows = json.loads((Path(__file__).parent / "data/video-formats.json").read_text())
    assert len(rows) == 8
    assert {
        (row["format"]["frameRate"], row["format"]["resolution"]) for row in rows
    } == {
        (rate, size)
        for rate in ("23.976", "25", "29.97", "30")
        for size in ("1920x1080", "3840x2160")
    }
    for row in rows:
        assert row["format"]["audioSampleRateHz"] == 48000
        assert video_format_timeline(row["format"]) == row["timeline"]


@dataclass
class FakeInputAuthority:
    transport: FakeTransport
    dependencies: dict[str, Any] | None = None
    accepted: dict[str, AcceptedSourceFile] = field(default_factory=dict)

    def accepted_source(
        self, project_id: str, source_id: str, revision: str
    ) -> AcceptedSourceFile | None:
        return self.accepted.get(source_id)

    def frozen_dependencies(
        self, project_id: str, job_id: str
    ) -> dict[str, Any] | None:
        return (
            self.dependencies
            if self.dependencies is not None
            else complete_dependencies(self.transport.data)
        )


@dataclass
class FakeTransport:
    data: dict[str, Any] = field(default_factory=manifest)
    reports: list[tuple[str, str, str | None, str | None]] = field(default_factory=list)
    partial_names: list[str] = field(default_factory=list)
    inspections: list[tuple[str, str]] = field(default_factory=list)
    bar_reports: list[dict[str, Any]] = field(default_factory=list)
    transport_order: list[str] = field(default_factory=list)
    fail_bar_report: bool = False
    claims: int = 0
    reads: int = 0
    fail_on_read: int = -1

    def poll(self) -> list[str]:
        return [JOB]

    def claim(self, job_id: str) -> tuple[int, str]:
        assert job_id == JOB
        self.claims += 1
        return 1, SNAPSHOT

    def frozen(self, job_id: str, epoch: int) -> dict[str, Any]:
        assert (job_id, epoch) == (JOB, 1)
        self.reads += 1
        if self.reads == self.fail_on_read:
            raise AgentTransportRefusal("revoked lease")
        return dict(self.data)

    def progress(
        self,
        job_id: str,
        epoch: int,
        stage: str,
        status: str,
        receipt_digest: str | None,
        reason: str | None,
        *,
        partial_project_name: str | None = None,
    ) -> None:
        assert (job_id, epoch) == (JOB, 1)
        self.reports.append((stage, status, receipt_digest, reason))
        if partial_project_name is not None:
            self.partial_names.append(partial_project_name)

    def bar_results(self, job_id: str, epoch: int, report: dict[str, Any]) -> None:
        assert (job_id, epoch) == (JOB, 1)
        self.transport_order.append("bar-results")
        if self.fail_bar_report:
            raise AgentTransportRefusal("synthetic transport interruption")
        self.bar_reports.append(report)

    def inspect(self, job_id: str, epoch: int, stage: str, digest: str) -> None:
        assert (job_id, epoch) == (self.data["jobId"], 1)
        self.inspections.append((stage, digest))
        self.transport_order.append("inspect")


@dataclass
class FakePort:
    calls: int = 0
    uncertain: bool = False

    def _effect(self, context: StageContext, snapshot: FrozenBuildSnapshot) -> Path:
        return (
            snapshot.write_root / context.job_id / context.stage / "synthetic-only.txt"
        )

    def inspect(
        self, context: StageContext, snapshot: FrozenBuildSnapshot
    ) -> Inspection:
        if self.uncertain:
            return Inspection(
                EffectState.UNCERTAIN, reason="synthetic uncertain result"
            )
        path = self._effect(context, snapshot)
        if not path.exists():
            return Inspection(EffectState.ABSENT)
        if path.read_bytes() != context.stage_key.encode():
            return Inspection(EffectState.UNCERTAIN, reason="synthetic mismatch")
        return Inspection(
            EffectState.VERIFIED,
            StageEvidence(
                adapter_id="synthetic",
                adapter_version="v1",
                inputs={"document": snapshot.file("document")},
                outputs={"synthetic": path},
            ),
        )

    def execute(self, context: StageContext, snapshot: FrozenBuildSnapshot) -> None:
        self.calls += 1
        publish_immutable_output(
            self._effect(context, snapshot), context.stage_key.encode()
        )


def service(
    tmp_path: Path,
    transport: FakeTransport,
    port: FakePort | None = None,
    *,
    input_authority: FakeInputAuthority | None = None,
    accepted_source_roots: tuple[Path, ...] = (),
) -> LocalBuildAgentService:
    ports = {stage: port for stage in CORE_STAGES} if port else {}
    return LocalBuildAgentService(
        tmp_path / "private",
        PROJECT,
        transport,
        ports,
        {"synthetic": "v1"} if port else {},
        input_authority=input_authority or FakeInputAuthority(transport),
        accepted_source_roots=accepted_source_roots,
    )


def test_one_local_stage_is_durable_on_restart_without_duplicate_effect(
    tmp_path: Path,
) -> None:
    transport, port = FakeTransport(), FakePort()
    first = service(tmp_path, transport, port)
    assert first.run_one(JOB) == "queued"
    assert port.calls == 1
    assert transport.reports[0] == (CORE_STAGES[0], "running", None, None)
    assert transport.reports[1][0:2] == (CORE_STAGES[0], "running")
    assert transport.reports[1][2] is not None
    assert transport.reports[1][2].startswith("sha256:")
    restarted = service(tmp_path, transport, port)
    assert restarted.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT) == "queued"
    assert port.calls == 2  # next stage, no replay of the first stage
    assert restarted.store.status(PROJECT, _job(restarted))["status"] == "queued"
    assert transport.claims == 1


@pytest.mark.parametrize("unqualified", [False, True])
def test_video_format_refused_before_local_effect(
    tmp_path: Path, unqualified: bool
) -> None:
    transport, port = FakeTransport(), FakePort()
    if unqualified:
        settings = json.loads(transport.data["settingsJson"])
        settings["videoFormat"] = {
            "frameRate": "25",
            "resolution": "1920x1080",
            "audioSampleRateHz": 48000,
        }
        transport.data["settingsJson"] = json.dumps(settings)
        transport.data["settingsDigest"] = digest(transport.data["settingsJson"])
    deps = complete_dependencies(transport.data)
    deps["timeline"]["frameRate"] = {"numerator": 25, "denominator": 1}
    agent = service(
        tmp_path,
        transport,
        port,
        input_authority=FakeInputAuthority(transport, deps),
    )
    with pytest.raises(
        AgentTransportRefusal, match="trusted frozen build inputs unavailable"
    ):
        agent.run_one(JOB)
    assert port.calls == 0
    assert not (agent.root / "inputs" / JOB).exists()
    assert transport.reports == []


def _job(agent: LocalBuildAgentService) -> str:
    # The local job ID is durable and distinct from the server submission UUID.
    with agent.store._connection() as conn:
        return str(conn.execute("SELECT id FROM jobs").fetchone()[0])


def test_uncertain_port_retains_waiting_with_no_effect_or_native_success(
    tmp_path: Path,
) -> None:
    transport, port = FakeTransport(), FakePort(uncertain=True)
    agent = service(tmp_path, transport, port)
    assert agent.run_one(JOB) == "waiting"
    assert port.calls == 0
    assert agent.store.status(PROJECT, _job(agent))["status"] == "waiting"
    assert transport.reports[-1] == (
        CORE_STAGES[0],
        "waiting_reconcile",
        None,
        "local_stage_unverified",
    )
    assert agent.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT) == "waiting"
    assert port.calls == 0


@pytest.mark.parametrize("code", list(BuildProblemCode))
def test_build_problem_survives_restart_and_only_reports_public_fields(
    tmp_path: Path, code: BuildProblemCode
) -> None:
    name = (
        f"VERA Delivery {JOB} abcde1234567"
        if code == BuildProblemCode.STOPPED_PARTWAY
        else None
    )

    class InterruptedReport(FakeTransport):
        def progress(
            self,
            job_id: str,
            epoch: int,
            stage: str,
            status: str,
            receipt_digest: str | None,
            reason: str | None,
            *,
            partial_project_name: str | None = None,
        ) -> None:
            if reason is not None:
                raise AgentTransportRefusal("lost report before delivery")
            super().progress(
                job_id,
                epoch,
                stage,
                status,
                receipt_digest,
                reason,
                partial_project_name=partial_project_name,
            )

    class RefusingPort(FakePort):
        def execute(self, context: StageContext, snapshot: FrozenBuildSnapshot) -> None:
            self.calls += 1
            raise BuildStageProblem(
                code, "/private/path and raw error", partial_project_name=name
            )

    port = RefusingPort()
    with pytest.raises(AgentTransportRefusal, match="lost report"):
        service(tmp_path, InterruptedReport(), port).run_one(JOB)
    # A restarted agent cannot fetch the manifest after the server lease has
    # expired. The saved diagnosis still travels against its original epoch.
    transport = FakeTransport(fail_on_read=1)
    restarted = service(tmp_path, transport, port)
    assert restarted.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT) == "waiting"
    assert transport.reads == 0
    assert transport.reports == [(CORE_STAGES[0], "waiting_reconcile", None, code)]
    assert transport.partial_names == ([] if name is None else [name])
    assert transport.inspections == []
    assert port.calls == 1
    with pytest.raises(BuildJobError, match="requires a new request"):
        restarted.store.resume(PROJECT, _job(restarted))


def test_unverified_stage_uses_positional_progress(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class BrokenPort(FakePort):
        def execute(self, context: StageContext, snapshot: FrozenBuildSnapshot) -> None:
            raise RuntimeError("/private/local path")

    transport = FakeTransport()
    report = transport.progress

    def positional_progress(
        job_id: str,
        epoch: int,
        stage: str,
        status: str,
        receipt: str | None,
        reason: str | None,
        /,
    ) -> None:
        report(job_id, epoch, stage, status, receipt, reason)

    monkeypatch.setattr(transport, "progress", positional_progress)
    assert service(tmp_path, transport, BrokenPort()).run_one(JOB) == "failed"
    assert transport.reports[-1] == (
        CORE_STAGES[0],
        "failed",
        None,
        "local_stage_unverified",
    )


def test_live_stage_can_report_an_interruption_on_read_only_reattachment(
    tmp_path: Path,
) -> None:
    class LiveThenInterrupted(FakePort):
        def execute(self, context: StageContext, snapshot: FrozenBuildSnapshot) -> None:
            self.calls += 1
            publish_immutable_output(self._effect(context, snapshot), b"one-use intent")
            raise StagePending("worker still owns the request")

        def inspect(
            self, context: StageContext, snapshot: FrozenBuildSnapshot
        ) -> Inspection:
            if self._effect(context, snapshot).is_file():
                raise BuildStageProblem(
                    BuildProblemCode.BUILD_INTERRUPTED, "no saved result"
                )
            return Inspection(EffectState.ABSENT)

    port, transport = LiveThenInterrupted(), FakeTransport()
    assert service(tmp_path, transport, port).run_one(JOB) == "queued"
    assert transport.reports == [(CORE_STAGES[0], "running", None, None)]
    resumed = service(tmp_path, transport, port)
    assert resumed.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT) == "waiting"
    assert transport.reports[-1] == (
        CORE_STAGES[0],
        "waiting_reconcile",
        None,
        "build_interrupted",
    )
    assert port.calls == 1
    assert transport.inspections == []


def test_no_adapter_or_studio_never_run_native_or_provider(tmp_path: Path) -> None:
    transport = FakeTransport()
    agent = service(tmp_path, transport)
    assert agent.run_one(JOB) == "needs_action"
    assert transport.reports == [
        ("transport", "needs_action", None, "native_or_adapter_authorization_required")
    ]
    transport.data = manifest("studio")
    port = FakePort()
    with_port = service(tmp_path, transport, port)
    assert (
        with_port.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)
        == "needs_action"
    )
    assert port.calls == 0


@pytest.mark.parametrize(
    "fault", ["document", "settings", "digest", "project", "pins", "claim"]
)
def test_corrupt_or_unapproved_manifest_refused_before_any_effect(
    tmp_path: Path, fault: str
) -> None:
    transport, port = FakeTransport(), FakePort()
    if fault == "document":
        transport.data["documentJson"] += " "
    elif fault == "settings":
        transport.data["settingsJson"] += " "
    elif fault == "digest":
        transport.data["snapshotDigest"] = digest("altered")
    elif fault == "project":
        transport.data["projectId"] = TARGET
    elif fault == "pins":
        transport.data["selectedSources"] = [{"sourceId": TARGET}]
    else:
        transport.data["targetId"] = "not-a-uuid"
    with pytest.raises(AgentTransportRefusal):
        service(tmp_path, transport, port).run_one(JOB)
    assert port.calls == 0
    assert transport.reports == []


def test_expired_or_revoked_remote_lease_fails_closed_on_restart(
    tmp_path: Path,
) -> None:
    transport, port = FakeTransport(fail_on_read=2), FakePort()
    with pytest.raises(AgentTransportRefusal):
        service(tmp_path, transport, port).run_one(JOB)
    assert port.calls == 0
    assert transport.reports == []


def test_private_paths_and_credential_shape(tmp_path: Path) -> None:
    token = "sttag_" + "A" * 43
    credential = AgentCredentials(PROJECT, token)
    assert token not in repr(credential)
    for url in (
        "http://localhost:4000",
        "https://127.0.0.1:4000",
        "http://127.0.0.2:4000",
        "http://127.0.0.1:4000/path",
        "http://127.0.0.1:4000@attacker.test:4000",
        "http://127.0.0.1:80",
    ):
        with pytest.raises(AgentTransportRefusal):
            LoopbackBuildTransport(url, credential)
    assert LoopbackBuildTransport("http://127.0.0.1:4500", credential).poll is not None
    directory = tmp_path / "private"
    directory.mkdir(mode=0o755)
    os.chmod(directory, 0o755)
    with pytest.raises(AgentTransportRefusal):
        service(tmp_path, FakeTransport())
    directory.chmod(0o700)
    link = tmp_path / "linked"
    link.symlink_to(directory, target_is_directory=True)
    with pytest.raises(AgentTransportRefusal):
        LocalBuildAgentService(link, PROJECT, FakeTransport())


def test_mismatched_restart_receipt_does_not_claim_or_mutate(tmp_path: Path) -> None:
    transport, port = FakeTransport(), FakePort()
    with pytest.raises(AgentTransportRefusal):
        service(tmp_path, transport, port).run_one(
            JOB, resumed_epoch=1, resumed_digest=digest("different")
        )
    assert port.calls == 0
    assert transport.claims == 0


def test_missing_compiler_metadata_cannot_fall_back_to_placeholder(
    tmp_path: Path,
) -> None:
    transport, port = FakeTransport(), FakePort()
    agent = LocalBuildAgentService(
        tmp_path / "private",
        PROJECT,
        transport,
        {stage: port for stage in CORE_STAGES},
        {"synthetic": "v1"},
    )
    with pytest.raises(AgentTransportRefusal, match="trusted compiler metadata"):
        agent.run_one(JOB)
    assert port.calls == 0


def test_project_settings_defaults_parity() -> None:
    fixture = json.loads(
        (Path(__file__).parent / "data/project-settings-defaults.json").read_text()
    )
    assert fixture["imageBackground"] == DEFAULT_IMAGE_BACKGROUND
    assert fixture["framingProfile"] == DEFAULT_PRESENTER_FRAMING


@pytest.mark.parametrize("stored", [False, True])
def test_frozen_settings_own_compiler_background_and_framing(stored: bool) -> None:
    value = manifest()
    settings: dict[str, Any] = {
        "projectId": PROJECT,
        "schemaVersion": "authoring-project-settings/v2"
        if stored
        else "authoring-project-settings/v1",
        "presenterStill": {"contentHash": digest("presenter")},
    }
    profile = {
        "stillContentHash": digest("presenter"),
        "wide": {"zoomPercent": 125, "centerX": 0.3, "centerY": 0.4},
        "tight": {"zoomPercent": 250, "centerX": 0.7, "centerY": 0.6},
    }
    background = {"mode": "solid", "color": "#336699"}
    if stored:
        settings.update(imageBackground=background, framingProfile=profile)
    value["settingsJson"] = json.dumps(settings)
    value["settingsDigest"] = digest(value["settingsJson"])
    raw = complete_dependencies(value)
    raw["authoringDefaults"].update(
        imageBackground={"mode": "blurred_copy"},
        presenterFraming={**profile, "stillContentHash": digest("other")},
    )
    before = json.dumps(raw)
    projected = json.loads(checked_compiler_dependencies(raw, value, {}))
    defaults = projected["authoringDefaults"]
    assert defaults["imageBackground"] == (
        background if stored else DEFAULT_IMAGE_BACKGROUND
    )
    assert defaults["presenterFraming"] == (
        profile if stored else DEFAULT_PRESENTER_FRAMING
    )
    assert defaults["settingsHash"] == value["settingsDigest"]
    assert json.dumps(raw) == before
    raw["authoringDefaults"]["settingsHash"] = digest("other-settings")
    with pytest.raises(FrozenInputRefusal, match="differs from frozen submission"):
        checked_compiler_dependencies(raw, value, {})


def test_invalid_frozen_framing_refused_after_overlay() -> None:
    value = manifest()
    settings = json.loads(value["settingsJson"])
    settings["framingProfile"] = {
        **DEFAULT_PRESENTER_FRAMING,
        "wide": {"zoomPercent": 99, "centerX": 0.5, "centerY": 0.5},
    }
    value["settingsJson"] = json.dumps(settings)
    value["settingsDigest"] = digest(value["settingsJson"])
    with pytest.raises(FrozenInputRefusal, match="invalid frozen compiler defaults"):
        checked_compiler_dependencies(complete_dependencies(value), value, {})


class FakeVerifiedBarPort(FakePort):
    """Fixture receipt uses the real stage composition; package loader is injected."""

    def inspect(
        self, context: StageContext, snapshot: FrozenBuildSnapshot
    ) -> Inspection:
        root = snapshot.write_root / context.job_id
        attestation = root / "v2-attestation.json"
        if not attestation.exists():
            return Inspection(EffectState.ABSENT)
        return Inspection(
            EffectState.VERIFIED,
            StageEvidence(
                adapter_id="v2-attestation",
                adapter_version="vera-injected-delivery-attestation/v2",
                inputs={
                    "packageVerification": root
                    / "package"
                    / "Builds"
                    / JOB
                    / "package-verification.json"
                },
                outputs={"attestation": attestation},
                attestation=attestation,
            ),
        )

    def execute(self, context: StageContext, snapshot: FrozenBuildSnapshot) -> None:
        self.calls += 1
        root = snapshot.write_root / context.job_id
        build = root / "package" / "Builds" / JOB
        build.mkdir(parents=True)
        (build / "package-verification.json").write_text("{}")
        (root / "v2-attestation.json").write_text("{}")
        (build / "encoded-bars.json").write_text(json.dumps(BAR_EVIDENCE))


BAR_EVIDENCE: dict[str, Any] = {
    "schemaVersion": "encoded-bars-evidence/v1",
    "buildId": JOB,
    "manifestId": TARGET,
    "events": [
        {
            "eventId": "11111111-1111-4111-8111-111111111111",
            "sourceId": TARGET,
            "decision": {"decision": "apply", "zoom": 1.2},
        },
        {
            "eventId": "22222222-2222-4222-8222-222222222222",
            "sourceId": TARGET,
            "decision": {"decision": "skip", "reason": "insufficient_evidence"},
        },
        {
            "eventId": "33333333-3333-4333-8333-333333333333",
            "sourceId": TARGET,
            "decision": {"decision": "skip", "reason": "analysis_failed"},
        },
    ],
}


@pytest.mark.parametrize("enabled", [False, True])
def test_bar_results_report_before_free_terminal_inspection(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, enabled: bool
) -> None:
    from vera_timeline_agent import build_agent_service as agent_module
    from vera_timeline_agent.workflow_v2 import VerifiedPackageV2

    transport, port = FakeTransport(), FakePort()
    settings = json.loads(transport.data["settingsJson"])
    settings["hideEncodedBars"] = enabled
    transport.data["settingsJson"] = json.dumps(settings)
    transport.data["settingsDigest"] = digest(transport.data["settingsJson"])
    bar_port = FakeVerifiedBarPort()

    def build_service() -> LocalBuildAgentService:
        agent = service(tmp_path, transport, port)
        agent.ports["verifying_import_package"] = bar_port
        agent.adapter_versions["v2-attestation"] = (
            "vera-injected-delivery-attestation/v2"
        )
        return agent

    def load(path: Path, expected: str) -> VerifiedPackageV2:
        assert hashlib.sha256(path.read_bytes()).hexdigest() == expected
        root = path.parent / "package"
        # A fake independent package loader returns the immutable expected digest,
        # not a fresh digest of potentially changed evidence.
        return VerifiedPackageV2(
            root,
            {"id": TARGET},
            {},
            {
                "buildId": JOB,
                "files": {
                    "encoded-bars.json": hashlib.sha256(
                        json.dumps(BAR_EVIDENCE).encode()
                    ).hexdigest()
                },
            },
        )

    monkeypatch.setattr(agent_module, "load_verified_package_v2", load)
    agent = build_service()
    agent.run_one(JOB)
    for _ in CORE_STAGES[1:-1]:
        agent.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)
    transport.fail_bar_report = enabled
    result = agent.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)
    if not enabled:
        assert result == "ready_to_import"
        assert transport.transport_order == ["inspect"]
        assert transport.bar_reports == []
        return
    assert result == "needs_action"
    assert bar_port.calls == 1
    assert transport.inspections == []
    # A completed local stage cannot silently advance or re-execute. The report
    # must be reconstructed from its retained, still-verified receipt.
    path = (
        agent.root
        / "outputs"
        / _job(agent)
        / "package"
        / "Builds"
        / JOB
        / "encoded-bars.json"
    )
    original = path.read_bytes()
    path.unlink()
    transport.fail_bar_report = False
    restarted = build_service()
    assert (
        restarted.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)
        == "needs_action"
    )
    assert transport.inspections == []
    # A syntactically valid but changed report is not the attested evidence.
    changed = json.loads(original)
    changed["events"][0]["decision"]["zoom"] = 1.3
    path.write_text(json.dumps(changed))
    assert (
        restarted.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)
        == "needs_action"
    )
    assert transport.inspections == []
    path.write_bytes(original)
    assert (
        restarted.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)
        == "ready_to_import"
    )
    assert bar_port.calls == 1
    assert transport.transport_order == ["bar-results", "bar-results", "inspect"]
    assert transport.bar_reports == [
        {
            "changed": [
                {
                    "eventId": BAR_EVIDENCE["events"][0]["eventId"],
                    "sourceId": TARGET,
                    "zoom": 1.2,
                }
            ],
            "skipped": [
                {
                    "eventId": BAR_EVIDENCE["events"][1]["eventId"],
                    "sourceId": TARGET,
                    "reason": "insufficient_evidence",
                },
                {
                    "eventId": BAR_EVIDENCE["events"][2]["eventId"],
                    "sourceId": TARGET,
                    "reason": "analysis_failed",
                },
            ],
        }
    ]
    assert (
        restarted.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)
        == "ready_to_import"
    )
    assert len(transport.bar_reports) == 1


def test_loopback_progress_only_sends_the_generated_partial_project_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    transport = LoopbackBuildTransport(
        "http://127.0.0.1:4500", AgentCredentials(PROJECT, "sttag_" + "A" * 43, 1)
    )
    reports: list[dict[str, object]] = []
    monkeypatch.setattr(
        transport, "_call", lambda _method, _route, payload: reports.append(payload)
    )
    args = (JOB, 1, "building_resolve_timeline", "waiting_reconcile", None)
    with pytest.raises(AgentTransportRefusal, match="invalid partial project name"):
        transport.progress(
            *args, "stopped_partway", partial_project_name="/private/error"
        )
    assert reports == []
    name = f"VERA Delivery {JOB} abcdef123456"
    transport.progress(*args, "stopped_partway", partial_project_name=name)
    assert reports == [
        {
            "status": "waiting_reconcile",
            "stageKey": "building_resolve_timeline",
            "receiptDigest": None,
            "reasonCode": "stopped_partway",
            "partialProjectName": name,
        }
    ]


def test_loopback_bar_results_uses_scoped_route(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    transport = LoopbackBuildTransport(
        "http://127.0.0.1:4500", AgentCredentials(PROJECT, "sttag_" + "A" * 43, 1)
    )
    calls: list[Any] = []

    def call(method: str, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        calls.append((method, path, payload))
        return {"recorded": True}

    monkeypatch.setattr(transport, "_call", call)
    report: dict[str, Any] = {"changed": [], "skipped": []}
    transport.bar_results(JOB, 1, report)
    assert calls == [
        (
            "POST",
            f"/v1/agent/projects/{PROJECT}/jobs/{JOB}/leases/1/bar-results",
            report,
        )
    ]


@pytest.mark.slow
@pytest.mark.parametrize(
    "first_response", [503, 200], ids=["unavailable", "short-body"]
)
def test_loopback_retries_one_slow_large_frozen_page(first_response: int) -> None:
    lease = f"/v1/agent/projects/{PROJECT}/jobs/{JOB}/leases/1"
    page_route = f"{lease}/page-inputs/{TARGET}"
    page = {
        "snapshotDigest": SNAPSHOT,
        "pageInputs": {"handoff": {"captures": ["x" * (2_200_000)]}},
    }
    frozen = manifest()
    calls: list[str] = []

    class Handler(BaseHTTPRequestHandler):
        def reply(
            self, status: int, value: dict[str, Any], *, truncate: bool = False
        ) -> None:
            raw = json.dumps(value).encode()
            self.send_response(status)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw[: len(raw) // 2] if truncate else raw)

        def do_POST(self) -> None:
            calls.append(self.path)
            self.rfile.read(int(self.headers["Content-Length"]))
            self.reply(202, {"eventId": "renewed"})

        def do_GET(self) -> None:
            calls.append(self.path)
            if self.path == f"{lease}/frozen":
                self.reply(200, frozen)
            elif self.path == page_route and calls.count(page_route) == 2:
                if first_response == 503:
                    sleep(8.3)
                self.reply(200, page)
            elif self.path == page_route and first_response == 200:
                self.reply(200, page, truncate=True)
            else:
                self.reply(503, {})

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            transport = LoopbackBuildTransport(
                f"http://127.0.0.1:{server.server_port}",
                AgentCredentials(PROJECT, "sttag_" + "A" * 43),
            )
            assert transport.frozen(JOB, 1) == frozen
            assert transport.frozen_page_inputs(JOB, 1, TARGET) == page
            assert transport.frozen(JOB, 1) == frozen
        finally:
            server.shutdown()
            thread.join(timeout=5)
    assert calls == [
        f"{lease}/frozen",
        f"{lease}/progress",
        page_route,
        f"{lease}/progress",
        page_route,
        f"{lease}/frozen",
    ]


@pytest.mark.parametrize("corrupt", [False, True])
def test_agent_downloads_only_verified_countdown_bytes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, corrupt: bool
) -> None:
    transport, port = FakeTransport(), FakePort()
    document = json.loads(transport.data["documentJson"])
    document.pop("liveContentHash")
    document["activeDraft"] = {
        "blocks": [{"type": "visual_only", "payload": {"pictureKind": "wall_of_text"}}]
    }
    document["liveContentHash"] = _compiler_hash(document)
    filename = "0000000000000001.png"
    frame = b"synthetic frame bytes"
    descriptor = {"assetId": TARGET, "frameCount": 1, "width": 16, "height": 9}
    sequence = json.dumps(
        {
            **descriptor,
            "projectId": PROJECT,
            "frames": [
                {
                    "file": filename,
                    "length": len(frame),
                    "hash": countdown_digest(frame),
                }
            ],
        }
    ).encode()
    document_json = json.dumps(document)
    settings_json = json.dumps(
        {
            **json.loads(transport.data["settingsJson"]),
            "wallOfTextCountdown": {
                **descriptor,
                "contentHash": countdown_digest(sequence),
            },
        }
    )
    transport.data.update(
        documentJson=document_json,
        documentDigest=digest(document_json),
        settingsJson=settings_json,
        settingsDigest=digest(settings_json),
    )

    origin = "http://127.0.0.1:4500"
    token = "sttag_" + "A" * 43
    loopback = LoopbackBuildTransport(origin, AgentCredentials(PROJECT, token, 3))
    calls: list[str] = []

    def open_bytes(request: Request, *, timeout: float) -> addinfourl:
        assert timeout == 8
        assert request.get_method() == "GET"
        assert request.get_header("Authorization") == f"Bearer {token}"
        assert request.get_header("X-agent-credential-version") == "3"
        calls.append(request.full_url)
        first = len(calls) == 1
        headers = Message()
        headers["Cache-Control"] = "no-store"
        headers["Content-Type"] = "application/json" if first else "image/png"
        supplied = sequence if first else (b"X" + frame[1:] if corrupt else frame)
        return addinfourl(BytesIO(supplied), headers, request.full_url, 200)

    monkeypatch.setattr(loopback._opener, "open", open_bytes)
    monkeypatch.setattr(
        transport, "countdown_bytes", loopback.countdown_bytes, raising=False
    )
    agent = service(tmp_path, transport, port)
    inputs = agent.root / "inputs" / JOB
    downloaded = inputs / f"countdown-{filename}"
    if corrupt:
        with pytest.raises(
            AgentTransportRefusal, match="could not be retrieved and verified"
        ):
            agent.run_one(JOB)
        assert transport.reports[-1] == (
            "transport",
            "needs_action",
            None,
            "countdown_unavailable",
        )
        assert not downloaded.exists()
        assert port.calls == 0
    else:
        assert agent.run_one(JOB) == "queued"
        assert downloaded.read_bytes() == frame
        assert port.calls == 1
    assert (inputs / "countdown-manifest.json").read_bytes() == sequence
    root = f"{origin}/v1/agent/projects/{PROJECT}/jobs/{JOB}/leases/1/countdown"
    assert calls == [f"{root}/0", f"{root}/1"]


def test_update_plan_transport_fetches_a_frozen_countdown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    transport = LoopbackBuildTransport(
        "http://127.0.0.1:4500", AgentCredentials(PROJECT, "sttag_" + "A" * 43)
    )
    frozen = {**manifest("studio"), "jobKind": "update_plan"}
    payloads = {
        "frozen": ("application/json", json.dumps(frozen).encode()),
        "countdown/0": ("application/json", b'{"frames":[]}'),
        "countdown/1": ("image/png", b"synthetic frame"),
    }
    lease = f"http://127.0.0.1:4500/v1/agent/projects/{PROJECT}/jobs/{JOB}/leases/1/"

    def open_response(request: Request, *, timeout: float) -> addinfourl:
        assert timeout > 0 and request.full_url.startswith(lease)
        media_type, body = payloads[request.full_url.removeprefix(lease)]
        headers = Message()
        headers["Cache-Control"] = "no-store"
        headers["Content-Type"] = media_type
        status = 200 if request.get_header("X-agent-update-plan") == "v1" else 409
        return addinfourl(BytesIO(body), headers, request.full_url, status)

    monkeypatch.setattr(transport._opener, "open", open_response)
    assert transport.frozen(JOB, 1) == frozen
    assert transport.countdown_bytes(JOB, 1, 0, 1024) == payloads["countdown/0"][1]
    assert transport.countdown_bytes(JOB, 1, 1, 1024) == payloads["countdown/1"][1]


def test_agent_refreshes_no_earlier_build_after_restart(tmp_path: Path) -> None:
    class Transport(FakeTransport):
        observation: dict[str, Any] | None = None
        report: dict[str, Any] | None = None

        def observe_update_plan_target(self, observation: dict[str, Any]) -> None:
            self.observation = observation

        def report_update_plan(
            self, job_id: str, epoch: int, report: dict[str, Any]
        ) -> None:
            assert (job_id, epoch) == (JOB, 1)
            self.report = report

    transport = Transport({**manifest("studio"), "jobKind": "update_plan"})

    def agent() -> LocalBuildAgentService:
        def resolve() -> Any:
            pytest.fail("no baseline means no Resolve read")

        return LocalBuildAgentService(
            tmp_path / "agent",
            PROJECT,
            transport,
            update_plans=UpdatePlanJob(
                UpdateBaselines(tmp_path / "baselines"), resolve_factory=resolve
            ),
        )

    assert agent().run_one(JOB) == "refused"
    assert transport.report == {
        "baseline": None,
        "timelineDigest": None,
        "refusal": "no_earlier_build",
        "rows": [],
    }
    assert transport.observation == {
        "documentId": JOB,
        "baseline": None,
        "timelineDigest": None,
    }

    transport.observation = None  # The next poll must send a new observation.
    assert agent().poll() == [JOB]
    assert transport.observation == {
        "documentId": JOB,
        "baseline": None,
        "timelineDigest": None,
    }


def visual_only_submission(
    tmp_path: Path,
) -> tuple[dict[str, Any], dict[str, Any], AcceptedSourceFile]:
    from fractions import Fraction

    from PIL import Image
    from test_issue603_still_preparation import _descriptor
    from vera_timeline_agent.local_media_import import FFmpegDecoder

    fixture = json.loads(
        (
            FIXTURE.parent
            / "issue_173/compiler"
            / "visual-only-image-still-ntsc-default.input.golden.json"
        ).read_bytes()
    )
    document, deps = fixture["document"], fixture["dependencies"]
    document["projectId"] = PROJECT
    del document["liveContentHash"]
    document["liveContentHash"] = _compiler_hash(document)
    script = json.dumps(document)
    frozen = manifest("studio")
    frozen.update(documentJson=script, documentDigest=digest(script))
    deps["build"].update(buildId=JOB, buildClass="preview")
    deps["document"].update(
        projectId=PROJECT,
        revision=frozen["documentRevision"],
        settingsHash=frozen["settingsDigest"],
        contentHash=document["liveContentHash"],
    )
    deps["authoringDefaults"]["settingsHash"] = frozen["settingsDigest"]
    deps["preparedMedia"] = []
    source = tmp_path / "synthetic.png"
    Image.new("RGB", (32, 24), "blue").save(source)
    with source.open("rb") as file:
        picture = FFmpegDecoder().decode(file.fileno(), "image")
    (occurrence,) = deps["occurrenceResolutions"]
    descriptor = _descriptor(source, picture, Fraction(24000, 1001))
    descriptor.update(
        payloadId=occurrence["payloadId"],
        owner=occurrence["owner"],
        mediaReferenceId=occurrence["mediaReferenceId"],
    )
    deps["occurrenceResolutions"] = [descriptor]
    source_id = descriptor["mediaReferenceId"]
    source_digest = descriptor["sourceSnapshot"]["contentHash"]
    frozen["selectedSources"] = [
        {"sourceId": source_id, "revision": "synthetic", "sha256": source_digest}
    ]
    return (
        frozen,
        deps,
        AcceptedSourceFile(PROJECT, source_id, "synthetic", source_digest, source),
    )


@pytest.mark.slow
def test_agent_remembers_a_studio_build_only_after_native_readback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from types import SimpleNamespace

    from test_build_studio_stage import FakeConnectedStudio
    from test_build_timeline_cli import _verified_native_map
    from vera_timeline_agent import prep_media_inputs
    from vera_timeline_agent.build_agent_service import QualifiedStagePipeline
    from vera_timeline_agent.build_media_stage import (
        MediaStageAuthorization,
        MediaStagePort,
    )
    from vera_timeline_agent.build_narration_stage import NarrationStagePort
    from vera_timeline_agent.build_package_stage import PackageStagePort
    from vera_timeline_agent.build_stage_receipt import hash_file
    from vera_timeline_agent.build_studio_stage import (
        BuildStudioStagePort,
        NativeAuthorization,
        VerifyStudioStagePort,
    )
    from vera_timeline_agent.media_preparation import (
        MediaTools,
        PreparationAuthorization,
    )
    from vera_timeline_agent.narration.models import identity_hash
    from vera_timeline_agent.narration.service import NarrationService

    root = tmp_path / "agent"
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    frozen, deps, source = visual_only_submission(tmp_path)
    transport = FakeTransport(frozen)
    authority = FakeInputAuthority(transport, deps, {source.source_id: source})
    document_id = deps["document"]["documentId"]
    registry = UpdateBaselines(tmp_path / "baselines")
    narration = NarrationStagePort(
        cast(
            NarrationService,
            SimpleNamespace(provider=SimpleNamespace(adapter_version="synthetic/v1")),
        )
    )
    preparation = PreparationAuthorization(
        "synthetic",
        (root / "inputs",),
        root / "outputs",
        identity_hash(MediaTools().fingerprint()),
        minimum_free_bytes=0,
    )

    class Studio(FakeConnectedStudio):
        def start(
            self, attestation: Path, digest: str, request_id: str
        ) -> dict[str, Any]:
            result = super().start(attestation, digest, request_id)
            return {
                **result,
                "rowTimelineMap": _verified_native_map(attestation, digest),
            }

    active = Studio({}, "0" * 64)

    def agent(snapshot_id: str) -> LocalBuildAgentService:
        permission = NativeAuthorization(
            PROJECT,
            snapshot_id,
            active.digest,
            "synthetic-build",
            approved_nonproduction=True,
            job_id=JOB,
            target_id=TARGET,
        )
        return LocalBuildAgentService(
            root,
            PROJECT,
            transport,
            input_authority=authority,
            accepted_source_roots=(source.path.parent,),
            pipeline=QualifiedStagePipeline(
                narration,
                MediaStagePort(
                    MediaStageAuthorization(PROJECT, snapshot_id, preparation, {})
                ),
                PackageStagePort(),
                BuildStudioStagePort(permission, active, host_state=tmp_path / "host"),
                VerifyStudioStagePort(permission, active, host_state=tmp_path / "host"),
            ),
            update_plans=UpdatePlanJob(registry),
        )

    assert agent("0" * 64).run_one(JOB) == "needs_action"
    (snapshot,) = (root / "snapshots").glob("*.json")
    preparing = agent(snapshot.stem)
    for _ in CORE_STAGES:
        assert (
            preparing.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT) == "queued"
        )
    folder = root / "outputs" / _job(preparing)
    attestation = folder / "v2-attestation.json"
    active.target = json.loads(attestation.read_bytes())
    active.digest = hash_file(attestation)
    authorized = agent(snapshot.stem)
    assert authorized.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT) == "queued"
    assert registry.get(PROJECT, document_id) is None
    assert (
        authorized.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT) == "complete"
    )
    assert active.starts == 1 and active.readbacks > 0
    assert transport.inspections[-1][0] == "verifying_timeline"
    remembered = UpdateBaselines(registry.root).get(PROJECT, document_id)
    assert remembered is not None
    assert remembered.folder == folder
    assert remembered.timeline_name == active.target["timelineName"]
    assert remembered.timeline_uid == "reopened-timeline-uid"
