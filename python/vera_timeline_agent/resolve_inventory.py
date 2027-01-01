"""What DaVinci Resolve on this Mac offers, and which items passed a test (#1317).

Nothing here calls Resolve. ``resolve_inventory_native`` is the thin layer that
does; it returns raw answers through the two protocols below, and every decision
about those answers is made and tested here.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import unicodedata
import zipfile
import zlib
from collections.abc import Callable, Iterable, Mapping, Sequence
from contextlib import AbstractContextManager
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from functools import partial
from pathlib import Path, PurePosixPath
from typing import Any, Literal, Protocol

from .lower_third_native import LOWER_THIRD_TEMPLATE_REVISION
from .quote_template_registry import required_quote_fields

REPORT_VERSION = "vera-resolve-inventory/v1"
Kind = Literal[
    "builtin_transition", "fusion_transition", "title_template", "render_preset"
]
KINDS: tuple[Kind, ...] = (
    "builtin_transition",
    "fusion_transition",
    "title_template",
    "render_preset",
)
# Resolve can't list its built-in transitions (RK-40), so VERA asks about the
# ones it has seen applied. The first two ids are already saved in scripts.
BUILTIN_TRANSITIONS: tuple[tuple[str, str], ...] = (
    ("resolve/native/simple/cross-dissolve", "Cross Dissolve"),
    ("resolve/native/simple/13", "Edge Wipe"),
    ("resolve/native/simple/push", "Push"),
)
# A preset for one of these can send its render to an online account. The last
# two are ordinary words, so they count only the way Resolve's own presets use
# them: as the whole name, or before " - " ("Presentations", "Replay - 1080p").
_SHARING = re.compile(
    r"(?:(?<![a-z])(?:youtube|vimeo|tiktok|twitter|facebook|dropbox|frame\.?io)"
    r"(?![a-z])"
    r"|^\s*(?:presentations?|replay)\s*(?:$|\s-\s))",
    re.IGNORECASE,
)
_MAX_SETTING_BYTES = 32 * 1024 * 1024
# The server refuses a report over 2,000 items or 512 KiB.
_MAX_ITEMS = 2_000
_MAX_ITEM_BYTES = 480 * 1024
# What reading a missing, damaged or locked template or pack can raise.
_UNREADABLE = (OSError, RuntimeError, ValueError, EOFError, zlib.error)
_UNREADABLE_PACK = (*_UNREADABLE, zipfile.BadZipFile)
# Resolve takes a template bundle under either name; both are zip archives.
_BUNDLES = {".drfx", ".zip"}

# The transition test joins two 72-frame clips at frame 72 with a centered
# 24-frame transition, the geometry RK-40 and RK-41 measured.
TEST_TRANSITION_SPAN = (60, 84)


class ResolveUnavailable(RuntimeError):
    """Resolve could not be asked. The last list stays as it is."""

    def __init__(self, outcome: Literal["no_connection", "busy"]) -> None:
        self.outcome = outcome
        super().__init__(outcome)


class TestNotRun(RuntimeError):
    """The test could not be completed, so it proves nothing about the item."""

    __test__ = False


class ItemRefused(RuntimeError):
    """Resolve answered, and the answer means this item doesn't work here."""

    def __init__(self, reason: str) -> None:
        self.reason = reason
        super().__init__(reason)


@dataclass(frozen=True)
class TemplateRoot:
    path: Path
    # Resolve's own folder: unless its template pack is read, the list is short.
    bundled: bool = False


@dataclass(frozen=True)
class TransitionReading:
    accepted: bool
    name: object = None
    start: object = None
    end: object = None
    fusion_comps: object = None


@dataclass(frozen=True)
class PresetReading:
    loaded: bool
    job_status: object = None
    file_suffix: str = ""
    file_head: bytes = b""


class ResolveSession(Protocol):
    """Raw answers from one live connection. No interpretation belongs there."""

    def product_name(self) -> object: ...
    def version(self) -> object: ...
    def render_preset_names(self) -> object:
        """The list Resolve returns, or None when no project is open."""

    def export_render_preset(self, name: str) -> bytes | None: ...


class ResolvePort(Protocol):
    def installed(self) -> bool: ...
    def running(self) -> bool: ...
    def template_roots(self) -> Sequence[TemplateRoot]: ...
    def session(self) -> AbstractContextManager[ResolveSession]: ...

    # Each test uses its own throwaway project.
    def test_transition(self, category: str, name: str) -> TransitionReading: ...
    def test_preset(self, name: str) -> PresetReading: ...
    def test_title(self, setting: bytes, profile: Mapping[str, Any] | None) -> None:
        """Place and fill it. ``None`` means the pinned lower third."""


@dataclass(frozen=True)
class Item:
    id: str
    kind: Kind
    name: str
    fingerprint: str | None = None
    unsupported: str | None = None
    missing: tuple[str, ...] = ()
    # Local only: Resolve's exact spelling and the template bytes' location.
    native_name: str = ""
    setting: tuple[Path, str | None] | None = None


@dataclass(frozen=True)
class ListState:
    status: Literal["complete", "partial", "unavailable"]
    reason: str | None = None


@dataclass(frozen=True)
class Inventory:
    outcome: Literal["checked", "not_running", "not_found", "no_connection", "busy"]
    edition: str = ""
    version: str = ""
    lists: Mapping[Kind, ListState] | None = None
    items: tuple[Item, ...] = ()


def _sha(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def _display_name(raw: str) -> str:
    text = unicodedata.normalize("NFC", raw)
    text = "".join(
        " " if unicodedata.category(ch) in {"Cc", "Cs", "Zl", "Zp"} else ch
        for ch in text
    ).strip()
    return text[:100].strip() or "Unnamed"


def _item_id(prefix: str, name: str, identity: str) -> str:
    """Readable, and stable for the same template path or preset name anywhere."""
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    slug = re.sub(r"[^a-z0-9]+", "-", plain.lower()).strip("-")[:40].strip("-")
    key = unicodedata.normalize("NFC", identity).encode("utf-8", "surrogatepass")
    digest = hashlib.sha256(key).hexdigest()[:12]
    return f"resolve/{prefix}/{slug + '-' if slug else ''}{digest}"


# --- Templates on disk ------------------------------------------------------

_FOLDERS: Mapping[str, tuple[Kind, str]] = {
    "Edit/Transitions": ("fusion_transition", "fusion/transition"),
    "Edit/Titles": ("title_template", "fusion/title"),
}
_CONTROL = re.compile(r"(\w+)\s*=\s*InstanceInput\s*\{([^{}]*)\}")
_CONTROL_NAME = re.compile(r'\bName\s*=\s*"([^"]*)"')
_QUOTE_CONTROL_NAMES: Mapping[str, tuple[str, ...]] = {
    "quote": ("quote",),
    "speaker": ("speaker",),
    "speakerName": ("speakername", "name"),
    "speakerTitle": ("speakertitle", "title"),
    "citation": ("citation",),
    "italicStart": ("italicstart",),
    "italicEnd": ("italicend",),
}


def _why_title_unusable(
    data: bytes, profiles: Mapping[str, Mapping[str, Any]]
) -> tuple[str | None, tuple[str, ...]]:
    """VERA fills only titles whose exact fields it knows (#647)."""
    revision = _sha(data)
    if revision == LOWER_THIRD_TEMPLATE_REVISION or revision in profiles:
        return None, ()
    published: set[str] = set()
    for key, body in _CONTROL.findall(data.decode("utf-8", "replace")):
        label = _CONTROL_NAME.search(body)
        for text in (key, label.group(1) if label else ""):
            published.add(re.sub(r"[^a-z0-9]", "", text.lower()))
    fields = {
        field: names
        for field, names in _QUOTE_CONTROL_NAMES.items()
        if published.intersection(names)
    }
    if "quote" not in fields:
        return "no_field_map", ()
    missing = tuple(sorted(required_quote_fields(fields) - set(fields)))
    return ("no_field_map", missing) if missing else ("quote_not_installed", ())


def _template(
    relative: str,
    read: Callable[[], bytes],
    source: tuple[Path, str | None],
    profiles: Mapping[str, Mapping[str, Any]],
    bundle: str | None = None,
) -> Item | None:
    path = PurePosixPath(relative)
    folder = "/".join(path.parts[:2])
    if (
        folder not in _FOLDERS
        or len(path.parts) < 3
        or path.suffix != ".setting"
        or path.name.startswith(".")
        or "__MACOSX" in path.parts
    ):
        return None
    kind, prefix = _FOLDERS[folder]
    # Bundles often hold the same path inside, so theirs starts with the bundle.
    # A loose file's id must never change: scripts and test results may hold it.
    identity = relative if bundle is None else f"{bundle}\0{relative}"
    item = Item(
        _item_id(prefix, path.stem, identity),
        kind,
        _display_name(path.stem),
        native_name=path.stem,
        setting=source,
    )
    try:
        data = read()
    except _UNREADABLE_PACK:
        return replace(item, unsupported="file_unreadable")
    why, missing = (
        _why_title_unusable(data, profiles) if kind == "title_template" else (None, ())
    )
    return replace(item, fingerprint=_sha(data), unsupported=why, missing=missing)


def _bounded(data: bytes) -> bytes:
    if len(data) > _MAX_SETTING_BYTES:
        raise ValueError("template file is too large")
    return data


def _read_file(path: Path) -> bytes:
    with path.open("rb") as stream:
        return _bounded(stream.read(_MAX_SETTING_BYTES + 1))


def _read_member(pack: Path, name: str) -> bytes:
    with zipfile.ZipFile(pack) as archive, archive.open(name) as stream:
        return _bounded(stream.read(_MAX_SETTING_BYTES + 1))


def read_setting(item: Item) -> bytes:
    """Read a listed template again and refuse it if it changed meanwhile."""
    if item.setting is None:
        raise TestNotRun("this item has no template file")
    path, member = item.setting
    try:
        data = _read_file(path) if member is None else _read_member(path, member)
    except _UNREADABLE_PACK as error:
        raise TestNotRun("the template file can't be read") from error
    if _sha(data) != item.fingerprint:
        raise TestNotRun("the template file changed during the test")
    return data


def scan_templates(
    roots: Iterable[TemplateRoot], profiles: Mapping[str, Mapping[str, Any]]
) -> tuple[list[Item], bool]:
    """Every Edit-page transition and title file, and whether all were readable."""
    found: list[Item] = []
    complete = True

    def failed(_error: OSError) -> None:
        nonlocal complete
        complete = False

    for root in roots:
        pack_read = False
        if not root.path.is_dir():
            complete = complete and not (root.bundled or os.path.lexists(root.path))
            continue
        # People keep template packs on other drives behind links, so follow
        # them, but enter each real folder once.
        visited = {os.path.realpath(root.path)}
        for directory, folders, names in os.walk(
            root.path, onerror=failed, followlinks=True
        ):
            entered = []
            for folder in sorted(folders):
                real = os.path.realpath(Path(directory, folder))
                if real not in visited:
                    visited.add(real)
                    entered.append(folder)
            folders[:] = entered
            for name in sorted(names):
                path = Path(directory, name)
                if path.is_symlink() and not path.exists():
                    # Its drive may only be unplugged.
                    complete = False
                    continue
                relative = path.relative_to(root.path).as_posix()
                if path.suffix.lower() in _BUNDLES:
                    try:
                        with zipfile.ZipFile(path) as archive:
                            members = sorted(archive.namelist())
                    except _UNREADABLE_PACK:
                        complete = False
                        continue
                    # A .zip without templates can't stand in for Resolve's pack.
                    pack_read = pack_read or path.suffix.lower() == ".drfx"
                    for member in members:
                        item = _template(
                            member,
                            partial(_read_member, path, member),
                            (path, member),
                            profiles,
                            relative,
                        )
                        if item:
                            pack_read = True
                            found.append(item)
                    continue
                item = _template(
                    relative,
                    partial(_read_file, path),
                    (path, None),
                    profiles,
                )
                if item:
                    found.append(item)
        complete = complete and (pack_read or not root.bundled)
    return _without_duplicates(found), complete


def _without_duplicates(found: Sequence[Item]) -> list[Item]:
    """Resolve is asked for a transition by name alone, so two different files
    sharing a name can't be told apart. Identical copies are one item."""
    prints: dict[tuple[Kind, str], set[str | None]] = {}
    for item in found:
        key = item.id if item.kind == "title_template" else item.native_name
        prints.setdefault((item.kind, key), set()).add(item.fingerprint)
    result: dict[str, Item] = {}
    for item in found:
        key = item.id if item.kind == "title_template" else item.native_name
        if len(prints[item.kind, key]) > 1:
            item = replace(item, unsupported="name_not_unique", missing=())
        result.setdefault(item.id, item)
    return list(result.values())


# --- Asking Resolve ---------------------------------------------------------


def _resolve_version(answer: object) -> str:
    """GetVersion returns [major, minor, patch, build, suffix]."""
    if (
        not isinstance(answer, (list, tuple))
        or len(answer) != 5
        or any(type(value) is not int or value < 0 for value in answer[:4])
    ):
        raise ResolveUnavailable("no_connection")
    return ".".join(str(value) for value in answer[:4])


def check_reachability(port: ResolvePort) -> Inventory:
    """Only native identity, under the same exclusive owner as inventory/Build.

    No preset exports, project access or template scans. This is not a list report.
    """
    try:
        if not port.installed():
            return Inventory("not_found")
        if not port.running():
            return Inventory("not_running")
        with port.session() as session:
            version = _resolve_version(session.version())
            product = session.product_name()
            if not isinstance(product, str) or "resolve" not in product.casefold():
                raise ResolveUnavailable("no_connection")
            if _resolve_version(session.version()) != version:
                raise ResolveUnavailable("no_connection")
            return Inventory(
                "checked",
                "studio" if "studio" in product.casefold() else "free",
                version,
            )
    except ResolveUnavailable as error:
        return Inventory(error.outcome)
    except Exception:
        return Inventory("no_connection")


def _read_presets(session: ResolveSession) -> tuple[list[Item], ListState]:
    try:
        names = session.render_preset_names()
    except Exception:
        return [], ListState("unavailable", "read_failed")
    if names is None:
        return [], ListState("unavailable", "no_open_project")
    # Resolve ships with presets. An empty or odd answer is a failed reading and
    # must not turn into "every preset is gone".
    if (
        not isinstance(names, (list, tuple))
        or not names
        or any(not isinstance(name, str) or not name for name in names)
    ):
        return [], ListState("unavailable", "read_failed")
    items: list[Item] = []
    for name in dict.fromkeys(names):
        fingerprint = None
        unsupported = "may_upload" if _SHARING.search(name) else None
        try:
            exported = session.export_render_preset(name)
        except Exception:
            exported = None
        if exported:
            fingerprint = _sha(exported)
        else:
            # Without it VERA couldn't notice a later edit to a tested preset.
            unsupported = unsupported or "preset_unreadable"
        items.append(
            Item(
                _item_id("render-preset", name, name),
                "render_preset",
                _display_name(name),
                fingerprint,
                unsupported,
                native_name=name,
            )
        )
    return items, ListState("complete")


def check(port: ResolvePort, profiles: Mapping[str, Mapping[str, Any]]) -> Inventory:
    """Read what Resolve offers. This never changes a project."""
    try:
        if not port.installed():
            return Inventory("not_found")
        # Look before connecting: a closed Resolve must never be started by a check.
        if not port.running():
            return Inventory("not_running")
        with port.session() as session:
            try:
                version = _resolve_version(session.version())
                product = session.product_name()
                presets, preset_state = _read_presets(session)
                # Resolve quitting half-way must not look like an empty library.
                if _resolve_version(session.version()) != version:
                    raise ResolveUnavailable("no_connection")
            except ResolveUnavailable:
                raise
            except Exception as error:
                raise ResolveUnavailable("no_connection") from error
    except ResolveUnavailable as error:
        return Inventory(error.outcome)
    if not isinstance(product, str) or "resolve" not in product.casefold():
        return Inventory("no_connection")
    templates, readable = scan_templates(port.template_roots(), profiles)
    template_state = (
        ListState("complete") if readable else ListState("partial", "folder_unreadable")
    )
    builtins = [
        Item(item_id, "builtin_transition", name, native_name=name)
        for item_id, name in BUILTIN_TRANSITIONS
    ]
    return Inventory(
        "checked",
        "studio" if "studio" in product.casefold() else "free",
        version,
        {
            "builtin_transition": ListState("partial", "no_enumeration"),
            "fusion_transition": template_state,
            "title_template": template_state,
            "render_preset": preset_state,
        },
        (*builtins, *templates, *presets),
    )


# --- Testing one item -------------------------------------------------------


def judge_transition(kind: Kind, name: str, reading: TransitionReading) -> None:
    """Resolve can report success and still place something else (RK-41)."""
    if not reading.accepted:
        raise ItemRefused("not_accepted")
    if type(reading.fusion_comps) is not int:
        raise TestNotRun("Resolve didn't say what kind of transition it placed")
    # Built-in and Fusion transitions share names; only one kind has a comp.
    if reading.name != name or (reading.fusion_comps > 0) != (
        kind == "fusion_transition"
    ):
        raise ItemRefused("not_accepted")
    if (reading.start, reading.end) != TEST_TRANSITION_SPAN:
        raise ItemRefused("wrong_placement")


def judge_preset(reading: PresetReading) -> None:
    if not reading.loaded:
        raise ItemRefused("preset_not_loaded")
    if reading.job_status == "Cancelled":
        raise TestNotRun("the test render was cancelled")
    if reading.job_status != "Complete":
        raise ItemRefused("render_failed")
    # MOV shares MP4's container layout; only its brand tells them apart.
    head = reading.file_head
    if (
        reading.file_suffix.lower() != ".mp4"
        or head[4:8] != b"ftyp"
        or len(head) < 12
        or head[8:12] == b"qt  "
    ):
        raise ItemRefused("not_mp4")


def run_test(
    port: ResolvePort,
    inventory: Inventory,
    item: Item,
    profiles: Mapping[str, Mapping[str, Any]],
    now: Callable[[], datetime],
) -> dict[str, Any]:
    """Test one item in a throwaway project and return the result to remember.

    ``TestNotRun`` or ``ResolveUnavailable`` means nothing may be remembered.
    """
    if inventory.outcome != "checked":
        raise TestNotRun("Resolve must be open and answering")
    if item.unsupported:
        raise TestNotRun(f"VERA can't use this item: {item.unsupported}")
    reason: str | None = None
    try:
        if item.kind == "render_preset":
            judge_preset(port.test_preset(item.native_name))
        elif item.kind == "title_template":
            setting = read_setting(item)
            port.test_title(setting, profiles.get(item.fingerprint or ""))
        else:
            category = "simple" if item.kind == "builtin_transition" else "fusion"
            judge_transition(
                item.kind,
                item.native_name,
                port.test_transition(category, item.native_name),
            )
    except ItemRefused as error:
        reason = error.reason
    except (ResolveUnavailable, TestNotRun):
        raise
    except Exception as error:
        # An unexpected failure is about the test, not about the item.
        raise TestNotRun(f"the test stopped early: {error}") from error
    return {
        "outcome": "passed" if reason is None else "failed",
        "reason": reason,
        "testedAt": timestamp(now()),
        "resolveVersion": inventory.version,
        "fingerprint": item.fingerprint,
    }


# --- Results remembered on this Mac, and the report -------------------------


def timestamp(value: datetime) -> str:
    if value.tzinfo is None:
        raise ValueError("a time zone is required")
    text = value.astimezone(UTC).isoformat(timespec="milliseconds")
    return text.replace("+00:00", "Z")


class RememberedTests:
    """The last test of each item on this Mac. Losing this file is safe: items
    go back to "not tested"."""

    def __init__(self, path: Path) -> None:
        self._path = path

    def read(self) -> dict[str, dict[str, Any]]:
        try:
            value = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        if not isinstance(value, dict):
            return {}
        fields = {"outcome", "reason", "testedAt", "resolveVersion", "fingerprint"}
        return {
            key: test
            for key, test in value.items()
            if isinstance(test, dict)
            and set(test) == fields
            and test["outcome"] in ("passed", "failed")
            and isinstance(test["testedAt"], str)
        }

    def remember(self, item_id: str, test: Mapping[str, Any]) -> None:
        tests = {**self.read(), item_id: dict(test)}
        self._path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        descriptor, name = tempfile.mkstemp(dir=self._path.parent, prefix=".tests-")
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
                json.dump(tests, stream, indent=2, sort_keys=True)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(name, self._path)
        except BaseException:
            Path(name).unlink(missing_ok=True)
            raise


def build_report(
    inventory: Inventory,
    tests: Mapping[str, Mapping[str, Any]],
    *,
    check_id: str,
    checked_at: datetime,
) -> dict[str, Any]:
    """The message sent to VERA. It carries no path and no raw error text."""
    checked = timestamp(checked_at)
    # After a clock change a test can seem to come from the future. Leave it out.
    tests = {key: test for key, test in tests.items() if test["testedAt"] <= checked}
    report: dict[str, Any] = {
        "schemaVersion": REPORT_VERSION,
        "checkId": check_id,
        "checkedAt": checked,
        "outcome": inventory.outcome,
        "resolve": None,
        "lists": None,
        "items": None,
    }
    if inventory.outcome != "checked" or inventory.lists is None:
        return report
    entries = {
        item.id: {
            "id": item.id,
            "kind": item.kind,
            "name": item.name,
            "fingerprint": item.fingerprint,
            "unsupported": (
                {"code": item.unsupported, "missing": list(item.missing)}
                if item.unsupported
                else None
            ),
            "test": dict(tests[item.id]) if item.id in tests else None,
        }
        for item in inventory.items
    }
    # If they don't all fit, keep the usable ones and prove nothing gone.
    kept: set[str] = set()
    cut: set[Kind] = set()
    size = 0
    for item in sorted(
        inventory.items,
        # Titles are the bulk of a large library, so unusable ones go first.
        key=lambda item: (item.unsupported is not None, item.kind == "title_template"),
    ):
        size += len(json.dumps(entries[item.id])) + 1
        if len(kept) < _MAX_ITEMS and size <= _MAX_ITEM_BYTES:
            kept.add(item.id)
        else:
            cut.add(item.kind)
    report["resolve"] = {"edition": inventory.edition, "version": inventory.version}
    report["lists"] = {
        kind: (
            {"status": "partial", "reason": "too_many_items"}
            if kind in cut
            else {"status": state.status, "reason": state.reason}
        )
        for kind, state in inventory.lists.items()
    }
    report["items"] = [entry for key, entry in entries.items() if key in kept]
    return report
