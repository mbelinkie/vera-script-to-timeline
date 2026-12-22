"""#1317: decisions about Resolve's answers, against example answers.

The examples are written by hand (see their ``provenance``). They prove VERA's
handling of such answers, not that Resolve gives them.
"""

from __future__ import annotations

import json
import zipfile
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

import pytest
from vera_timeline_agent import resolve_inventory_cli as cli
from vera_timeline_agent.quote_template_registry import ev24_profile
from vera_timeline_agent.resolve_inventory import (
    BUILTIN_TRANSITIONS,
    Inventory,
    Item,
    ItemRefused,
    PresetReading,
    RememberedTests,
    ResolveUnavailable,
    TemplateRoot,
    TestNotRun,
    TransitionReading,
    build_report,
    check,
    judge_preset,
    judge_transition,
    run_test,
    scan_templates,
)

DATA = Path(__file__).parent / "data/resolve_inventory"
LOWER_THIRD = (
    Path(__file__).parents[1]
    / "packages/contracts/assets/ev24-lower-third/EV24 Lower Third.setting"
)
NOW = datetime(2026, 12, 22, 16, 0, tzinfo=UTC)
CHECK_ID = "11111111-2222-4333-8444-555555555555"
PROFILES = {ev24_profile()["settingSha256"]: ev24_profile()}


def title(*controls: str) -> bytes:
    inputs = ", ".join(
        f'{name} = InstanceInput {{ SourceOp = "Text1", Name = "{name}", }}'
        for name in controls
    )
    return f"{{ Tools = ordered() {{ T = MacroOperator {{ {inputs} }} }} }}".encode()


class ExampleResolve:
    """Plays back answers. Set ``answers`` keys to change what Resolve says."""

    def __init__(self, roots: Sequence[TemplateRoot] = ()) -> None:
        self.answers = json.loads((DATA / "answers.json").read_text(encoding="utf-8"))
        self.roots = roots
        self.connected = 0
        self.unavailable: ResolveUnavailable | None = None
        self.versions: list[object] = []
        self.title_error: Exception | None = None

    def installed(self) -> bool:
        return bool(self.answers["installed"])

    def running(self) -> bool:
        return bool(self.answers["running"])

    def template_roots(self) -> Sequence[TemplateRoot]:
        return self.roots

    @contextmanager
    def session(self) -> Iterator[ExampleResolve]:
        self.connected += 1
        if self.unavailable:
            raise self.unavailable
        yield self

    def product_name(self) -> object:
        return self.answers["productName"]

    def version(self) -> object:
        return self.versions.pop(0) if self.versions else self.answers["version"]

    def render_preset_names(self) -> object:
        return self.answers["renderPresets"]

    def export_render_preset(self, name: str) -> bytes | None:
        text = self.answers["presetExports"].get(name)
        return text.encode() if text else None

    def test_transition(self, category: str, name: str) -> TransitionReading:
        return TransitionReading(
            **self.answers["transitionTests"][f"{category}/{name}"]
        )

    def test_preset(self, name: str) -> PresetReading:
        answer = dict(self.answers["presetTests"][name])
        answer["file_head"] = bytes.fromhex(answer["file_head"])
        return PresetReading(**answer)

    def test_title(self, setting: bytes, profile: Mapping[str, Any] | None) -> None:
        if self.title_error:
            raise self.title_error


@pytest.fixture
def templates(tmp_path: Path) -> list[TemplateRoot]:
    user, app = tmp_path / "user", tmp_path / "app"
    titles = user / "Edit/Titles/Harbor"
    titles.mkdir(parents=True)
    (titles / "Harbor Quote Card.setting").write_bytes(
        title("Quote", "Speaker", "ItalicStart")
    )
    (titles / "Harbor Name Strap.setting").write_bytes(title("Name", "Role"))
    (titles / "Ready Quote.setting").write_bytes(
        title("Quote", "Name", "Title", "Citation", "ItalicStart", "ItalicEnd")
    )
    (titles / "EV24 Lower Third.setting").write_bytes(LOWER_THIRD.read_bytes())
    (user / "Edit/Transitions").mkdir()
    (user / "Edit/Transitions/Whip Pan.setting").write_bytes(b"whip")
    (user / "Fusion/Tools").mkdir(parents=True)
    (user / "Fusion/Tools/Ignored.setting").write_bytes(b"not an Edit template")
    app.mkdir()
    with zipfile.ZipFile(app / "Templates.drfx", "w") as pack:
        pack.writestr("Edit/Transitions/Cross Dissolve.setting", "bundled")
        pack.writestr("Edit/Generators/Ignored.setting", "generator")
        pack.writestr("__MACOSX/Edit/Transitions/._Cross Dissolve.setting", "junk")
    return [TemplateRoot(user), TemplateRoot(app, required=True)]


def named(inventory: Inventory, name: str, kind: str) -> Item:
    (item,) = [i for i in inventory.items if (i.name, i.kind) == (name, kind)]
    return item


def test_report_matches_the_message_the_server_test_accepts(
    templates: list[TemplateRoot],
) -> None:
    """The same golden file is posted to the real handler by the TypeScript test."""
    port = ExampleResolve(templates)
    inventory = check(port, PROFILES)
    tests = {}
    for name, kind in (
        ("Cross Dissolve", "builtin_transition"),
        ("Push", "builtin_transition"),
        ("Whip Pan", "fusion_transition"),
        ("EV24 Lower Third", "title_template"),
        ("H.264 Master", "render_preset"),
        ("ProRes 422 HQ", "render_preset"),
    ):
        item = named(inventory, name, kind)
        tests[item.id] = run_test(port, inventory, item, PROFILES, lambda: NOW)
    report = build_report(
        inventory, tests, check_id=CHECK_ID, checked_at=NOW + timedelta(minutes=1)
    )
    golden = DATA / "report.golden.json"
    assert report == json.loads(golden.read_text(encoding="utf-8"))


def test_built_in_and_fusion_effects_with_one_name_stay_apart(
    templates: list[TemplateRoot],
) -> None:
    inventory = check(ExampleResolve(templates), PROFILES)
    crosses = [item for item in inventory.items if item.name == "Cross Dissolve"]
    assert {item.kind for item in crosses} == {
        "builtin_transition",
        "fusion_transition",
    }
    assert len({item.id for item in crosses}) == 2
    # Ids already saved in scripts must never change.
    assert [item_id for item_id, _ in BUILTIN_TRANSITIONS[:2]] == [
        "resolve/native/simple/cross-dissolve",
        "resolve/native/simple/13",
    ]


def test_a_closed_resolve_is_never_contacted() -> None:
    port = ExampleResolve()
    port.answers["running"] = False
    assert check(port, PROFILES) == Inventory("not_running")
    port.answers["installed"] = False
    assert check(port, PROFILES) == Inventory("not_found")
    assert port.connected == 0


def test_unusable_answers_never_become_an_empty_list() -> None:
    outcomes: tuple[Literal["busy", "no_connection"], ...] = ("busy", "no_connection")
    for outcome in outcomes:
        port = ExampleResolve()
        port.unavailable = ResolveUnavailable(outcome)
        assert check(port, PROFILES) == Inventory(outcome)
    for version in (None, "21.2.0", [21, 2, 0], [21, 2, 0, True, ""]):
        port = ExampleResolve()
        port.answers["version"] = version
        assert check(port, PROFILES).outcome == "no_connection"
    # Resolve quit while VERA was reading.
    port = ExampleResolve()
    port.versions = [[21, 2, 0, 6, ""], None]
    assert check(port, PROFILES).outcome == "no_connection"


@pytest.mark.parametrize(
    ("answer", "reason"),
    [
        (None, "no_open_project"),
        ([], "read_failed"),
        ("H.264 Master", "read_failed"),
        ([{"PresetName": "H.264 Master"}], "read_failed"),
    ],
)
def test_presets_that_cannot_be_read_are_not_reported_gone(
    answer: object, reason: str
) -> None:
    port = ExampleResolve()
    port.answers["renderPresets"] = answer
    inventory = check(port, PROFILES)
    assert inventory.outcome == "checked" and inventory.lists is not None
    state = inventory.lists["render_preset"]
    assert (state.status, state.reason) == ("unavailable", reason)
    assert not [item for item in inventory.items if item.kind == "render_preset"]


def test_templates_vera_cannot_fill_say_which_quote_fields_are_missing(
    templates: list[TemplateRoot],
) -> None:
    inventory = check(ExampleResolve(templates), PROFILES)
    why = {
        item.name: (item.unsupported, item.missing)
        for item in inventory.items
        if item.kind == "title_template"
    }
    assert why == {
        "Harbor Quote Card": ("no_field_map", ("citation", "italicEnd")),
        "Harbor Name Strap": ("no_field_map", ()),
        "Ready Quote": ("quote_not_installed", ()),
        "EV24 Lower Third": (None, ()),
    }
    # The same file counts as fillable once #647 has installed its exact bytes.
    ready = named(inventory, "Ready Quote", "title_template")
    installed = {**PROFILES, str(ready.fingerprint): ev24_profile()}
    again = check(ExampleResolve(templates), installed)
    assert named(again, "Ready Quote", "title_template").unsupported is None


def test_folders_that_cannot_be_read_leave_the_list_partial(tmp_path: Path) -> None:
    assert scan_templates([TemplateRoot(tmp_path / "absent")], {}) == ([], True)
    assert scan_templates([TemplateRoot(tmp_path / "absent", True)], {}) == ([], False)
    (tmp_path / "Broken.drfx").write_bytes(b"not a zip")
    assert scan_templates([TemplateRoot(tmp_path)], {}) == ([], False)


def test_two_different_effects_with_one_name_are_refused(tmp_path: Path) -> None:
    for folder, data in (("A", b"one"), ("B", b"two"), ("C", b"same"), ("D", b"same")):
        path = tmp_path / "Edit/Transitions" / folder
        path.mkdir(parents=True)
        name = "Whip" if folder in "AB" else "Glow"
        (path / f"{name}.setting").write_bytes(data)
    items, _ = scan_templates([TemplateRoot(tmp_path)], {})
    assert [(i.name, i.unsupported) for i in items] == [
        ("Whip", "name_not_unique"),
        ("Whip", "name_not_unique"),
        ("Glow", None),
        ("Glow", None),
    ]


def test_ids_are_stable_and_fit_the_server_shape(tmp_path: Path) -> None:
    folder = tmp_path / "Edit/Transitions"
    folder.mkdir(parents=True)
    for name in ("Cafe\u0301 Wipe", "渦巻き", "x" * 180):
        (folder / f"{name}.setting").write_bytes(name.encode())
    first, _ = scan_templates([TemplateRoot(tmp_path)], {})
    ids = {item.id for item in first}
    assert len(ids) == 3 and all(len(item_id) <= 100 for item_id in ids)
    # macOS may return the same accented name composed or decomposed.
    (folder / "Cafe\u0301 Wipe.setting").rename(folder / "Caf\u00e9 Wipe.setting")
    assert {i.id for i in scan_templates([TemplateRoot(tmp_path)], {})[0]} == ids


@pytest.mark.parametrize(
    ("reading", "reason"),
    [
        (TransitionReading(False), "not_accepted"),
        (TransitionReading(True, "Push", 60, 84, 0), "not_accepted"),
        # The Fusion effect with the same name was placed instead.
        (TransitionReading(True, "Cross Dissolve", 60, 84, 1), "not_accepted"),
        # RK-41: Resolve quietly shortened it.
        (TransitionReading(True, "Cross Dissolve", 71, 73, 0), "wrong_placement"),
    ],
)
def test_resolve_saying_yes_is_not_enough_for_a_transition(
    reading: TransitionReading, reason: str
) -> None:
    with pytest.raises(ItemRefused) as refused:
        judge_transition("builtin_transition", "Cross Dissolve", reading)
    assert refused.value.reason == reason


@pytest.mark.parametrize(
    ("reading", "reason"),
    [
        (PresetReading(False), "preset_not_loaded"),
        (PresetReading(True, "Failed"), "render_failed"),
        (PresetReading(True, "Complete"), "not_mp4"),
        # #329: the load reported success and left MOV selected.
        (PresetReading(True, "Complete", ".mov", b"\0\0\0\x14ftypqt  "), "not_mp4"),
        (PresetReading(True, "Complete", ".mp4", b"\0\0\0\x14ftypqt  "), "not_mp4"),
        (PresetReading(True, "Complete", ".mp4", b"\0\0\0\x14ftyp"), "not_mp4"),
    ],
)
def test_only_a_real_mp4_passes_a_preset(reading: PresetReading, reason: str) -> None:
    with pytest.raises(ItemRefused) as refused:
        judge_preset(reading)
    assert refused.value.reason == reason


def test_a_test_that_could_not_finish_is_not_a_failed_item(
    templates: list[TemplateRoot],
) -> None:
    port = ExampleResolve(templates)
    inventory = check(port, PROFILES)
    strap = named(inventory, "EV24 Lower Third", "title_template")
    port.title_error = ValueError("current project changed")
    with pytest.raises(TestNotRun):
        run_test(port, inventory, strap, PROFILES, lambda: NOW)
    port.title_error = ItemRefused("fields_not_kept")
    result = run_test(port, inventory, strap, PROFILES, lambda: NOW)
    assert (result["outcome"], result["reason"]) == ("failed", "fields_not_kept")
    # A preset that can upload is never rendered, and a changed file never passes.
    youtube = named(inventory, "YouTube - 1080p", "render_preset")
    with pytest.raises(TestNotRun, match="may_upload"):
        run_test(port, inventory, youtube, PROFILES, lambda: NOW)
    assert strap.setting is not None
    strap.setting[0].write_bytes(b"edited")
    with pytest.raises(TestNotRun, match="changed"):
        run_test(port, inventory, strap, PROFILES, lambda: NOW)


def test_command_remembers_tests_and_reports_them_after_resolve_closes(
    templates: list[TemplateRoot], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    port, memory = ExampleResolve(templates), tmp_path / "state/tests.json"
    cross, push = BUILTIN_TRANSITIONS[0][0], BUILTIN_TRANSITIONS[2][0]

    def run(*arguments: str) -> int:
        return cli.main(
            arguments,
            port=port,
            profiles=PROFILES,
            tests_file=memory,
            now=lambda: NOW,
        )

    with pytest.raises(SystemExit):
        run("test", cross)  # the open project might have unsaved work
    assert run("test", "--my-project-is-saved", cross, push) == 0
    assert run("test", "--my-project-is-saved", "resolve/native/simple/nope") == 2
    capsys.readouterr()
    assert run("check") == 0
    report = json.loads(capsys.readouterr().out)
    found = {item["id"]: item["test"] for item in report["items"]}
    assert found[cross]["outcome"] == "passed"
    assert found[push]["reason"] == "not_accepted"
    assert str(tmp_path) not in json.dumps(report)
    port.answers["running"] = False
    assert run("check") == 0
    closed = json.loads(capsys.readouterr().out)
    assert (closed["outcome"], closed["items"]) == ("not_running", None)
    assert set(RememberedTests(memory).read()) == {cross, push}
    memory.write_text("damaged", encoding="utf-8")
    assert RememberedTests(memory).read() == {}


def test_recording_keeps_raw_answers_without_preset_contents(tmp_path: Path) -> None:
    target = tmp_path / "answers.json"
    assert cli.main(["record", str(target)], port=ExampleResolve(), profiles={}) == 0
    recorded = json.loads(target.read_text(encoding="utf-8"))
    assert recorded["version"] == [21, 2, 0, 6, ""]
    first, second = recorded["presetExports"]["H.264 Master"]
    assert first == second and len(first) == 64
