"""The only part of the Resolve check that touches Resolve (#1317).

It fetches raw answers and makes no decision about them. It first ran on Studio
21.2.1 build 7 (2026-12-27); the #1317 verification note says what was seen
there and what is still assumed.
"""

from __future__ import annotations

import subprocess
import sys
import time
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any, cast
from uuid import uuid4

from . import studio_spike
from .build_jobs import NeedsAction, UncertainResult
from .resolve_inventory import (
    ItemRefused,
    PresetReading,
    ResolveSession,
    ResolveUnavailable,
    TemplateRoot,
    TestNotRun,
    TransitionReading,
)

_SUPPORT = Path("Library/Application Support/Blackmagic Design/DaVinci Resolve")
_RENDER_LIMIT_SECONDS = 120
_SETTINGS = {
    "timelineFrameRate": "24",
    "timelineResolutionWidth": "1280",
    "timelineResolutionHeight": "720",
}


class _Session:
    def __init__(self, resolve: Any, scratch: Path) -> None:
        self._resolve = resolve
        self._scratch = scratch

    def product_name(self) -> object:
        return self._resolve.GetProductName()

    def version(self) -> object:
        return self._resolve.GetVersion()

    def render_preset_names(self) -> object:
        manager = self._resolve.GetProjectManager()
        project = manager.GetCurrentProject() if manager else None
        # Seen on 21.2.1: plain names. Anything else is refused later.
        return project.GetRenderPresetList() if project else None

    def export_render_preset(self, name: str) -> bytes | None:
        # Seen on 21.2.1: the path is a folder that gets "<name>.xml", and
        # Resolve's own presets are refused. Exports of an unchanged preset match.
        folder = self._scratch / uuid4().hex
        folder.mkdir()
        if self._resolve.ExportRenderPreset(name, str(folder)) is not True:
            return None
        written = [path for path in folder.iterdir() if path.is_file()]
        return written[0].read_bytes() if len(written) == 1 else None


class NativeResolve:
    """``ResolvePort`` for DaVinci Resolve Studio on this Mac."""

    def __init__(self, resolve_app: Path | None = None) -> None:
        self._selected = resolve_app
        self._app = resolve_app or studio_spike.DEFAULT_APP_PATH

    def installed(self) -> bool:
        return self._app.is_dir()

    def running(self) -> bool:
        # Seen on 21.2.1: the app's process is named exactly "Resolve".
        found = subprocess.run(
            ["/usr/bin/pgrep", "-x", "Resolve"],
            capture_output=True,
            check=False,
            timeout=10,
        )
        if found.returncode not in (0, 1):
            raise ResolveUnavailable("no_connection")
        return found.returncode == 0

    def template_roots(self) -> Sequence[TemplateRoot]:
        return (
            # Seen on a Mac in #292 and #647.
            TemplateRoot(Path.home() / _SUPPORT / "Fusion/Templates"),
            # The all-users folder. It held no templates on the Mac checked.
            TemplateRoot(Path("/") / _SUPPORT / "Fusion/Templates"),
            # Seen on 21.2.1: the bundled Templates.drfx is here. If it isn't,
            # the template lists stay partial and nothing goes missing.
            TemplateRoot(
                self._app / "Contents/Resources/Fusion/Templates", bundled=True
            ),
        )

    @contextmanager
    def _connected(self) -> Iterator[Any]:
        """One VERA job at a time, through the same gate Build uses."""
        from .build_timeline_once import _external_resolve, exclusive_resolve_build

        owner = exclusive_resolve_build()
        try:
            owner.__enter__()
        except (NeedsAction, UncertainResult) as error:
            raise ResolveUnavailable("busy") from error
        try:
            try:
                resolve = _external_resolve(self._selected)
            except NeedsAction as error:
                raise ResolveUnavailable("no_connection") from error
            yield resolve
        finally:
            owner.__exit__(None, None, None)

    @contextmanager
    def session(self) -> Iterator[ResolveSession]:
        with self._connected() as resolve, TemporaryDirectory() as scratch:
            yield _Session(resolve, Path(scratch))

    @contextmanager
    def _throwaway(self, purpose: str) -> Iterator[tuple[Any, Any, Path]]:
        """A new project in the idle app, closed afterwards and never deleted.

        Follows the #647 quote installer, which was measured on 21.2.0 build 6.
        """
        from .resolve_native_owner import require_idle_render_queue
        from .workflow_delivery import PublicResolveAdapter

        with self._connected() as resolve, TemporaryDirectory() as scratch:
            adapter = PublicResolveAdapter(resolve)
            page = resolve.GetCurrentPage()
            if page not in {"edit", "cut", "fusion"}:
                raise TestNotRun("open the Edit, Cut or Fusion page in Resolve")
            adapter.manager = resolve.GetProjectManager()
            current = adapter.manager.GetCurrentProject() if adapter.manager else None
            if current is None:
                raise TestNotRun("open a project in Resolve first")
            try:
                require_idle_render_queue(current)
            except ValueError as error:
                raise TestNotRun(str(error)) from error
            name = f"VERA {purpose} Test {uuid4().hex[:12]}"
            try:
                adapter.create_project(name)
                adapter.configure_project(_SETTINGS)
                adapter.assert_current_target()
                yield resolve, adapter, Path(scratch).resolve()
            finally:
                if adapter.expected_project_id is not None:
                    adapter.assert_current_target()
                    if not adapter.manager.CloseProject(adapter.project):
                        raise TestNotRun(f"close the project {name} in Resolve")
                    # Seen on 21.2.1: a render test leaves Resolve on Deliver,
                    # where the next test would refuse to start.
                    if resolve.OpenPage(page) is not True:
                        # The test itself is over, so its result still counts.
                        print(
                            f"Resolve didn't go back to the {page.title()} page. "
                            "Open it before the next test.",
                            file=sys.stderr,
                        )
                elif adapter.project is not None:
                    raise TestNotRun(f"inspect the project {name} in Resolve")

    @staticmethod
    def _two_clips(adapter: Any, scratch: Path) -> None:
        """Red then blue, 72 frames each, with 24 spare frames either side."""
        sources = []
        for colour in ("red", "blue"):
            path = scratch / f"{colour}.mov"
            made = subprocess.run(
                [
                    *("ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i"),
                    f"color=c={colour}:s=1280x720:r=24:d=5",
                    *("-c:v", "libx264", "-pix_fmt", "yuv420p", str(path)),
                ],
                capture_output=True,
                check=False,
                timeout=60,
            )
            if made.returncode != 0:
                raise TestNotRun("ffmpeg couldn't make the test clips")
            sources.append((colour, path))
        adapter.import_media(sources)
        adapter.create_timeline("VERA Test")
        adapter.configure_tracks(
            [{"id": "picture", "kind": "video", "index": 1, "name": "Picture"}]
        )
        adapter.assert_current_target()
        adapter.place_events(
            [
                {
                    "id": colour,
                    "kind": "video",
                    "trackId": "picture",
                    "sourceId": colour,
                    "sourceRange": {"startFrame": 24, "durationFrames": 72},
                    "recordRange": {"startFrame": start, "durationFrames": 72},
                }
                for colour, start in (("red", 0), ("blue", 72))
            ]
        )

    def test_transition(self, category: str, name: str) -> TransitionReading:
        with self._throwaway("Transition") as (_, adapter, scratch):
            self._two_clips(adapter, scratch)
            clips = sorted(
                adapter.timeline.GetItemListInTrack("video", 1),
                key=lambda item: cast(int, item.GetStart()),
            )
            if [(c.GetStart(), c.GetEnd()) for c in clips] != [(0, 72), (72, 144)]:
                raise TestNotRun("Resolve didn't place the test clips as asked")
            adapter.assert_current_target()
            # The exact request measured in #292.
            added = clips[0].AddTransition(
                {
                    "type": name,
                    "category": category,
                    "position": "end",
                    "alignment": "center",
                    "duration": 24,
                }
            )
            if added is None or added is False:
                return TransitionReading(False)
            placed = [
                item
                for item in adapter.timeline.GetItemListInTrack("video", 1)
                if item.GetType() == "transition"
            ]
            if len(placed) != 1:
                return TransitionReading(False)
            effect = placed[0]
            return TransitionReading(
                True,
                effect.GetName(),
                effect.GetStart(),
                effect.GetEnd(),
                effect.GetFusionCompCount(),
            )

    def test_preset(self, name: str) -> PresetReading:
        with self._throwaway("Render Preset") as (_, adapter, scratch):
            self._two_clips(adapter, scratch)
            project = adapter.project
            # #329: loading a preset can report success and change nothing. Start
            # from MOV, so an MP4 can only come from the preset itself.
            codecs = project.GetRenderCodecs("mov")
            if not isinstance(codecs, dict) or not codecs:
                raise TestNotRun("Resolve listed no MOV codecs")
            project.SetCurrentRenderFormatAndCodec("mov", next(iter(codecs.values())))
            current = project.GetCurrentRenderFormatAndCodec()
            if not isinstance(current, dict) or current.get("format") != "mov":
                raise TestNotRun("Resolve didn't switch to MOV before the test")
            if project.LoadRenderPreset(name) is not True:
                return PresetReading(False)
            output = scratch / "render"
            output.mkdir()
            if not project.SetRenderSettings(
                {
                    "TargetDir": str(output),
                    "CustomName": "vera-test",
                    "SelectAllFrames": True,
                }
            ):
                raise TestNotRun("Resolve refused the test's output folder")
            job = project.AddRenderJob()
            rows = [
                row for row in project.GetRenderJobList() if row.get("JobId") == job
            ]
            if not isinstance(job, str) or not job or len(rows) != 1:
                raise TestNotRun("Resolve didn't queue the test render")
            # Never render anywhere but the test's own folder.
            if rows[0].get("TargetDir") != str(output):
                raise TestNotRun("the preset renders to its own folder")
            adapter.assert_current_target()
            if not project.StartRendering([job], False):
                raise TestNotRun("Resolve didn't start the test render")
            status = self._wait(project, job)
            files = [path for path in output.rglob("*") if path.is_file()]
            if len(files) != 1:
                return PresetReading(True, status)
            with files[0].open("rb") as stream:
                return PresetReading(True, status, files[0].suffix, stream.read(12))

    @staticmethod
    def _wait(project: Any, job: str) -> object:
        deadline = time.monotonic() + _RENDER_LIMIT_SECONDS
        while time.monotonic() < deadline:
            answer = project.GetRenderJobStatus(job)
            status = answer.get("JobStatus") if isinstance(answer, dict) else None
            if status in ("Complete", "Failed", "Cancelled"):
                return status
            time.sleep(0.5)
        project.StopRendering()
        raise TestNotRun("the test render took too long and was stopped")

    def test_title(self, setting: bytes, profile: Mapping[str, Any] | None) -> None:
        from .quote_box_native import QuoteBoxNativeError

        if profile is None:
            self._test_lower_third()
            return
        from .quote_template_cli import _probe

        # The #647 installer's own check, on its own throwaway project.
        try:
            _probe(setting, profile, self._selected)
        except QuoteBoxNativeError as error:
            raise ItemRefused("fields_not_kept") from error
        except (NeedsAction, UncertainResult) as error:
            raise ResolveUnavailable("busy") from error

    def _test_lower_third(self) -> None:
        from .lower_third_native import (
            LOWER_THIRD_TEMPLATE_REVISION,
            StudioGraphicError,
            configure_lower_third,
            verify_installed_lower_third,
        )
        from .placeholder_slate import transparent_graphic_carrier

        try:
            setting = verify_installed_lower_third()
        except StudioGraphicError as error:
            raise TestNotRun(str(error)) from error
        with self._throwaway("Lower Third") as (_, adapter, scratch):
            carrier = scratch / "Lower Third Test.png"
            carrier.write_bytes(transparent_graphic_carrier(1280, 720))
            adapter.import_media([("carrier", carrier)])
            adapter.create_timeline("VERA Test")
            adapter.configure_tracks(
                [{"id": "graphics", "kind": "video", "index": 1, "name": "Graphics"}]
            )
            adapter.assert_current_target()
            adapter.place_events(
                [
                    {
                        "id": "carrier",
                        "kind": "still",
                        "trackId": "graphics",
                        "sourceId": "carrier",
                        "recordRange": {"startFrame": 0, "durationFrames": 72},
                    }
                ]
            )
            items = adapter.timeline.GetItemListInTrack("video", 1)
            if not isinstance(items, (list, tuple)) or len(items) != 1:
                raise TestNotRun("Resolve didn't place the test title")
            try:
                # The pair #9 measured on 21.2.0 build 6.
                configure_lower_third(
                    items[0],
                    setting,
                    {
                        "templateRevision": LOWER_THIRD_TEMPLATE_REVISION,
                        "values": {
                            "country": "switzerland",
                            "year": 2024,
                            "topLineOverride": None,
                            "bottomLineOverride": "Nemo",
                            "badgeOverrideAssetId": None,
                        },
                    },
                )
            except StudioGraphicError as error:
                raise ItemRefused("fields_not_kept") from error
