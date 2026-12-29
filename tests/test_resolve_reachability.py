"""Settings status uses the native owner, but never reads lists or touches a project."""

import json
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from vera_timeline_agent import build_timeline_once
from vera_timeline_agent.build_jobs import NeedsAction
from vera_timeline_agent.resolve_inventory import check_reachability
from vera_timeline_agent.resolve_inventory_cli import main
from vera_timeline_agent.resolve_inventory_native import NativeResolve


class IdentityOnly:
    def GetVersion(self) -> list[object]:
        return [21, 2, 1, 7, ""]

    def GetProductName(self) -> str:
        return "DaVinci Resolve Studio"


@pytest.fixture
def native(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> NativeResolve:
    monkeypatch.setattr(NativeResolve, "running", lambda _: True)
    monkeypatch.setattr(
        build_timeline_once, "_external_resolve", lambda _: IdentityOnly()
    )

    @contextmanager
    def owner() -> Iterator[None]:
        yield

    monkeypatch.setattr(build_timeline_once, "exclusive_resolve_build", owner)
    return NativeResolve(tmp_path)


def test_status_only_native_and_cli(
    native: NativeResolve, capsys: pytest.CaptureFixture[str]
) -> None:
    result = check_reachability(native)
    assert (result.outcome, result.edition, result.version) == (
        "checked",
        "studio",
        "21.2.1.7",
    )
    assert result.lists is None and not result.items
    assert (
        main(["status"], port=native, now=lambda: datetime(2026, 12, 28, tzinfo=UTC))
        == 0
    )
    assert json.loads(capsys.readouterr().out) == {
        "outcome": "checked",
        "edition": "studio",
        "version": "21.2.1.7",
        "checkedAt": "2026-12-28T00:00:00.000Z",
    }


@pytest.mark.parametrize(
    "installed,running,expected",
    [(False, True, "not_found"), (True, False, "not_running")],
)
def test_no_connection_when_closed_or_missing(
    native: NativeResolve,
    monkeypatch: pytest.MonkeyPatch,
    installed: bool,
    running: bool,
    expected: str,
) -> None:
    monkeypatch.setattr(NativeResolve, "installed", lambda _: installed)
    monkeypatch.setattr(NativeResolve, "running", lambda _: running)

    def forbidden(*_: object) -> Any:
        pytest.fail("must not connect")

    monkeypatch.setattr(build_timeline_once, "_external_resolve", forbidden)
    assert check_reachability(native).outcome == expected


def test_busy_refuses_connection(
    native: NativeResolve, monkeypatch: pytest.MonkeyPatch
) -> None:
    @contextmanager
    def held() -> Iterator[None]:
        raise NeedsAction("held")
        yield

    def forbidden(*_: object) -> Any:
        pytest.fail("must not connect while held")

    monkeypatch.setattr(build_timeline_once, "exclusive_resolve_build", held)
    monkeypatch.setattr(build_timeline_once, "_external_resolve", forbidden)
    assert check_reachability(native).outcome == "busy"


def test_unreachable_and_malformed(
    native: NativeResolve, monkeypatch: pytest.MonkeyPatch
) -> None:
    def missing(*_: object) -> Any:
        raise NeedsAction("no connection")

    monkeypatch.setattr(build_timeline_once, "_external_resolve", missing)
    assert check_reachability(native).outcome == "no_connection"
    monkeypatch.setattr(build_timeline_once, "_external_resolve", lambda _: object())
    assert check_reachability(native).outcome == "no_connection"


def test_shutdown_releases_owner(
    native: NativeResolve, monkeypatch: pytest.MonkeyPatch
) -> None:
    events: list[str] = []

    class Quitting(IdentityOnly):
        def GetVersion(self) -> list[object]:
            if "version" in events:
                return []
            events.append("version")
            return super().GetVersion()

    @contextmanager
    def owner() -> Iterator[None]:
        events.append("enter")
        try:
            yield
        finally:
            events.append("exit")

    monkeypatch.setattr(build_timeline_once, "exclusive_resolve_build", owner)
    monkeypatch.setattr(build_timeline_once, "_external_resolve", lambda _: Quitting())
    assert check_reachability(native).outcome == "no_connection"
    assert events == ["enter", "version", "exit"]
