"""No real Resolve mutation: fake connected results and retained target identity."""

import hashlib
import json
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from issue177_package_fixture import make_package_case
from vera_timeline_agent.build_composition import (
    EffectState,
    FrozenBuildSnapshot,
    SnapshotRepository,
)
from vera_timeline_agent.build_jobs import (
    BuildStageProblem,
    NeedsAction,
    StageContext,
    UncertainResult,
)
from vera_timeline_agent.build_problems import BuildProblemCode
from vera_timeline_agent.build_studio_stage import (
    BuildStudioStagePort,
    NativeAuthorization,
    VerifyStudioStagePort,
    _check_authority,
    _HostReservation,
)
from vera_timeline_agent.workflow_package import sha256
from vera_timeline_agent.workflow_v2_cli import attest_package_v2


@dataclass
class FakeConnectedStudio:
    target: dict[str, Any]
    digest: str
    preflight_ok: bool = True
    unknown: bool = False
    starts: int = 0
    readbacks: int = 0
    external_verified: bool = False

    def verified(self) -> dict[str, Any]:
        return {
            "status": "verified",
            "verified": True,
            "discrepancies": [],
            "attestationSha256": self.digest,
            "buildId": self.target["buildId"],
            "projectName": self.target["projectName"],
            "timelineName": self.target["timelineName"],
        }

    def preflight(
        self, attestation: Path, digest: str, request_id: str
    ) -> dict[str, Any]:
        return {
            "status": "preflight_passed" if self.preflight_ok else "stopped_safely",
            "attestationSha256": digest,
        }

    def start(self, attestation: Path, digest: str, request_id: str) -> dict[str, Any]:
        self.starts += 1
        return self.verified()

    def inspect_build(
        self, attestation: Path, digest: str, request_id: str
    ) -> dict[str, Any]:
        return (
            {"status": "unknown", "verified": False}
            if self.unknown or not (self.starts or self.external_verified)
            else self.verified()
        )

    def readback(
        self, attestation: Path, digest: str, request_id: str
    ) -> dict[str, Any]:
        self.readbacks += 1
        return (
            {"status": "unknown", "verified": False}
            if self.unknown
            else self.verified()
        )


StudioCase = tuple[
    FrozenBuildSnapshot,
    NativeAuthorization,
    FakeConnectedStudio,
    Callable[[str], StageContext],
    Path,
]


@pytest.fixture
def setup(tmp_path: Path) -> StudioCase:
    case = make_package_case(tmp_path / "fixture")
    from json import loads

    frozen_deps = loads(case.dependencies_path.read_bytes())
    project = frozen_deps["document"]["projectId"]
    build = frozen_deps["build"]["buildId"]
    job = "studio-job"
    submission = case.document_path.parent / "submission.json"
    submission.write_text(
        json.dumps({"jobId": build, "targetId": "fresh-target", "mode": "studio"})
    )
    repo = SnapshotRepository(
        tmp_path / "snapshots",
        read_roots=(case.document_path.parent,),
        write_root=tmp_path / "build-outputs",
        live_head=lambda _: (1, "a" * 64, "rev-1"),
        live_settings=lambda _: "c" * 64,
    )
    snap = repo.freeze(
        project_id=project,
        mode="studio",
        build_id=build,
        build_class="preview",
        settings_hash="c" * 64,
        inputs={
            "document": case.document_path,
            "dependencies": case.dependencies_path,
            "submission": submission,
        },
        adapter_versions={
            "resolve-v2": "injected-none/v2",
            "resolve-v2-readback": "injected-none-readback/v2",
        },
    )
    case.project_root = snap.write_root / job / "package"
    case.build()
    att = attest_package_v2(
        case.project_root, snap.write_root / job / "v2-attestation.json"
    )
    digest = sha256(att)
    target = loads(att.read_bytes())
    auth = NativeAuthorization(
        project,
        snap.snapshot_id,
        digest,
        "one-time-request-1",
        approved_nonproduction=True,
        route="None",
    )
    driver = FakeConnectedStudio(target, digest)

    def context(stage: str) -> StageContext:
        return StageContext(
            project,
            job,
            snap.snapshot_id,
            stage,
            hashlib.sha256(f"{project}\0{job}\0{stage}".encode()).hexdigest(),
            tmp_path / "job-receipts" / stage / "output",
            1,
            1,
            lambda _: None,
            lambda: None,
        )

    return snap, auth, driver, context, tmp_path / "host-lock"


def test_frozen_backend_authority_survives_local_sqlite_job_allocation(
    setup: StudioCase,
) -> None:
    from dataclasses import replace

    snapshot, auth, _driver, ctx, _host = setup
    backend_job = snapshot.build_id
    assert json.loads(snapshot.file("submission").read_bytes())["jobId"] == backend_job
    permission = replace(
        auth,
        job_id=backend_job,
        target_id="fresh-target",
        expires_at=time.time() + 60,
        current_authority=lambda: True,
    )
    # BuildJobStore allocates a separate internal job ID; it may not replace
    # the immutable backend submission identity in a native permission.
    local = replace(ctx("building_resolve_timeline"), job_id="sqlite-local-job")
    _check_authority(permission, local, snapshot, auth.attestation_sha256)
    with pytest.raises(NeedsAction, match="job/snapshot/attestation"):
        _check_authority(
            replace(permission, job_id="different-backend-job"),
            local,
            snapshot,
            auth.attestation_sha256,
        )


def test_native_studio_preflight_explicit_one_use_then_separate_readback(
    setup: StudioCase,
) -> None:
    snapshot, auth, driver, ctx, host = setup
    build = BuildStudioStagePort(auth, driver, host_state=host)
    assert (
        build.inspect(ctx("building_resolve_timeline"), snapshot).state
        == EffectState.ABSENT
    )
    build.execute(ctx("building_resolve_timeline"), snapshot)
    assert driver.starts == 1
    finished = host / f"composition-finished-{auth.request_id}.json"
    assert not finished.exists(), "native build alone cannot release reservation"
    assert (
        build.inspect(ctx("building_resolve_timeline"), snapshot).state
        == EffectState.VERIFIED
    )
    with pytest.raises(UncertainResult, match="one-use"):
        build.execute(ctx("building_resolve_timeline"), snapshot)
    assert driver.starts == 1
    verify = VerifyStudioStagePort(auth, driver, host_state=host)
    assert (
        verify.inspect(ctx("verifying_timeline"), snapshot).state == EffectState.ABSENT
    )
    verify.execute(ctx("verifying_timeline"), snapshot)
    assert (
        verify.inspect(ctx("verifying_timeline"), snapshot).state
        == EffectState.VERIFIED
    )
    assert finished.is_file(), "independent native readback releases reservation"
    assert driver.readbacks >= 2


def test_native_no_authorization_or_failed_preflight_never_mutates(
    setup: StudioCase,
) -> None:
    from dataclasses import replace

    snapshot, auth, driver, ctx, host = setup
    blocked = BuildStudioStagePort(
        replace(auth, approved_nonproduction=False), driver, host_state=host
    )
    with pytest.raises(NeedsAction, match="explicit"):
        blocked.execute(ctx("building_resolve_timeline"), snapshot)
    assert driver.starts == 0
    driver.preflight_ok = False
    build = BuildStudioStagePort(auth, driver, host_state=host)
    with pytest.raises(NeedsAction, match="preflight"):
        build.execute(ctx("building_resolve_timeline"), snapshot)
    assert driver.starts == 0
    assert (
        build.inspect(ctx("building_resolve_timeline"), snapshot).state
        == EffectState.UNCERTAIN
    )


def test_lost_native_response_recovers_only_on_independent_connected_readback(
    setup: StudioCase,
) -> None:

    snapshot, auth, driver, ctx, host = setup
    build = BuildStudioStagePort(auth, driver, host_state=host)
    context = ctx("building_resolve_timeline")
    intent = snapshot.write_root / context.job_id / context.stage / "intent.json"
    from vera_timeline_agent.build_jobs import publish_immutable_output
    from vera_timeline_agent.build_stage_receipt import canonical_json

    publish_immutable_output(
        intent,
        canonical_json(
            {
                "schemaVersion": "vera-native-build-intent/v1",
                "stageKey": context.stage_key,
                "jobId": snapshot.build_id,
                "targetId": driver.target["timelineName"],
                "requestId": auth.request_id,
                "attestationSha256": auth.attestation_sha256,
                "snapshotSha256": snapshot.snapshot_id,
                "projectName": driver.target["projectName"],
                "timelineName": driver.target["timelineName"],
                "route": "None",
            }
        ),
    )
    driver.unknown = True
    assert build.inspect(context, snapshot).state == EffectState.UNCERTAIN
    assert driver.starts == 0
    with pytest.raises(UncertainResult):
        build.execute(context, snapshot)
    driver.unknown = False
    driver.external_verified = True
    assert build.inspect(context, snapshot).state == EffectState.VERIFIED
    assert driver.starts == 0
    assert (
        snapshot.write_root / context.job_id / context.stage / "native-result.json"
    ).is_file()


def test_partial_native_readback_is_never_a_verified_result(
    setup: StudioCase,
) -> None:
    snap, auth, driver, ctx, host = setup
    build = BuildStudioStagePort(auth, driver, host_state=host)
    build.execute(ctx("building_resolve_timeline"), snap)
    driver.unknown = True
    assert (
        build.inspect(ctx("building_resolve_timeline"), snap).state
        == EffectState.UNCERTAIN
    )
    with pytest.raises(NeedsAction, match="save/reopen discrepancy"):
        VerifyStudioStagePort(auth, driver, host_state=host).execute(
            ctx("verifying_timeline"), snap
        )
    assert not (host / f"composition-finished-{auth.request_id}.json").exists()
    with pytest.raises(NeedsAction, match="unresolved effects"):
        _HostReservation(host).reserve("different-target", "f" * 64)


@pytest.mark.parametrize(
    ("status", "reason", "expected"),
    [
        ("stopped_safely", "unsupported_resolve", BuildProblemCode.UNSUPPORTED_RESOLVE),
        (
            "stopped_safely",
            "stopped_before_resolve",
            BuildProblemCode.STOPPED_BEFORE_RESOLVE,
        ),
        ("verification_failed", None, BuildProblemCode.FINISHED_WITH_DIFFERENCES),
        ("mutation_failed", "stopped_partway", BuildProblemCode.STOPPED_PARTWAY),
        ("interrupted", None, BuildProblemCode.BUILD_INTERRUPTED),
    ],
)
def test_connected_result_explains_failure_without_native_proof(
    setup: StudioCase,
    monkeypatch: pytest.MonkeyPatch,
    status: str,
    reason: str | None,
    expected: BuildProblemCode,
) -> None:
    snap, auth, driver, ctx, host = setup
    report = {
        **driver.verified(),
        "verified": False,
        "status": status,
        "reasonCode": reason,
        "discrepancies": ["different-track"],
        "partialTargetRetained": status == "mutation_failed",
    }
    operation = "preflight" if status == "stopped_safely" else "start"
    monkeypatch.setattr(driver, operation, lambda *_: report)
    stage = BuildStudioStagePort(auth, driver, host_state=host)
    context = ctx("building_resolve_timeline")
    for check in (stage.execute, stage.inspect):
        with pytest.raises(BuildStageProblem) as error:
            check(context, snap)
        assert error.value.code == expected
        assert error.value.partial_project_name == (
            driver.target["projectName"]
            if expected == BuildProblemCode.STOPPED_PARTWAY
            else None
        )
    assert not context.output_path.exists()


@pytest.mark.parametrize("where", ["start", "readback", "readback_error", "recheck"])
def test_connected_differences_release_only_a_fresh_target(
    setup: StudioCase, monkeypatch: pytest.MonkeyPatch, where: str
) -> None:
    snap, auth, driver, ctx, host = setup
    build = BuildStudioStagePort(auth, driver, host_state=host)
    verify = VerifyStudioStagePort(auth, driver, host_state=host)
    differences = {
        **driver.verified(),
        "status": "verification_failed",
        "verified": False,
        "discrepancies": ["different-track"],
    }

    def readback_error(*_args: Any) -> dict[str, Any]:
        raise BuildStageProblem(
            BuildProblemCode.FINISHED_WITH_DIFFERENCES, "different-track"
        )

    run: Callable[[StageContext, FrozenBuildSnapshot], object]
    if where == "start":
        monkeypatch.setattr(driver, "start", lambda *_: differences)
        run = build.execute
        context = ctx("building_resolve_timeline")
    else:
        build.execute(ctx("building_resolve_timeline"), snap)
        context = ctx("verifying_timeline")
        if where == "recheck":
            verify.execute(context, snap)
        monkeypatch.setattr(
            driver,
            "readback",
            readback_error if where == "readback_error" else lambda *_: differences,
        )
        run = verify.inspect if where == "recheck" else verify.execute

    with pytest.raises(BuildStageProblem) as reported:
        run(context, snap)
    assert reported.value.code == BuildProblemCode.FINISHED_WITH_DIFFERENCES
    assert reported.value.partial_project_name is None
    assert not context.output_path.exists()

    reservation = _HostReservation(host)
    with pytest.raises(NeedsAction, match="new project name"):
        reservation.reserve(
            "fresh", "f" * 64, project_name=driver.target["projectName"]
        )
    reservation.reserve("fresh", "f" * 64, project_name="Fresh project")
    with pytest.raises(BuildStageProblem) as reused:
        reservation.reserve(auth.request_id, "e" * 64, project_name="Another project")
    assert reused.value.code == BuildProblemCode.REQUEST_ALREADY_USED


def test_checked_package_change_and_wrong_project_are_distinct(
    setup: StudioCase,
) -> None:
    from dataclasses import replace

    snap, auth, driver, ctx, host = setup
    context = ctx("building_resolve_timeline")
    mismatch = BuildStudioStagePort(
        replace(auth, project_id="different-project"), driver, host_state=host
    )
    with pytest.raises(BuildStageProblem) as error:
        mismatch.execute(context, snap)
    assert error.value.code == BuildProblemCode.PACKAGE_MISMATCH
    package = Path(driver.target["packageDir"])
    (package / "added-after-verification.txt").write_text("synthetic")
    with pytest.raises(BuildStageProblem) as error:
        BuildStudioStagePort(auth, driver, host_state=host).execute(context, snap)
    assert error.value.code == BuildProblemCode.PACKAGE_CHANGED
    assert driver.starts == 0


def test_finished_native_request_id_cannot_be_reused_for_another_target(
    tmp_path: Path,
) -> None:
    reservation = _HostReservation(tmp_path / "host-lock")
    reservation.reserve("single-use", "a" * 64)
    reservation.finish("single-use", "a" * 64)
    with pytest.raises(BuildStageProblem, match="already consumed") as used:
        reservation.reserve("single-use", "b" * 64)
    assert used.value.code == BuildProblemCode.REQUEST_ALREADY_USED
    with pytest.raises(NeedsAction, match="already consumed"):
        reservation.reserve("single-use", "a" * 64)
    from vera_timeline_agent.build_stage_receipt import canonical_json

    assert (
        tmp_path / "host-lock" / "composition-finished-single-use.json"
    ).read_bytes() == canonical_json(
        {"requestId": "single-use", "attestationSha256": "a" * 64, "status": "verified"}
    )


def test_previous_verified_request_reinspection_does_not_release_new_host_slot(
    tmp_path: Path,
) -> None:
    reservation = _HostReservation(tmp_path / "host-lock")
    reservation.reserve("first", "a" * 64)
    reservation.finish("first", "a" * 64)
    reservation.reserve("second", "b" * 64)
    reservation.finish("first", "a" * 64)
    with pytest.raises(NeedsAction, match="unresolved effects"):
        reservation.reserve("third", "c" * 64)
    with pytest.raises(UncertainResult, match="differs"):
        reservation.finish("first", "c" * 64)


def test_failed_terminal_native_parent_retains_host_exclusion(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from vera_timeline_agent import build_studio_stage

    root = tmp_path / "host-lock"
    root.mkdir()
    (root / "active.json").write_text(
        json.dumps(
            {"requestPath": str(root / "request.json"), "requestSha256": "a" * 64}
        )
    )
    monkeypatch.setattr(
        build_studio_stage,
        "parent_status",
        lambda *_args: {"state": "terminal", "verified": False},
    )
    with pytest.raises(NeedsAction, match="ended unverified"):
        _HostReservation(root).reserve("another-request", "b" * 64)
    assert not (root / "composition-active.json").exists()


@pytest.mark.parametrize(
    ("status", "code", "discrepancies"),
    [
        ("mutation_failed", BuildProblemCode.STOPPED_PARTWAY, []),
        (
            "verification_failed",
            BuildProblemCode.FINISHED_WITH_DIFFERENCES,
            ["different-track"],
        ),
    ],
)
def test_retained_parent_releases_only_a_fresh_target(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    status: str,
    code: BuildProblemCode,
    discrepancies: list[str],
) -> None:
    from vera_timeline_agent import build_studio_stage

    root = tmp_path / "host-lock"
    reservation = _HostReservation(root)
    digest, fresh_digest = "a" * 64, "b" * 64
    partial = "Partial project"
    reservation.reserve("original", digest, project_name=partial)
    (root / "active.json").write_text(
        json.dumps(
            {"requestPath": str(root / "request.json"), "requestSha256": "c" * 64}
        )
    )
    result = {
        "status": status,
        "reasonCode": code if status == "mutation_failed" else None,
        "discrepancies": discrepancies,
        "verified": False,
        "partialTargetRetained": True,
        "attestationSha256": "d" * 64,
        "projectName": partial,
        "timelineName": partial,
        "requestedProjectName": partial,
        "requestedTimelineName": partial,
    }
    parent_status = {"state": "live", "verified": False, "result": result}
    monkeypatch.setattr(build_studio_stage, "parent_status", lambda *_: parent_status)
    finished = root / "composition-finished-original.json"
    with pytest.raises(NeedsAction, match="active or uncertain"):
        reservation.reserve("fresh", fresh_digest, project_name="Fresh project")
    parent_status["state"] = "terminal"
    with pytest.raises(NeedsAction, match="ended unverified"):
        reservation.reserve("fresh", fresh_digest, project_name="Fresh project")
    assert not finished.exists()
    result["attestationSha256"] = digest
    result["requestedProjectName"] = "Different project"
    with pytest.raises(NeedsAction, match="ended unverified"):
        reservation.reserve("fresh", fresh_digest, project_name="Fresh project")
    result["requestedProjectName"] = partial
    with pytest.raises(NeedsAction, match="new project name"):
        reservation.reserve("fresh", fresh_digest, project_name=partial)
    reservation.reserve("fresh", fresh_digest, project_name="Fresh project")
    completion = json.loads(finished.read_bytes())
    assert completion["partialProjectName"] == partial
    assert completion["status"] == code
    with pytest.raises(BuildStageProblem) as reused:
        reservation.reserve("original", fresh_digest, project_name="Another project")
    assert reused.value.code == BuildProblemCode.REQUEST_ALREADY_USED


def test_frozen_submitted_target_is_checked_even_for_legacy_none_driver(
    setup: StudioCase,
) -> None:
    from dataclasses import replace

    snap, auth, driver, ctx, host = setup
    for job, target in (("wrong-job", "fresh-target"), (snap.build_id, "swapped")):
        denied = replace(auth, job_id=job, target_id=target)
        with pytest.raises(NeedsAction, match=r"job/snapshot|target"):
            BuildStudioStagePort(denied, driver, host_state=host).execute(
                ctx("building_resolve_timeline"), snap
            )
    assert driver.starts == 0
    assert not host.exists()
    accepted = replace(auth, job_id=snap.build_id, target_id="fresh-target")
    BuildStudioStagePort(accepted, driver, host_state=host).execute(
        ctx("building_resolve_timeline"), snap
    )
    assert driver.starts == 1


def test_revoked_authority_between_preflight_and_start_retains_intent(
    setup: StudioCase, monkeypatch: pytest.MonkeyPatch
) -> None:
    from dataclasses import replace

    snap, auth, driver, ctx, host = setup
    current = {"allowed": True}
    permit = replace(
        auth,
        job_id=snap.build_id,
        target_id="fresh-target",
        expires_at=time.time() + 60,
        current_authority=lambda: current["allowed"],
    )
    original_preflight = driver.preflight

    def preflight(attestation: Path, digest: str, request_id: str) -> dict[str, Any]:
        result = original_preflight(attestation, digest, request_id)
        current["allowed"] = False
        return result

    monkeypatch.setattr(driver, "preflight", preflight)
    build = BuildStudioStagePort(permit, driver, host_state=host)
    with pytest.raises(NeedsAction, match="stale"):
        build.execute(ctx("building_resolve_timeline"), snap)
    assert driver.starts == 0
    assert (
        snap.write_root / "studio-job" / "building_resolve_timeline" / "intent.json"
    ).exists()
    with pytest.raises(NeedsAction, match="stale"):
        build.inspect(ctx("building_resolve_timeline"), snap)
    current["allowed"] = True
    with pytest.raises(UncertainResult, match="one-use"):
        build.execute(ctx("building_resolve_timeline"), snap)


def test_expired_permission_cannot_promote_saved_native_response(
    setup: StudioCase,
) -> None:
    from dataclasses import replace

    snap, auth, driver, ctx, host = setup
    now = {"value": time.time()}
    permit = replace(auth, expires_at=now["value"] + 20)
    build = BuildStudioStagePort(permit, driver, host_state=host)
    build.execute(ctx("building_resolve_timeline"), snap)
    revoked = BuildStudioStagePort(
        replace(permit, expires_at=now["value"] - 20), driver, host_state=host
    )
    with pytest.raises(NeedsAction, match="expired"):
        revoked.inspect(ctx("building_resolve_timeline"), snap)
