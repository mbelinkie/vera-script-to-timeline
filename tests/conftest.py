"""Repository-local pytest import setup."""

from __future__ import annotations

import sys
from collections.abc import Callable
from datetime import UTC, datetime, tzinfo
from pathlib import Path

import pytest

REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
if str(REPOSITORY_ROOT) not in sys.path:
    sys.path.insert(0, str(REPOSITORY_ROOT))


@pytest.fixture
def fish_clock(monkeypatch: pytest.MonkeyPatch) -> Callable[[datetime], None]:
    """Use an explicit clock for offline tests of the time-limited Fish offer."""
    from vera_timeline_agent.narration import fish

    def set_time(instant: datetime) -> None:
        class FrozenDateTime(datetime):
            @classmethod
            def now(cls, tz: tzinfo | None = None) -> datetime:
                if tz is None:
                    return instant.astimezone().replace(tzinfo=None)
                return instant.astimezone(tz)

        monkeypatch.setattr(fish, "datetime", FrozenDateTime)

    set_time(datetime(2026, 11, 30, 23, 59, 59, tzinfo=UTC))
    return set_time


@pytest.fixture(autouse=True)
def isolated_native_ownership(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Offline tests must never inspect or acquire the Mac's real native owner."""
    from vera_timeline_agent import resolve_native_owner as owner

    root = tmp_path / "native-ownership"
    for name, path in {
        "OWNER_LOCK_PATH": root / "owner.lock",
        "PARENT_ACTIVE_PATH": root / "active.json",
        "ISSUE328_ACTIVE_PATH": root / "issue328.active.json",
    }.items():
        monkeypatch.setattr(owner, name, path)
    monkeypatch.delenv("VERA_NATIVE_OWNER_FD", raising=False)
