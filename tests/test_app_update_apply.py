"""Leased app Update against the same fake used by the standalone updater."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from test_issue382_build_agent import JOB, PROJECT, FakeTransport, digest, manifest
from test_update_timeline_cli import Case, Item, _app_plan_case
from vera_timeline_agent import update_plan_job, update_timeline_cli
from vera_timeline_agent.build_agent_service import (
    LocalBuildAgentService,
    _AgentStaleSnapshot,
)
from vera_timeline_agent.build_studio_stage import NativeAuthorization
from vera_timeline_agent.build_timeline_once import StageTimings
from vera_timeline_agent.timeline_update_baseline import publish


class UpdateTransport(FakeTransport):
    def __init__(self, case: Case) -> None:
        script = json.dumps(case.document)
        super().__init__(
            data={
                **manifest("studio"),
                "documentJson": script,
                "documentRevision": 1,
                "documentDigest": digest(script),
                "jobKind": "update_plan",
            }
        )
        self.plans: list[dict[str, Any]] = []
        self.results: list[dict[str, Any]] = []
        self.epoch = 1
        self.stale_on_write_check = False
        self.on_write_check: Callable[[], None] | None = None

    def claim(self, job_id: str) -> tuple[int, str]:
        assert job_id == self.data["jobId"]
        return self.epoch, self.data["snapshotDigest"]

    def frozen(self, job_id: str, epoch: int) -> dict[str, Any]:
        assert (job_id, epoch) == (self.data["jobId"], self.epoch)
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
        assert (job_id, epoch) == (self.data["jobId"], self.epoch)
        # Update jobs use their own result transport.
        assert partial_project_name is None
        if stage == "update_apply" and self.stale_on_write_check and self.reports:
            raise _AgentStaleSnapshot("head advanced")
        if stage == "update_apply" and self.on_write_check and self.reports:
            self.on_write_check()
        self.reports.append((stage, status, receipt_digest, reason))

    def observe_update_plan_target(self, observation: dict[str, Any]) -> None:
        assert observation["documentId"] == JOB

    def report_update_plan(
        self, job_id: str, epoch: int, report: dict[str, Any]
    ) -> None:
        assert (job_id, epoch) == (self.data["jobId"], self.epoch)
        self.plans.append(report)

    def report_update_apply(
        self, job_id: str, epoch: int, report: dict[str, Any]
    ) -> None:
        assert (job_id, epoch) == (self.data["jobId"], self.epoch)
        self.results.append(report)


class Harness:
    def __init__(self, root: Path, case: Case, planner: update_plan_job.UpdatePlanJob):
        self.case = case
        self.planner = planner
        self.root = root
        self.transport = UpdateTransport(case)

    def agent(
        self, approval: NativeAuthorization | None = None
    ) -> LocalBuildAgentService:
        return LocalBuildAgentService(
            self.root,
            PROJECT,
            self.transport,
            native_authorization=approval,
            update_plans=self.planner,
        )

    def review(
        self, rows: str | list[str], *, build_document: Path | None = None
    ) -> None:
        data = self.transport.data
        self.plan_id = str(uuid4())
        data.update(
            jobKind="update_plan",
            jobId=self.plan_id,
            snapshotDigest=digest(self.plan_id),
        )
        data.pop("update", None)
        agent = self.agent()
        if build_document is None:
            status = agent.run_one(self.plan_id)
        else:
            root = self.root / "update-plans" / self.plan_id
            root.mkdir(parents=True, mode=0o700)
            status = agent._run_plan(
                data, self.transport.epoch, root, build_document=build_document
            )
        assert status == "plan_ready"
        shown = {
            **self.transport.plans[-1],
            "snapshotDigest": data["snapshotDigest"],
            "scriptDigest": data["documentDigest"],
        }
        self.plan_digest = update_plan_job.digest(shown)
        self.apply_id = str(uuid4())
        data.update(
            jobKind="update_apply",
            jobId=self.apply_id,
            snapshotDigest=digest(self.apply_id),
            update={
                "planJobId": self.plan_id,
                "planDigest": self.plan_digest,
                "agentId": str(uuid4()),
                "rows": rows,
            },
        )

    def approval(self) -> NativeAuthorization:
        data = self.transport.data
        return NativeAuthorization(
            PROJECT,
            data["snapshotDigest"],
            data["update"]["planDigest"][7:],
            self.apply_id,
            True,
            job_id=self.apply_id,
            target_id=data["targetId"],
        )

    def run(self) -> str:
        return self.agent(self.approval()).run_one(self.apply_id)

    @property
    def result(self) -> dict[str, Any]:
        return self.transport.results[-1]


@pytest.fixture
def update(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Harness:
    case, planner, _ = _app_plan_case(
        tmp_path,
        monkeypatch,
        {"row-1": ("new-picture-1", 10), "row-2": ("new-picture-2", 10)},
    )
    return Harness(tmp_path / "agent", case, planner)


@pytest.mark.parametrize("all_safe", [False, True])
def test_app_apply_chosen_or_all_safe_keeps_unchanged_hand_edit(
    update: Harness, all_safe: bool
) -> None:
    case = update.case
    hand = case.clip("row-3")
    hand.properties["ZoomX"] = 1.35
    update.review("all_safe" if all_safe else ["row-1"])
    assert case.resolve.saves == 0
    assert update.run() == "updated"
    result = update.result
    assert result["updated"] == (["row-1", "row-2"] if all_safe else ["row-1"])
    assert result["kept"]
    assert [row["rowId"] for row in result["outOfSync"]] == (
        [] if all_safe else ["row-2"]
    )
    assert result["refused"] == []
    assert case.project.timelines[-1].name == result["backupTimeline"]
    assert case.clip("row-3").uid == hand.uid
    assert case.clip("row-3").properties["ZoomX"] == 1.35
    next_baseline = update.planner.baselines.get(PROJECT, JOB)
    assert next_baseline and next_baseline.timeline_uid == case.timeline.uid
    assert next_baseline.folder != case.baseline


def test_app_apply_reports_partial_refusal(update: Harness) -> None:
    update.case.clip("row-2").properties["ZoomX"] = 1.25
    update.review(["row-1", "row-2"])
    assert update.run() == "updated"
    assert update.result["updated"] == ["row-1"]
    (refused,) = update.result["refused"]
    assert refused["rowId"] == "row-2"
    assert "reframed by hand" in refused["reason"]
    assert update.case.clip("row-2").properties["ZoomX"] == 1.25


@pytest.mark.parametrize("tampered_at", [None, "before apply", "before write"])
def test_app_apply_reuses_the_frozen_build_document(
    update: Harness,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    tampered_at: str | None,
) -> None:
    original = update.transport.data["documentJson"]
    projected = json.dumps({**json.loads(original), "title": "Prepared script"})
    build_document = tmp_path / "projected.json"
    build_document.write_text(projected)

    def prepare(
        options: update_timeline_cli.UpdateOptions, timings: StageTimings
    ) -> Any:
        assert options.script.read_text() == projected
        return update.case.prepare(options, timings)

    monkeypatch.setattr(update_timeline_cli, "prepare_current", prepare)
    update.review(["row-1"], build_document=build_document)
    plan_root = update.root / "update-plans" / update.plan_id
    assert (plan_root / "document.json").read_text() == original

    def tamper() -> None:
        (plan_root / "build-document.json").write_text(original)

    if tampered_at == "before apply":
        tamper()
    elif tampered_at == "before write":
        update.transport.on_write_check = tamper
    if tampered_at is not None:
        assert update.run() == "refused"
        assert update.result["reason"] == "plan_changed"
        assert update.case.resolve.saves == 0
    else:
        build_document.unlink()
        assert update.run() == "updated"
        assert update.result["updated"] == ["row-1"]


def test_app_apply_moves_an_unselected_row_with_its_own_safe_update(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case, planner, _ = _app_plan_case(
        tmp_path,
        monkeypatch,
        {"row-1": ("clip-row-1", 14), "row-2": ("new-picture-2", 10)},
    )
    update = Harness(tmp_path / "agent", case, planner)
    update.review(["row-1"])
    rows = {row["rowId"]: row for row in update.transport.plans[-1]["rows"]}
    assert rows["row-2"]["disposition"] == "will_update"
    assert "row-2" in rows["row-1"]["moves"]
    row2 = case.clip("row-2")
    before_picture, before_start = row2.GetName(), row2.start

    assert update.run() == "updated"
    assert update.result["updated"] == ["row-1"]
    assert [row["rowId"] for row in update.result["outOfSync"]] == ["row-2"]
    assert case.clip("row-2").start == before_start + 4
    assert case.clip("row-2").GetName() == before_picture


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ("script", "script_changed"),
        ("late script", "script_changed"),
        ("timeline", "timeline_changed"),
        ("baseline", "baseline_changed"),
        ("late baseline", "baseline_changed"),
        ("closed", "resolve_closed"),
        ("closed at connection", "resolve_closed"),
        ("digest", "plan_changed"),
    ],
)
def test_app_apply_refuses_stale_review(
    update: Harness, change: str, reason: str
) -> None:
    update.review("all_safe")
    data = update.transport.data
    if change == "script":
        data["documentJson"] += " "
        data["documentDigest"] = digest(data["documentJson"])
    elif change == "late script":
        update.transport.stale_on_write_check = True
    elif change == "timeline":
        update.case.clip("row-3").properties["ZoomX"] = 1.4
    elif change in {"baseline", "late baseline"}:
        path = update.case.baseline / "row-timeline-map.json"

        def change_baseline() -> None:
            path.write_bytes(path.read_bytes() + b" ")

        if change == "late baseline":
            update.transport.on_write_check = change_baseline
        else:
            change_baseline()
    elif change == "closed":
        update.planner.resolve_factory = lambda: None
        update.planner.apply_resolve_factory = lambda: None
    elif change == "closed at connection":
        # The connection can be gone during CLI preflight and back on the
        # next observation. Report what happened at the failed boundary.
        update.planner.apply_resolve_factory = lambda: None
    elif change == "digest":
        data["update"]["planDigest"] = digest("another review")
    assert update.run() == "refused"
    assert update.result["reason"] == reason
    assert update.case.resolve.saves == 0
    assert len(update.case.project.timelines) == 1
    assert not (
        update.root / "update-applies" / update.apply_id / "started.json"
    ).exists()


def test_app_apply_reports_unreadable_finishing_work(
    update: Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    missing_graph = update.case.clip("row-3").GetName()
    monkeypatch.setattr(
        Item,
        "GetNodeGraph",
        lambda item: None if item.GetName() == missing_graph else item,
    )
    update.review("all_safe")
    assert update.run() == "updated"
    assert "the number of colour nodes" not in update.result["kept"]
    assert (
        "the number of colour nodes (where Resolve returned it)"
        in update.result["kept"]
    )
    assert "the number of Fusion compositions" in update.result["kept"]
    assert (
        "the number of colour nodes (Resolve did not return this for every clip)"
        in (update.result["notChecked"])
    )


def test_app_apply_requires_local_permission_even_with_a_lease(update: Harness) -> None:
    update.review("all_safe")
    assert update.agent().run_one(update.apply_id) == "needs_action"
    assert update.transport.reports == [
        ("transport", "running", None, "native_authorization_pending")
    ]
    assert update.case.resolve.saves == 0
    assert update.transport.results == []
    assert update.run() == "updated"


def test_app_update_stops_after_uncertain_write_and_replays_only_the_report(
    update: Harness,
) -> None:
    update.review("all_safe")
    update.case.clip("row-2").finalize_ok = False
    assert update.run() == "stopped"
    assert update.result["reason"] == "write_unconfirmed"
    assert update.result["updated"] == []
    assert update.result["uncertain"] == ["row-1", "row-2"]
    assert update.result["backupAvailable"] is True
    saves = update.case.resolve.saves
    timelines = list(update.case.project.timelines)
    assert update.agent().run_one(update.apply_id) == "stopped"
    assert update.transport.results[0] == update.transport.results[1]
    assert update.case.resolve.saves == saves
    assert update.case.project.timelines == timelines


def test_app_restart_recovers_backup_and_leaves_partial_timeline_in_place(
    update: Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = update.case
    update.review("all_safe")
    add_take = Item.AddTake

    def crash(item: Item, *args: Any) -> bool:
        if item.uid == case.clip("row-2").uid:
            raise KeyboardInterrupt()
        return add_take(item, *args)

    with monkeypatch.context() as faults:
        faults.setattr(Item, "AddTake", crash)
        with pytest.raises(KeyboardInterrupt):
            update.run()

    partial, backup = case.project.timelines
    assert case.clip("row-1").GetName() == "new-picture-1"
    assert case.clip("row-2").GetName() != "new-picture-2"
    update.transport.epoch += 1
    assert update.agent().run_one(update.apply_id) == "stopped"
    assert update.result["backupTimeline"] == backup.name
    assert update.result["backupAvailable"] is True
    assert case.project.timelines == [partial, backup]

    # The person opens the backup in Resolve, then asks for a new plan.
    case.project.current = backup
    update.review("all_safe")
    assert update.transport.plans[-1]["baseline"]["timelineName"] == backup.name
    assert update.run() == "updated"
    assert update.result["updated"] == ["row-1", "row-2"]
    assert case.project.timelines[:2] == [partial, backup]
    assert partial.tracks["video", 1][1].GetName() != "new-picture-2"


@pytest.mark.parametrize("valid_successor", [True, False])
def test_app_restart_after_verification_checks_the_successor_before_reporting_success(
    update: Harness, monkeypatch: pytest.MonkeyPatch, valid_successor: bool
) -> None:
    case = update.case
    update.review("all_safe")

    def crash(path: Path, value: Any) -> None:
        if path.name == "update-report.json":
            raise KeyboardInterrupt()
        publish(path, value)

    with monkeypatch.context() as faults:
        faults.setattr(update_timeline_cli, "publish", crash)
        with pytest.raises(KeyboardInterrupt):
            update.run()

    original, backup = case.project.timelines
    assert case.clip("row-1").GetName() == "new-picture-1"
    assert case.clip("row-2").GetName() == "new-picture-2"
    started = json.loads(
        (update.root / "update-applies" / update.apply_id / "started.json").read_bytes()
    )
    successor = Path(started["output"])
    if not valid_successor:
        (successor / "row-timeline-map.json").write_text("{}")
    saves = case.resolve.saves
    update.transport.epoch += 1

    assert update.agent().run_one(update.apply_id) == (
        "updated" if valid_successor else "stopped"
    )
    assert update.result["updated"] == (["row-1", "row-2"] if valid_successor else [])
    assert update.result["backupTimeline"] == backup.name
    baseline = update.planner.baselines.get(PROJECT, JOB)
    assert baseline and baseline.timeline_uid == (
        original.uid if valid_successor else backup.uid
    )
    if valid_successor:
        assert update.result["uncertain"] == []
        assert update.result["backupAvailable"] is False
        assert baseline.folder == successor
    assert case.resolve.saves == saves
    assert case.project.timelines == [original, backup]
