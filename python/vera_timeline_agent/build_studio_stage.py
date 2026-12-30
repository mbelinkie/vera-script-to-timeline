"""Explicitly authorized, single-target Studio v2 composition boundary.

Native effects are delegated to the existing accepted #177/#109 route; no
native effect is inferred from a JSON file alone. One-use local reservation and
intent survive uncertain interruptions. A separately injected native readback
authority must confirm the saved/reopened target for final stage completion.
"""

from __future__ import annotations

import fcntl
import json
import math
import os
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

from .build_composition import (
    EffectState,
    FrozenBuildSnapshot,
    Inspection,
    StageEvidence,
)
from .build_jobs import (
    BuildJobError,
    BuildStageProblem,
    NeedsAction,
    StageContext,
    StagePending,
    UncertainResult,
    publish_immutable_output,
)
from .build_package_stage import (
    VerifyPackageStagePort,
    checked_package,
    package_receipt,
)
from .build_problems import BuildProblemCode
from .build_stage_receipt import canonical_json, hash_file
from .build_studio_parent_driver import ParentStudioDriver
from .workflow_v2 import run_workflow_delivery_v2
from .workflow_v2_parent import PARENT_STATE_ROOT
from .workflow_v2_parent import status as parent_status


@dataclass(frozen=True)
class NativeAuthorization:
    project_id: str
    snapshot_id: str
    attestation_sha256: str
    request_id: str
    approved_nonproduction: bool = False
    route: str = "None"
    # Older injected-None hosts do not have a backend submission. The Local
    # parent route requires each of these scoped, independently supplied pins.
    job_id: str | None = None
    target_id: str | None = None
    expires_at: float | None = None
    current_authority: Callable[[], bool] | None = field(default=None, repr=False)


class NativeDriver(Protocol):
    def preflight(
        self, attestation: Path, digest: str, request_id: str
    ) -> Mapping[str, Any]:
        """Read-only, supported native app/package/target collision preflight."""

    def start(
        self, attestation: Path, digest: str, request_id: str
    ) -> Mapping[str, Any]:
        """One authorized existing #177 native operation, never an auto-retry."""

    def inspect_build(
        self, attestation: Path, digest: str, request_id: str
    ) -> Mapping[str, Any]:
        """Independent connected native status, not just an output file."""

    def readback(
        self, attestation: Path, digest: str, request_id: str
    ) -> Mapping[str, Any]:
        """Independent non-mutating native save/reopen and exact timing readback."""


class InjectedResolveDriver:
    """Installed None-mode Resolve API, with required caller-provided readback.

    The accepted `run_workflow_delivery_v2` owns native mutation. This facade
    does not pretend its returned result alone survives a lost response. A
    concrete host integration must supply independent target inspection.
    """

    def __init__(
        self,
        resolve: Any,
        inspect_native: Callable[[Path, str, str], Mapping[str, Any]],
        verify_native: Callable[[Path, str, str], Mapping[str, Any]],
        *,
        allow_fractional_native: bool = False,
    ) -> None:
        self.resolve = resolve
        self.inspect_native = inspect_native
        self.verify_native = verify_native
        self.allow_fractional_native = allow_fractional_native

    def preflight(
        self, attestation: Path, digest: str, request_id: str
    ) -> Mapping[str, Any]:
        return run_workflow_delivery_v2(
            self.resolve,
            attestation,
            digest,
            action="preflight",
            external_scripting="None",
            allow_fractional_native=self.allow_fractional_native,
        )

    def start(
        self, attestation: Path, digest: str, request_id: str
    ) -> Mapping[str, Any]:
        return run_workflow_delivery_v2(
            self.resolve,
            attestation,
            digest,
            action="build",
            authorize_new_nonproduction=True,
            external_scripting="None",
            allow_fractional_native=self.allow_fractional_native,
        )

    def inspect_build(
        self, attestation: Path, digest: str, request_id: str
    ) -> Mapping[str, Any]:
        return self.inspect_native(attestation, digest, request_id)

    def readback(
        self, attestation: Path, digest: str, request_id: str
    ) -> Mapping[str, Any]:
        return self.verify_native(attestation, digest, request_id)


def _stage_file(
    context: StageContext, snapshot: FrozenBuildSnapshot, stage: str, name: str
) -> Path:
    return snapshot.write_root / context.job_id / stage / name


def _target(
    context: StageContext, snapshot: FrozenBuildSnapshot
) -> tuple[Path, str, dict[str, Any]]:
    attestation = VerifyPackageStagePort.attestation(context, snapshot)
    digest = hash_file(attestation)
    verified = checked_package(context, snapshot, attestation, digest)
    return attestation, digest, verified.attestation


def _verified_result(
    result: Mapping[str, Any], attestation: Mapping[str, Any], digest: str
) -> bool:
    return (
        result.get("status") == "verified"
        and result.get("verified") is True
        and result.get("discrepancies") == []
        and result.get("buildId") == attestation["buildId"]
        and result.get("attestationSha256") == digest
        and result.get("projectName") == attestation["projectName"]
        and result.get("timelineName") == attestation["timelineName"]
    )


_BEFORE_WRITE = {
    BuildProblemCode.PACKAGE_CHANGED,
    BuildProblemCode.PACKAGE_MISMATCH,
    BuildProblemCode.UNSUPPORTED_RESOLVE,
    BuildProblemCode.STOPPED_BEFORE_RESOLVE,
}
_RETAINED_TARGET = {
    BuildProblemCode.FINISHED_WITH_DIFFERENCES,
    BuildProblemCode.STOPPED_PARTWAY,
}


def _retained_target_problem(result: Mapping[str, Any]) -> BuildProblemCode | None:
    status = result.get("status")
    if (
        status == "verification_failed"
        and isinstance(result.get("discrepancies"), list)
        and result["discrepancies"]
    ):
        return BuildProblemCode.FINISHED_WITH_DIFFERENCES
    if (
        status == "mutation_failed"
        and result.get("reasonCode") == BuildProblemCode.STOPPED_PARTWAY
        and result.get("partialTargetRetained") is True
    ):
        return BuildProblemCode.STOPPED_PARTWAY
    return None


def _native_problem(
    result: Mapping[str, Any], target: Mapping[str, Any], digest: str
) -> BuildStageProblem | None:
    if result.get("attestationSha256") != digest or result.get("verified") is not False:
        return None
    status = result.get("status")
    reason = result.get("reasonCode")
    if (
        status == "stopped_safely"
        and isinstance(reason, str)
        and reason in _BEFORE_WRITE
    ):
        return BuildStageProblem(
            BuildProblemCode(reason), "native operation stopped before writing"
        )
    if status == "interrupted":
        return BuildStageProblem(
            BuildProblemCode.BUILD_INTERRUPTED,
            "native operation ended without a saved result",
        )
    if any(
        result.get(key) != target[key]
        for key in ("buildId", "projectName", "timelineName")
    ):
        return None
    retained = _retained_target_problem(result)
    if retained == BuildProblemCode.FINISHED_WITH_DIFFERENCES:
        return BuildStageProblem(
            retained,
            "native readback has discrepancies",
        )
    if retained == BuildProblemCode.STOPPED_PARTWAY:
        return BuildStageProblem(
            retained,
            "native build stopped after creating its target",
            partial_project_name=target["projectName"],
        )
    return None


def _intent_body(
    context: StageContext,
    snapshot: FrozenBuildSnapshot,
    auth: NativeAuthorization,
    target: Mapping[str, Any],
    digest: str,
) -> dict[str, Any]:
    return {
        "schemaVersion": "vera-native-build-intent/v1",
        "stageKey": context.stage_key,
        "jobId": snapshot.build_id,
        "targetId": auth.target_id or target["timelineName"],
        "requestId": auth.request_id,
        "attestationSha256": digest,
        "snapshotSha256": snapshot.sha256,
        "projectName": target["projectName"],
        "timelineName": target["timelineName"],
        "route": auth.route,
    }


def _check_authority(
    auth: NativeAuthorization,
    context: StageContext,
    snapshot: FrozenBuildSnapshot,
    digest: str,
) -> None:
    if (
        not auth.approved_nonproduction
        or auth.route not in ("None", "Local")
        or (auth.target_id is None) != (auth.job_id is None)
    ):
        raise NeedsAction(
            "explicit exact native job/snapshot/attestation authority required"
        )
    if (
        auth.project_id != snapshot.project_id
        or auth.snapshot_id != snapshot.snapshot_id
        or auth.attestation_sha256 != digest
        or (auth.job_id is not None and auth.job_id != snapshot.build_id)
    ):
        raise BuildStageProblem(
            BuildProblemCode.PACKAGE_MISMATCH,
            "explicit exact native job/snapshot/attestation authority required",
        )
    if auth.target_id is not None:
        try:
            if hash_file(snapshot.file("submission")) != snapshot.input_hashes.get(
                "submission"
            ):
                raise NeedsAction("frozen native submission bytes changed")
            submission = json.loads(snapshot.file("submission").read_bytes())
        except (OSError, ValueError) as error:
            raise NeedsAction("native submission authority unavailable") from error
        if (
            not isinstance(submission, dict)
            or submission.get("jobId") != snapshot.build_id
            or submission.get("targetId") != auth.target_id
            or submission.get("mode") != "studio"
        ):
            raise BuildStageProblem(
                BuildProblemCode.PACKAGE_MISMATCH,
                "native target does not match frozen submission",
            )
    if auth.route == "Local" and (
        not auth.job_id
        or not auth.target_id
        or auth.expires_at is None
        or auth.current_authority is None
    ):
        raise NeedsAction(
            "Local native authority requires current job/target and expiry"
        )
    check_native_authority_freshness(auth)


def check_native_authority_freshness(auth: NativeAuthorization) -> None:
    if auth.expires_at is not None and (
        type(auth.expires_at) not in (int, float)
        or not math.isfinite(auth.expires_at)
        or time.time() >= auth.expires_at
    ):
        raise NeedsAction("native authorization expired")
    if auth.current_authority is not None and auth.current_authority() is not True:
        raise NeedsAction("native current authority revoked or stale")


class _HostReservation:
    """Host-wide shared parent lock; retain unresolved records indefinitely."""

    def __init__(self, root: Path) -> None:
        self.root = root.absolute()

    def reserve(
        self,
        request_id: str,
        attestation_digest: str,
        *,
        project_name: str | None = None,
    ) -> None:
        if any(path.is_symlink() for path in (self.root, *self.root.parents)):
            raise BuildJobError("untrusted Resolve reservation directory")
        self.root.mkdir(parents=True, exist_ok=True)
        with (self.root / "dispatch.lock").open("a+") as guard:
            fcntl.flock(guard, fcntl.LOCK_EX)
            self.reserve_locked(
                request_id, attestation_digest, project_name=project_name
            )

    def reserve_locked(
        self,
        request_id: str,
        attestation_digest: str,
        *,
        project_name: str | None = None,
        record_intent: Callable[[], None] | None = None,
    ) -> None:
        """Reserve under the dispatch lock already held by the Local parent."""
        # A request ID identifies one native mutation for the lifetime of
        # this host state, even after a previous request finished. Otherwise
        # a new job could silently reuse a completed one-use authorization.
        finished = self.root / f"composition-finished-{request_id}.json"
        if finished.exists() or finished.is_symlink():
            raise BuildStageProblem(
                BuildProblemCode.REQUEST_ALREADY_USED,
                "native request ID was already consumed",
            )
        record = self.root / "composition-active.json"
        prior = None
        finished_record = None
        if record.exists() or record.is_symlink():
            hash_file(record)
            prior = json.loads(record.read_bytes())
            if not isinstance(prior, dict) or set(prior) != {
                "requestId",
                "attestationSha256",
            }:
                raise NeedsAction("untrusted existing composition reservation")
            completion = self.root / f"composition-finished-{prior['requestId']}.json"
            if completion.exists() or completion.is_symlink():
                hash_file(completion)
                finished_record = json.loads(completion.read_bytes())
                if any(
                    finished_record.get(key) != value for key, value in prior.items()
                ):
                    raise NeedsAction("prior native completion identity changed")

        retained_project = None
        retained_problem = None
        parent = self.root / "active.json"
        if parent.exists() or parent.is_symlink():
            hash_file(parent)
            active = json.loads(parent.read_bytes())
            if set(active) != {"requestPath", "requestSha256"}:
                raise NeedsAction("untrusted host-wide Resolve parent reservation")
            try:
                state = parent_status(
                    Path(active["requestPath"]), active["requestSha256"]
                )
            except Exception as error:
                raise UncertainResult(
                    "cannot verify prior native parent state"
                ) from error
            if state.get("state") not in ("terminal", "not_started"):
                raise NeedsAction(
                    "another native parent request remains active or uncertain"
                )
            result = state.get("result")
            if (
                prior is not None
                and state["state"] == "terminal"
                and state.get("verified") is False
                and isinstance(result, dict)
                and result.get("verified") is False
                and result.get("attestationSha256") == prior["attestationSha256"]
                and isinstance(name := result.get("projectName"), str)
                and name
                and name
                == result.get("requestedProjectName")
                == result.get("requestedTimelineName")
                and name == result.get("timelineName")
                and (problem := _retained_target_problem(result)) is not None
                and (
                    finished_record is None
                    or (
                        finished_record.get("partialProjectName") == name
                        and finished_record.get("status") == problem
                    )
                )
            ):
                retained_project = name
                retained_problem = problem
            if (
                state["state"] == "terminal"
                and state.get("verified") is not True
                and not (
                    isinstance(result, dict)
                    and result.get("status") == "stopped_safely"
                    and isinstance(reason := result.get("reasonCode"), str)
                    and reason in _BEFORE_WRITE
                )
                and retained_project is None
            ):
                raise NeedsAction("prior native parent ended unverified")
        if (
            finished_record is not None
            and finished_record.get("status") in _RETAINED_TARGET
        ):
            retained_project = finished_record.get("partialProjectName")
            if not isinstance(retained_project, str) or not retained_project:
                raise NeedsAction("prior retained project identity is unavailable")
        if retained_project is not None:
            if not project_name or project_name == retained_project:
                raise NeedsAction("prior retained project requires a new project name")
            if prior is not None and finished_record is None and retained_problem:
                # Older attempts may have retained the parent result before
                # the composition recorded it. Consume the old request here.
                if request_id == prior["requestId"]:
                    raise BuildStageProblem(
                        BuildProblemCode.REQUEST_ALREADY_USED,
                        "native request ID was already consumed",
                    )
                self.finish(
                    prior["requestId"],
                    prior["attestationSha256"],
                    status=retained_problem,
                    partial_project_name=retained_project,
                )
        elif prior is not None and finished_record is None:
            raise NeedsAction("prior native composition has unresolved effects")
        if record_intent is not None:
            record_intent()
        temporary = self.root / f".composition-active-{request_id}.json"
        publish_immutable_output(
            temporary,
            canonical_json(
                {
                    "requestId": request_id,
                    "attestationSha256": attestation_digest,
                }
            ),
        )
        os.replace(temporary, record)
        directory = os.open(self.root, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)

    def finish(
        self,
        request_id: str,
        digest: str,
        *,
        status: str = "verified",
        partial_project_name: str | None = None,
    ) -> None:
        finished = self.root / f"composition-finished-{request_id}.json"
        expected = canonical_json(
            {
                "requestId": request_id,
                "attestationSha256": digest,
                "status": status,
                **(
                    {"partialProjectName": partial_project_name}
                    if partial_project_name
                    else {}
                ),
            }
        )
        if finished.exists() or finished.is_symlink():
            # Re-reading an older verified job must stay possible after a new
            # request takes the active host slot. Never release that new slot.
            hash_file(finished)
            if finished.read_bytes() != expected:
                raise UncertainResult("native finished reservation differs")
            return
        active = self.root / "composition-active.json"
        if not active.is_file() or json.loads(active.read_bytes()) != {
            "requestId": request_id,
            "attestationSha256": digest,
        }:
            raise UncertainResult("native reservation identity changed")
        publish_immutable_output(finished, expected)


class BuildStudioStagePort:
    def __init__(
        self,
        authorization: NativeAuthorization,
        driver: NativeDriver,
        *,
        host_state: Path = PARENT_STATE_ROOT,
    ) -> None:
        self.authorization = authorization
        self.driver = driver
        self.reservation = _HostReservation(host_state)

    def _authorized(
        self, context: StageContext, snapshot: FrozenBuildSnapshot, digest: str
    ) -> None:
        _check_authority(self.authorization, context, snapshot, digest)
        if self.authorization.route == "Local" and not isinstance(
            self.driver, ParentStudioDriver
        ):
            raise NeedsAction("Local route requires #302 guarded parent")
        if self.authorization.route == "None" and isinstance(
            self.driver, ParentStudioDriver
        ):
            raise NeedsAction("injected None route cannot dispatch Local parent")

    def _record_problem(
        self,
        result: Mapping[str, Any],
        target: Mapping[str, Any],
        digest: str,
        result_path: Path,
        context: StageContext,
    ) -> None:
        if result.get("parentState") == "live":
            raise StagePending(
                "native build live; inspect existing one-use parent, never restart"
            )
        problem = _native_problem(result, target, digest)
        if problem is None:
            return
        context.renew_lease()
        # Keep only the locally correlated result, never redispatch its intent.
        publish_immutable_output(result_path, canonical_json(dict(result)))
        if problem.code in _BEFORE_WRITE:
            self.reservation.finish(
                self.authorization.request_id, digest, status="stopped_safely"
            )
        elif problem.code in _RETAINED_TARGET:
            self.reservation.finish(
                self.authorization.request_id,
                digest,
                status=problem.code,
                partial_project_name=target["projectName"],
            )
        raise problem

    def reconcile_problem(
        self, context: StageContext, snapshot: FrozenBuildSnapshot
    ) -> None:
        """Reconcile the original intent when package checks are unavailable."""
        intent = _stage_file(context, snapshot, context.stage, "intent.json")
        if not intent.exists() and not intent.is_symlink():
            return
        digest = self.authorization.attestation_sha256
        attestation = VerifyPackageStagePort.attestation(context, snapshot)
        result_path = _stage_file(
            context, snapshot, context.stage, "native-result.json"
        )
        try:
            self._authorized(context, snapshot, digest)
            hash_file(intent)
            saved_intent = json.loads(intent.read_bytes())
            target = {
                "buildId": snapshot.build_id,
                "projectName": saved_intent["projectName"],
                "timelineName": saved_intent["timelineName"],
            }
            if not all(isinstance(name, str) and name for name in target.values()):
                raise ValueError("invalid native intent target")
            if saved_intent != _intent_body(
                context, snapshot, self.authorization, target, digest
            ):
                raise ValueError("native intent identity changed")
            if result_path.exists() or result_path.is_symlink():
                hash_file(result_path)
                result = json.loads(result_path.read_bytes())
            else:
                result = self.driver.inspect_build(
                    attestation, digest, self.authorization.request_id
                )
        except (
            BuildJobError,
            NeedsAction,
            KeyError,
            OSError,
            TypeError,
            ValueError,
        ) as error:
            raise UncertainResult("native intent could not be reconciled") from error
        self._record_problem(result, target, digest, result_path, context)
        raise UncertainResult(
            "native one-use intent exists without a reconcilable result"
        )

    def inspect(
        self, context: StageContext, snapshot: FrozenBuildSnapshot
    ) -> Inspection:
        if context.stage != "building_resolve_timeline":
            raise BuildJobError("wrong native build stage")
        try:
            attestation, digest, target = _target(context, snapshot)
        except (BuildJobError, NeedsAction, OSError, ValueError):
            self.reconcile_problem(context, snapshot)
            raise
        intent = _stage_file(context, snapshot, context.stage, "intent.json")
        result_path = _stage_file(
            context, snapshot, context.stage, "native-result.json"
        )
        if not intent.exists() and not intent.is_symlink():
            if result_path.exists():
                return Inspection(
                    EffectState.UNCERTAIN, reason="native result without one-use intent"
                )
            return Inspection(EffectState.ABSENT)
        # Reconciliation is read-only, but it cannot promote a result after
        # local native authorization or the current frozen scope was revoked.
        try:
            self._authorized(context, snapshot, digest)
        except BuildStageProblem:
            self.reconcile_problem(context, snapshot)
            raise
        hash_file(intent)
        if intent.read_bytes() != canonical_json(
            _intent_body(context, snapshot, self.authorization, target, digest)
        ):
            raise BuildJobError("native one-use request identity changed")
        if not result_path.exists() and not result_path.is_symlink():
            # The response can be lost after the saved/reopened side effect.
            # Only independently verified connected native readback may recover
            # the receipt, never absence or a blind re-dispatch.
            live = self.driver.inspect_build(
                attestation, digest, self.authorization.request_id
            )
            if not _verified_result(live, target, digest):
                self._record_problem(live, target, digest, result_path, context)
                return Inspection(
                    EffectState.UNCERTAIN,
                    reason="native intent exists without independently "
                    "verified terminal result",
                )
            context.renew_lease()
            publish_immutable_output(result_path, canonical_json(dict(live)))
        hash_file(result_path)
        stored = json.loads(result_path.read_bytes())
        if not _verified_result(stored, target, digest):
            self._record_problem(stored, target, digest, result_path, context)
            return Inspection(
                EffectState.NEEDS_ACTION,
                reason="unverified/partial native target retained; "
                "inspect before retry",
            )
        live = self.driver.inspect_build(
            attestation, digest, self.authorization.request_id
        )
        if not _verified_result(live, target, digest):
            if problem := _native_problem(live, target, digest):
                raise problem
            return Inspection(
                EffectState.UNCERTAIN, reason="native target no longer verified on host"
            )
        return Inspection(
            EffectState.VERIFIED,
            StageEvidence(
                adapter_id="resolve-v2",
                adapter_version=(
                    "parent-local/v1"
                    if self.authorization.route == "Local"
                    else "injected-none/v2"
                ),
                inputs={
                    "attestation": attestation,
                    "packageVerification": package_receipt(context, snapshot),
                },
                outputs={"intent": intent, "nativeResult": result_path},
                attestation=attestation,
            ),
        )

    def execute(self, context: StageContext, snapshot: FrozenBuildSnapshot) -> None:
        intent = _stage_file(context, snapshot, context.stage, "intent.json")
        if intent.exists() or intent.is_symlink():
            self.reconcile_problem(context, snapshot)
        attestation, digest, target = _target(context, snapshot)
        self._authorized(context, snapshot, digest)
        if (
            not self.authorization.request_id
            or any(
                character
                not in (
                    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"
                )
                for character in self.authorization.request_id
            )
            or len(self.authorization.request_id) > 128
        ):
            raise BuildJobError("invalid native request identity")
        context.renew_lease()
        request_id = self.authorization.request_id
        intent_bytes = canonical_json(
            _intent_body(context, snapshot, self.authorization, target, digest)
        )

        result_path = _stage_file(
            context, snapshot, context.stage, "native-result.json"
        )
        if isinstance(self.driver, ParentStudioDriver):

            def prepare_dispatch(root: Path) -> None:
                if root.absolute() != self.reservation.root:
                    raise BuildJobError(
                        "Local parent and composition state roots differ"
                    )
                if intent.exists() or intent.is_symlink():
                    raise UncertainResult("native one-use intent already exists")
                context.renew_lease()
                self._authorized(context, snapshot, digest)
                self.reservation.reserve_locked(
                    request_id,
                    digest,
                    project_name=target["projectName"],
                    record_intent=lambda: publish_immutable_output(
                        intent, intent_bytes
                    ),
                )

            result = self.driver.start(
                attestation, digest, request_id, before_dispatch=prepare_dispatch
            )
        else:
            self.reservation.reserve(
                request_id, digest, project_name=target["projectName"]
            )
            publish_immutable_output(intent, intent_bytes)
            preflight = self.driver.preflight(attestation, digest, request_id)
            if (
                preflight.get("status") != "preflight_passed"
                or preflight.get("attestationSha256") != digest
            ):
                self._record_problem(preflight, target, digest, result_path, context)
                raise NeedsAction(
                    "read-only native preflight did not pass; reserved target retained"
                )
            context.renew_lease()
            self._authorized(context, snapshot, digest)
            result = self.driver.start(attestation, digest, request_id)
        if not _verified_result(result, target, digest):
            self._record_problem(result, target, digest, result_path, context)
            # A Local parent can still be live after this foreground call.
            # Retain intent only; its later status can be reattached read-only.
            raise UncertainResult(
                "native build live, unknown or unverified; "
                "inspect existing parent, never restart"
            )
        publish_immutable_output(result_path, canonical_json(dict(result)))
        # The synchronous build result alone cannot release host-wide native
        # exclusion. Retain the reservation until a separate connected
        # save/reopen readback has verified this same target.


class VerifyStudioStagePort:
    """Distinct independent readback of the same already-created target."""

    def __init__(
        self,
        authorization: NativeAuthorization,
        driver: NativeDriver,
        *,
        host_state: Path = PARENT_STATE_ROOT,
    ) -> None:
        self.authorization = authorization
        self.driver = driver
        self.reservation = _HostReservation(host_state)

    def _authorized(
        self, context: StageContext, snapshot: FrozenBuildSnapshot, digest: str
    ) -> None:
        _check_authority(self.authorization, context, snapshot, digest)
        if self.authorization.route == "Local" and not isinstance(
            self.driver, ParentStudioDriver
        ):
            raise NeedsAction("Local readback requires #302 guarded parent")

    def _readback(
        self,
        context: StageContext,
        attestation: Path,
        digest: str,
        target: Mapping[str, Any],
    ) -> Mapping[str, Any]:
        request_id = self.authorization.request_id
        try:
            result = self.driver.readback(attestation, digest, request_id)
            if problem := _native_problem(result, target, digest):
                raise problem
        except BuildStageProblem as problem:
            if problem.code == BuildProblemCode.FINISHED_WITH_DIFFERENCES:
                context.renew_lease()
                self.reservation.finish(
                    request_id,
                    digest,
                    status=problem.code,
                    partial_project_name=target["projectName"],
                )
            raise
        return result

    def inspect(
        self, context: StageContext, snapshot: FrozenBuildSnapshot
    ) -> Inspection:
        if context.stage != "verifying_timeline":
            raise BuildJobError("wrong native verification stage")
        attestation, digest, target = _target(context, snapshot)
        self._authorized(context, snapshot, digest)
        record = _stage_file(context, snapshot, context.stage, "native-readback.json")
        if not record.exists():
            return Inspection(EffectState.ABSENT)
        saved = json.loads(record.read_bytes())
        if not _verified_result(saved, target, digest):
            if problem := _native_problem(saved, target, digest):
                raise problem
            return Inspection(
                EffectState.NEEDS_ACTION, reason="native readback has discrepancies"
            )
        current = self._readback(context, attestation, digest, target)
        if not _verified_result(current, target, digest):
            return Inspection(
                EffectState.UNCERTAIN,
                reason="independent native readback no longer matches",
            )
        context.renew_lease()
        self.reservation.finish(self.authorization.request_id, digest)
        return Inspection(
            EffectState.VERIFIED,
            StageEvidence(
                adapter_id="resolve-v2-readback",
                adapter_version=(
                    "parent-local-readback/v1"
                    if self.authorization.route == "Local"
                    else "injected-none-readback/v2"
                ),
                inputs={
                    "attestation": attestation,
                    "nativeResult": _stage_file(
                        context,
                        snapshot,
                        "building_resolve_timeline",
                        "native-result.json",
                    ),
                },
                outputs={"nativeReadback": record},
                attestation=attestation,
            ),
        )

    def execute(self, context: StageContext, snapshot: FrozenBuildSnapshot) -> None:
        attestation, digest, target = _target(context, snapshot)
        self._authorized(context, snapshot, digest)
        context.renew_lease()
        result = self._readback(context, attestation, digest, target)
        if not _verified_result(result, target, digest):
            raise NeedsAction("native save/reopen discrepancy; retain old target")
        publish_immutable_output(
            _stage_file(context, snapshot, context.stage, "native-readback.json"),
            canonical_json(dict(result)),
        )
