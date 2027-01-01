"""SDK-free tests of updating only the changed rows of a finished timeline."""

from __future__ import annotations

import copy
import json
import os
import sys
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from vera_timeline_agent import timeline_baseline, update_plan_job
from vera_timeline_agent import timeline_retime_native as retime
from vera_timeline_agent import timeline_update as planning
from vera_timeline_agent import timeline_update_native as native
from vera_timeline_agent import update_timeline_cli as cli
from vera_timeline_agent.build_jobs import NeedsAction, UncertainResult
from vera_timeline_agent.build_timeline_once import (
    StageTimings,
    exclusive_resolve_build,
)
from vera_timeline_agent.observe_timeline_cli import observe_current
from vera_timeline_agent.row_timeline_map import (
    make_row_timeline_map,
    observe_item_details,
)
from vera_timeline_agent.timeline_update_baseline import STARTED_NAME, mark_started
from vera_timeline_agent.transition_delivery_v2 import QUALIFIED_EDGE_WIPE
from vera_timeline_agent.workflow_v2 import _marker_stamp, _stamp

DOCUMENT = "doc-1"
PROJECT_ID = "project-1"
ROWS = ("row-1", "row-2", "row-3")
FIXTURE = (
    Path(__file__).resolve().parents[1]
    / "packages/contracts/test/fixtures/timeline-update-attempt.json"
)


class Media:
    def __init__(self, name: str) -> None:
        self.name = name
        self.stale = False
        self.path = ""

    def GetUniqueId(self) -> str:
        return f"pool-{self.name}"

    def GetClipProperty(self, key: str) -> str:
        assert key == "File Path"
        return self.path

    def GetMediaId(self) -> str | None:
        # A handle taken from the Media Pool dies when the project closes.
        return None if self.stale else f"media-{self.name}"


class Item:
    """A timeline clip or transition with the calls the update uses."""

    def __init__(
        self, uid: str, start: int, duration: int, media: Media | None, stamp: str = ""
    ) -> None:
        self.uid, self.start, self.duration, self.media = uid, start, duration, media
        self.source_start = 0
        self.markers: dict[int, dict[str, Any]] = (
            {0: {"customData": stamp, "name": "VERA v2 event"}} if stamp else {}
        )
        self.properties: dict[str, Any] = {
            "ZoomX": 1.0,
            "Pan": 0.0,
            "AudioVoiceIsolationEnabled": False,
        }
        self.nodes = 1
        self.takes: list[dict[str, Any]] = []
        self.finalize_ok = True
        self.finalize_drops_markers = False
        self.handle = 100
        self.resize_ok = True
        self.fades = {"FadeIn": 0.0, "FadeOut": 0.0}
        self.color = ""
        self.timeline: Timeline | None = None

    def GetUniqueId(self) -> str:
        return self.uid

    def GetType(self) -> str:
        return "clip" if self.media else "transition"

    def GetName(self) -> str:
        return self.media.name if self.media else "Cross Dissolve"

    def GetStart(self, _subframe: bool = False) -> int:
        return self.start

    def GetDuration(self, _subframe: bool = False) -> int:
        return self.duration

    def GetMediaPoolItem(self) -> Media | None:
        return self.media

    def GetSourceStartFrame(self) -> int:
        return self.source_start

    def GetSourceEndFrame(self) -> int:
        return self.source_start + self.duration - 1

    def GetMarkers(self) -> dict[int, dict[str, Any]]:
        return copy.deepcopy(self.markers)

    def GetMarkerCustomData(self, frame: int) -> str:
        return str(self.markers.get(frame, {}).get("customData", ""))

    def DeleteMarkerAtFrame(self, frame: int) -> bool:
        return self.markers.pop(frame, None) is not None

    def AddMarker(
        self, frame: int, color: str, name: str, note: str, duration: int, data: str
    ) -> bool:
        if frame in self.markers:
            return False
        self.markers[frame] = {"customData": data, "name": name, "note": note}
        return True

    def GetProperties(self) -> dict[str, Any]:
        return dict(self.properties)

    def GetFusionCompCount(self) -> int:
        return 0

    def GetNodeGraph(self) -> Item:
        return self

    def GetNumNodes(self) -> int:
        return self.nodes

    def GetTakesCount(self) -> int:
        return len(self.takes)

    # Calls that exist from Resolve 21.1.2 on.
    def GetEnd(self, _subframe: bool = False) -> int:
        return self.start + self.duration

    def GetRightOffset(self) -> int:
        return self.handle

    def SetRightOffset(self, value: float) -> bool:
        if value < 0 or not self.resize_ok:
            return False
        self.duration += self.handle - int(value)
        self.handle = int(value)
        if self.timeline is not None:  # The end follows the last clip, both ways.
            self.timeline.length = max(
                m.GetEnd() for members in self.timeline.tracks.values() for m in members
            )
        return True

    def SetPosition(self, position: dict[str, Any]) -> bool:
        assert self.timeline is not None
        for members in self.timeline.tracks.values():
            if self in members:
                members.remove(self)
        self.timeline.tracks.setdefault(("audio", position["trackIndex"]), []).append(
            self
        )
        self.start = int(position["startFrame"])
        return True

    def CopyAttributes(self, targets: list[Item], options: dict[str, bool]) -> bool:
        assert options == {"allAudioAttributes": True, "allClipAttributes": True}
        for target in targets:
            target.properties = dict(self.properties)
            target.markers = copy.deepcopy(self.markers)
        return True

    def GetFades(self) -> dict[str, float]:
        return dict(self.fades)

    def SetFades(self, fades: dict[str, float]) -> bool:
        self.fades = dict(fades)
        return True

    def GetClipColor(self) -> str:
        return self.color

    def SetClipColor(self, color: str) -> bool:
        self.color = color
        return True

    def ClearClipColor(self) -> bool:
        self.color = ""
        return True

    def AddTransition(self, options: dict[str, Any]) -> Item:
        assert self.timeline is not None and options["position"] == "end"
        half = options["duration"] // 2
        dissolve = Item(
            f"dissolve-{self.GetEnd()}", self.GetEnd() - half, half * 2, None
        )
        dissolve.timeline = self.timeline
        self.timeline.tracks["video", 1].append(dissolve)
        return dissolve

    def AddTake(self, media: Media, start: int, end: int) -> bool:
        if not self.takes:
            self.takes.append({"mediaPoolItem": self.media, "start": self.source_start})
        self.takes.append({"mediaPoolItem": media, "start": start})
        return True

    def GetTakeByIndex(self, index: int) -> dict[str, Any]:
        return self.takes[index - 1]

    def SelectTakeByIndex(self, index: int) -> bool:
        take = self.takes[index - 1]
        # The clip holds its own reference, not the caller's pool handle.
        self.media, self.source_start = Media(take["mediaPoolItem"].name), take["start"]
        return True

    def FinalizeTake(self) -> bool:
        if self.finalize_ok:
            self.takes = []
        if self.finalize_drops_markers:
            self.markers = {0: self.markers[0]}
        return self.finalize_ok


class Timeline:
    def __init__(self, project: Project, name: str, uid: str, length: int) -> None:
        self.project, self.name, self.uid, self.length = project, name, uid, length
        self.tracks: dict[tuple[str, int], list[Item]] = {("video", 1): []}
        self.markers: dict[int, Any] = {}

    def GetName(self) -> str:
        return self.name

    def GetUniqueId(self) -> str:
        return self.uid

    def GetStartFrame(self) -> int:
        return 0

    def GetEndFrame(self) -> int:
        return max(
            [self.length]
            + [m.GetEnd() for members in self.tracks.values() for m in members]
        )

    def GetMarkers(self) -> dict[int, Any]:
        return copy.deepcopy(self.markers)

    def DeleteMarkerAtFrame(self, frame: int) -> bool:
        return self.markers.pop(frame, None) is not None

    def AddMarker(
        self, frame: int, color: str, name: str, note: str, duration: int, data: str
    ) -> bool:
        if frame in self.markers:
            return False
        self.markers[frame] = {
            "color": color,
            "name": name,
            "note": note,
            "duration": duration,
            "customData": data,
        }
        return True

    def _cuts(self) -> dict[Item, tuple[Item | None, Item | None]]:
        """Each transition with the clips on either side of its cut."""
        found = {}
        for members in self.tracks.values():
            for dissolve in (m for m in members if m.media is None):
                cut = dissolve.start + dissolve.duration // 2
                clips = [m for m in members if m.media is not None]
                found[dissolve] = (
                    next((c for c in clips if c.GetEnd() == cut), None),
                    next((c for c in clips if c.start == cut), None),
                )
        return found

    def MoveItems(
        self, items: list[Item], position: dict[str, float], linked: bool = True
    ) -> bool:
        assert linked is False
        delta = int(position["startFrame"]) - min(item.start for item in items)
        cuts = self._cuts()
        for members in self.tracks.values():
            for item in (m for m in members if m in items):
                for other in members:
                    if other in items or other.media is None:
                        continue
                    if (
                        item.start + delta < other.GetEnd()
                        and other.start < item.GetEnd() + delta
                    ):
                        return False  # Resolve refuses an overlapping move.
        for item in items:
            item.start += delta
        # A dissolve travels with a cut that stays closed and is lost otherwise.
        for dissolve, (left, right) in cuts.items():
            if left is not None and right is not None and left.GetEnd() == right.start:
                dissolve.start = right.start - dissolve.duration // 2
            else:
                for members in self.tracks.values():
                    if dissolve in members:
                        members.remove(dissolve)
        self.length = max(
            (m.GetEnd() for members in self.tracks.values() for m in members),
            default=0,
        )
        return True

    def AddTrack(self, kind: str) -> bool:
        self.tracks[kind, self.GetTrackCount(kind) + 1] = []
        return True

    def DeleteTrack(self, kind: str, index: int) -> bool:
        return self.tracks.pop((kind, index), None) == []

    def DeleteClips(self, items: list[Item], ripple: bool) -> bool:
        assert ripple is False
        for members in self.tracks.values():
            for item in items:
                if item in members:
                    members.remove(item)
        return True

    def GetTrackCount(self, kind: str) -> int:
        return max((index for k, index in self.tracks if k == kind), default=0)

    def GetItemListInTrack(self, kind: str, index: int) -> list[Item]:
        return list(self.tracks.get((kind, index), []))

    def DuplicateTimeline(self, name: str) -> Timeline:
        number = len(self.project.timelines)
        clone = Timeline(self.project, name, f"{self.uid}-copy{number}", self.length)
        clone.markers = copy.deepcopy(self.markers)
        for slot, items in self.tracks.items():
            clone.tracks[slot] = []
            for item in items:
                twin = copy.copy(item)
                twin.uid = f"{item.uid}-copy{number}"
                twin.markers = copy.deepcopy(item.markers)
                # Resolve omits default-valued audio settings on a fresh copy.
                twin.properties = {
                    key: value
                    for key, value in item.properties.items()
                    if value
                    or not key.startswith(
                        ("AudioVoiceIsolation", "AudioDialogueLeveler")
                    )
                }
                twin.takes = list(item.takes)
                twin.timeline = clone
                clone.tracks[slot].append(twin)
        self.project.timelines.append(clone)
        self.project.current = clone
        return clone


class Folder:
    def __init__(self, name: str, uid: str) -> None:
        self.name, self.uid = name, uid
        self.children: list[Folder] = []
        self.clips: list[Media] = []

    def GetName(self) -> str:
        return self.name

    def GetUniqueId(self) -> str:
        return self.uid

    def GetSubFolderList(self) -> list[Folder]:
        return self.children[:]

    def GetClipList(self) -> list[Media]:
        return self.clips[:]


class Project:
    def __init__(self) -> None:
        self.timelines: list[Timeline] = []
        self.current: Timeline | None = None
        self.imported: list[str] = []
        self.root = Folder("root", "root")
        self.folder = self.root

    def GetName(self) -> str:
        return "P"

    def GetUniqueId(self) -> str:
        return "p-uid"

    def GetTimelineCount(self) -> int:
        return len(self.timelines)

    def GetTimelineByIndex(self, index: int) -> Timeline:
        return self.timelines[index - 1]

    def GetCurrentTimeline(self) -> Timeline | None:
        return self.current

    def SetCurrentTimeline(self, timeline: Timeline) -> bool:
        self.current = timeline
        return True

    def GetMediaPool(self) -> Project:
        return self

    def GetRootFolder(self) -> Folder:
        return self.root

    def AddSubFolder(self, parent: Folder, name: str) -> Folder:
        folder = Folder(name, f"folder-{len(parent.children)}")
        parent.children.append(folder)
        return folder

    def SetCurrentFolder(self, folder: Folder) -> bool:
        self.folder = folder
        return True

    def AppendToTimeline(self, infos: list[dict[str, Any]]) -> list[Item]:
        assert self.current is not None
        info = infos[0]
        length = info["endFrame"] - info["startFrame"]
        item = Item(f"placed-{info['recordFrame']}", info["recordFrame"], length, None)
        item.media = Media(info["mediaPoolItem"].name)
        item.source_start = info["startFrame"]
        item.color = "Green"  # Seen on Studio 21.2: a placed tone arrives coloured.
        item.timeline = self.current
        self.current.tracks["audio", info["trackIndex"]].append(item)
        return [item]

    def ImportMedia(self, paths: list[str]) -> list[Media]:
        self.imported.extend(paths)
        self.handles = [Media(Path(path).stem) for path in paths]
        for item, path in zip(self.handles, paths, strict=True):
            item.path = path
        self.folder.clips.extend(self.handles)
        return self.handles


class Resolve:
    def __init__(self, project: Project) -> None:
        self.project = project
        self.version = [21, 1, 1, 10, ""]
        self.saves = self.reopens = 0

    def IsStudio(self) -> bool:
        return True

    def GetVersion(self) -> list[Any]:
        return self.version

    def GetProjectManager(self) -> Resolve:
        return self

    def GetCurrentProject(self) -> Project:
        return self.project

    def SaveProject(self) -> bool:
        self.saves += 1
        return True

    def CloseProject(self, project: Project) -> bool:
        for handle in getattr(project, "handles", []):
            handle.stale = True
        return True

    def LoadProject(self, _name: str) -> Project:
        self.reopens += 1
        pending = [self.project.root]
        while pending:
            folder = pending.pop()
            folder.clips = [copy.copy(item) for item in folder.clips]
            for item in folder.clips:
                item.stale = False
            pending.extend(folder.children)
        return self.project


def _build(
    build: str,
    pictures: dict[str, tuple[str, int]],
    *,
    order: tuple[str, ...] = ROWS,
    transitions: list[dict[str, Any]] | None = None,
    voices: dict[str, str] | None = None,
    bed: str | None = None,
    short_bed: bool = False,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    """A document, manifest and delivery view with one picture per row.

    ``voices`` adds a narration clip of the row's length under each picture.
    """
    events, view_events, sources, start = [], [], {}, 0
    for row in order:
        name, length = pictures[row]
        original = {
            "eventId": f"event-{row}",
            "kind": "primary_visual",
            "trackId": "v",
            "provenance": {
                "documentId": DOCUMENT,
                "blockId": row,
                "sourceId": f"src-{name}",
                "deliveredSourceHash": f"sha256:{name}",
            },
            "recordRange": {"startFrame": start, "endFrame": start + length},
            "sourceRange": {"startFrame": 0, "endFrame": length},
        }
        events.append(original)
        view_events.append(
            {
                "id": original["eventId"],
                "sourceId": f"src-{name}",
                "kind": "primary_visual",
                "trackId": "v",
                "trackKind": "video",
                "recordRange": {"startFrame": start, "durationFrames": length},
                "sourceRange": {"startFrame": 0, "durationFrames": length},
                "v2Event": original,
            }
        )
        sources[f"src-{name}"] = {
            "id": f"src-{name}",
            "kind": "video",
            "path": f"Media/Resolved/{name}.mp4",
            "contentHash": f"sha256:{name}",
        }
        if voices:
            voice = voices[row]
            spoken = {
                "eventId": f"voice-{row}",
                "kind": "narration",
                "trackId": "a",
                "provenance": {
                    "documentId": DOCUMENT,
                    "blockId": row,
                    "sourceId": f"src-{voice}",
                    "deliveredSourceHash": f"sha256:{voice}",
                },
                "recordRange": {"startFrame": start, "endFrame": start + length},
                "sourceRange": {"startFrame": 0, "endFrame": length},
            }
            events.append(spoken)
            view_events.append(
                {
                    "id": spoken["eventId"],
                    "sourceId": f"src-{voice}",
                    "kind": "narration",
                    "trackId": "a",
                    "trackKind": "audio",
                    "recordRange": {"startFrame": start, "durationFrames": length},
                    "sourceRange": {"startFrame": 0, "durationFrames": length},
                    "v2Event": spoken,
                }
            )
            sources[f"src-{voice}"] = {
                "id": f"src-{voice}",
                "kind": "audio",
                "path": f"Media/Narration/{voice}.wav",
                "contentHash": f"sha256:{voice}",
            }
        start += length
    if bed:
        cue_row = order[-1] if short_bed else order[0]
        cue_start = start - pictures[cue_row][1] if short_bed else 0
        cue_length = 6 if short_bed else start
        cue = {
            "eventId": "music-cue",
            "kind": "music",
            "trackId": "m",
            "provenance": {
                "documentId": DOCUMENT,
                "blockId": cue_row,
                "sourceId": f"src-{bed}",
                "deliveredSourceHash": f"sha256:{bed}",
            },
            "recordRange": {
                "startFrame": cue_start,
                "endFrame": cue_start + cue_length,
            },
            "sourceRange": {"startFrame": 0, "endFrame": cue_length},
            "music": {
                "spanId": "span-1",
                "startRowId": cue_row,
                "endRowId": order[-1],
                "gainDb": -12,
                "requestedEndFrame": start,
            },
        }
        events.append(cue)
        view_events.append(
            {
                "id": "music-cue",
                "sourceId": f"src-{bed}",
                "kind": "music",
                "trackId": "m",
                "trackKind": "audio",
                "recordRange": {"startFrame": cue_start, "durationFrames": cue_length},
                "sourceRange": {"startFrame": 0, "durationFrames": cue_length},
                "v2Event": cue,
            }
        )
        sources[f"src-{bed}"] = {
            "id": f"src-{bed}",
            "kind": "audio",
            "path": f"Media/Narration/{bed}.wav",
            "contentHash": f"sha256:{bed}",
        }
    document = {
        "schemaVersion": "script-document/v2",
        "id": DOCUMENT,
        "projectId": PROJECT_ID,
        "activeDraft": {
            "blocks": [
                {"type": "visual_only", "id": row, "text": f"About {row}"}
                for row in order
            ]
        },
    }
    manifest = {
        "schemaVersion": "timeline-manifest/v2",
        "id": f"manifest-{build}",
        "buildId": build,
        "document": {
            "documentId": DOCUMENT,
            "projectId": PROJECT_ID,
            "revision": 1,
            "contentHash": f"sha256:{build}",
        },
        "tracks": [
            {"id": "v"},
            *([{"id": "a"}] if voices else []),
            *([{"id": "m"}] if bed else []),
        ],
        "events": events,
        "transitions": transitions or [],
    }
    if bed:  # The file is long, unless the bed is short because the file is.
        manifest["timeline"] = {
            "frameRate": {"numerator": 24, "denominator": 1},
            "startFrame": 0,
            "durationFrames": start,
        }
        manifest["sources"] = [
            {
                "id": f"src-{bed}",
                "musicAudio": {
                    "displayFilename": f"{bed}.wav",
                    "durationSamples": 2000 * (6 if short_bed else 1000),
                    "sampleRate": 48000,
                },
            }
        ]
    view = {
        "timeline": {
            "frameRate": {"numerator": 24, "denominator": 1},
            "startFrame": 0,
            "durationFrames": start,
        },
        "tracks": [
            {"id": "v", "kind": "video", "index": 1, "name": "Video"},
            *(
                [{"id": "a", "kind": "audio", "index": 1, "name": "Audio"}]
                if voices
                else []
            ),
            *(
                [{"id": "m", "kind": "audio", "index": 5, "name": "Music"}]
                if bed
                else []
            ),
        ],
        "events": view_events,
        "sources": list(sources.values()),
        "markers": [],
    }
    return document, manifest, view


class Case:
    """A built and finished timeline plus a changed script."""

    def __init__(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        changed: dict[str, tuple[str, int]],
        *,
        version: tuple[int, ...] = (21, 1, 1, 10),
        voices: dict[str, str] | None = None,
        bed: str | None = None,
        new_bed: str | None = None,
        short_bed: bool = False,
        new_voices: dict[str, str] | None = None,
        old_transitions: list[dict[str, Any]] | None = None,
        **current: Any,
    ) -> None:
        original = {row: (f"clip-{row}", 10) for row in ROWS}
        document, manifest, view = _build(
            "build-1",
            original,
            voices=voices,
            transitions=old_transitions,
            bed=bed,
            short_bed=short_bed,
        )
        if bed:
            current["bed"] = new_bed or bed
        if voices:
            current["voices"] = new_voices or voices
        self.old_view = view
        self.document, self.manifest, self.view = _build(
            "build-2", {**original, **changed}, short_bed=short_bed, **current
        )
        self.project = Project()
        self.timeline = Timeline(self.project, "T", "t-uid", 30)
        self.project.timelines.append(self.timeline)
        self.project.current = self.timeline
        if voices:
            self.timeline.tracks["audio", 1] = []
        placed = []
        for event in view["events"]:
            item = Item(
                f"native-{event['id']}",
                event["recordRange"]["startFrame"],
                10,
                Media(event["sourceId"].removeprefix("src-")),
                _stamp(event),
            )
            item.timeline = self.timeline
            index = 5 if event["trackId"] == "m" else 1
            item.duration = event["recordRange"]["durationFrames"]
            self.timeline.tracks.setdefault((event["trackKind"], index), []).append(
                item
            )
            placed.append(item)
        self.resolve = Resolve(self.project)
        self.resolve.version = [*version, ""]
        self.baseline = tmp_path / "baseline"
        (self.baseline / "Builds" / "build-1").mkdir(parents=True)
        (self.baseline / "Builds" / "build-1" / "script-document.json").write_text(
            json.dumps(document)
        )
        saved = make_row_timeline_map(
            manifest,
            view,
            [
                {
                    "eventId": event["id"],
                    "resolveItemId": item.uid,
                    "trackId": event["trackId"],
                    "trackKind": event["trackKind"],
                    "trackIndex": 5 if event["trackId"] == "m" else 1,
                    "startFrame": item.start,
                    "durationFrames": item.duration,
                    **observe_item_details(item),
                }
                for event, item in zip(view["events"], placed, strict=True)
            ],
            project_name="P",
            resolve_project_id="p-uid",
            timeline_name="T",
            timeline_id="t-uid",
            version=2,
        )
        (self.baseline / "row-timeline-map.json").write_text(json.dumps(saved))
        self.output = tmp_path / "update"
        self.script = tmp_path / "script.json"
        self.script.write_text(json.dumps(self.document))
        self.package = package = SimpleNamespace(
            root=self.baseline,
            manifest=manifest,
            view=view,
            attestation={"timelineName": "T", "buildId": "build-1"},
        )
        self.packages = {self.baseline: package}
        monkeypatch.setattr(
            timeline_baseline,
            "_load_readback_package",
            lambda root, *, allow_missing_media=False: self.packages[root],
        )
        monkeypatch.setattr(
            cli,
            "exclusive_resolve_build",
            lambda: exclusive_resolve_build(tmp_path / "resolve.lock"),
        )

    def prepare(self, options: cli.UpdateOptions, _timings: Any) -> Any:
        options.output.mkdir()
        build = self.manifest["buildId"]
        for folder in ("Media/Resolved", "Media/Narration", f"Builds/{build}"):
            (options.output / "package" / folder).mkdir(parents=True)
        (
            options.output / "package" / f"Builds/{build}/script-document.json"
        ).write_text(json.dumps(self.document))
        for source in self.view["sources"]:
            (options.output / "package" / source["path"]).write_bytes(b"picture")
        current = SimpleNamespace(
            root=options.output / "package",
            manifest=self.manifest,
            view=self.view,
            attestation={"timelineName": "new name", "buildId": build},
        )
        self.packages[options.output] = current
        return current

    def run(self, choice: Any, **extra: Any) -> dict[str, Any]:
        self.said: list[str] = []
        return cli.update_once(
            cli.UpdateOptions(self.baseline, self.script, self.output),
            lambda _plans: choice,
            emit=self.said.append,
            resolve_factory=lambda: self.resolve,
            prepare=self.prepare,
            now=lambda: datetime(2026, 11, 14, 9, 30, len(self.project.timelines) - 1),
            **extra,
        )

    def clip(self, row: str, kind: str = "event") -> Item:
        return next(
            item
            for members in self.timeline.tracks.values()
            for item in members
            if item.uid == f"native-{kind}-{row}"
        )

    def read(self, name: str) -> Any:
        return json.loads((self.output / name).read_text())


def _attach_music_warning_marker(
    manifest: dict[str, Any], view: dict[str, Any], frame: int, note: str
) -> dict[str, Any]:
    event = {
        "eventId": "warning-music-span-short",
        "kind": "script_marker",
        "trackId": "markers",
        "trackRole": "marker",
        "provenance": {
            "documentId": DOCUMENT,
            "blockId": "row-2",
            "sourceId": None,
        },
        "recordRange": {"startFrame": frame, "endFrame": frame + 1},
        "marker": {"supportingItemId": "music-span-1", "text": note},
    }
    if not any(track["id"] == "markers" for track in manifest["tracks"]):
        manifest["tracks"].append({"id": "markers"})
    manifest["events"].append(event)
    marker = {
        "id": event["eventId"],
        "frame": frame,
        "color": "YELLOW",
        "name": "Music warning",
        "note": note,
        "provenance": event,
    }
    view["markers"].append(marker)
    return marker


SWAP = {"row-2": ("new-picture", 10)}


@pytest.mark.parametrize("side", ["baseline", "current", "both"])
def test_update_refuses_unverified_2997_before_connecting(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, side: str
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    rate = {"numerator": 30000, "denominator": 1001}
    if side in {"baseline", "both"}:
        case.package.view["timeline"]["frameRate"] = rate
    if side in {"current", "both"}:
        case.view["timeline"]["frameRate"] = rate

    with pytest.raises(
        NeedsAction, match=r"29\.97 fps in-place Update has not been checked in Resolve"
    ):
        cli.update_once(
            cli.UpdateOptions(case.baseline, case.script, case.output),
            lambda _: pytest.fail("Update must refuse before asking about edits"),
            resolve_factory=lambda: pytest.fail("Update must refuse before connecting"),
            prepare=case.prepare,
        )


@pytest.mark.parametrize("side", ["baseline", "current"])
def test_issue1034_update_refuses_applied_edge_wipe_before_connecting(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, side: str
) -> None:
    wipe: dict[str, Any] = {
        "effectIdentity": QUALIFIED_EDGE_WIPE,
        "disposition": "apply",
    }
    case = Case(
        tmp_path,
        monkeypatch,
        SWAP,
        old_transitions=[wipe] if side == "baseline" else [],
        transitions=[wipe] if side == "current" else [],
    )
    with pytest.raises(
        NeedsAction, match="Edge Wipe is unavailable for in-place Update"
    ):
        cli.update_once(
            cli.UpdateOptions(case.baseline, case.script, case.output),
            lambda _: pytest.fail("Update must refuse before asking about edits"),
            resolve_factory=lambda: pytest.fail("Update must refuse before connecting"),
            prepare=case.prepare,
        )


def test_nothing_agreed_changes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    report = case.run(None)
    assert report["status"] == "unchanged"
    assert report["rowsOutOfSync"][0]["label"].startswith("Row 2")
    assert len(case.project.timelines) == 1
    assert case.clip("row-2").media.name == "clip-row-2"  # type: ignore[union-attr]
    assert case.resolve.saves == 0 and not case.project.imported
    assert "Safe to update" in case.said[0]
    assert not (case.output / "update-plan.json").exists()


def test_update_says_when_an_accepted_narration_trim_was_left_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    prepare = case.prepare

    def prepare_with_report(options: cli.UpdateOptions, timings: Any) -> Any:
        current = prepare(options, timings)
        (options.output / "build-report.json").write_text(
            json.dumps(
                {
                    "diagnostics": [
                        {
                            "code": "SOURCE_MAPPING_MISMATCH",
                            "severity": "warning",
                            "message": "It plays in full.",
                            "entity": {
                                "kind": "block",
                                "id": "row-2",
                                "path": "resolveCut",
                            },
                        }
                    ]
                }
            )
        )
        return current

    monkeypatch.setattr(case, "prepare", prepare_with_report)
    case.run(None)
    assert "Narration trim not used: row row-2: It plays in full." in case.said


def test_update_says_when_a_table_highlight_word_is_not_applied(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    message = "The Table highlight word is not applied yet."
    prepare = case.prepare

    def prepare_with_report(options: cli.UpdateOptions, timings: Any) -> Any:
        current = prepare(options, timings)
        # Two Tables give the same report message; it is said once.
        diagnostic = {"code": "TABLE_HIGHLIGHT_WORD_UNAPPLIED", "message": message}
        (options.output / "build-report.json").write_text(
            json.dumps({"diagnostics": [diagnostic, diagnostic]})
        )
        return current

    monkeypatch.setattr(case, "prepare", prepare_with_report)
    case.run(None)
    assert case.said.count(message) == 1


def test_same_length_swap_updates_one_row_and_keeps_the_rest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    graded = case.clip("row-1")
    graded.nodes, graded.properties["ZoomX"] = 3, 1.4
    report = case.run("safe")
    assert report["status"] == "updated"
    assert [row["label"] for row in report["rowsUpdated"]] == ["Row 2 “About row-2”"]
    assert report["archiveTimeline"] == "T archive 2026-11-14 093000"
    swapped = case.clip("row-2")
    assert swapped.media.name == "new-picture"  # type: ignore[union-attr]
    assert (swapped.start, swapped.duration, swapped.takes) == (10, 10, [])
    assert (graded.nodes, graded.properties["ZoomX"]) == (3, 1.4)
    assert case.clip("row-3").media.name == "clip-row-3"  # type: ignore[union-attr]
    archive = case.project.timelines[1]
    assert archive.name == report["archiveTimeline"]
    assert [item.media.name for item in archive.tracks["video", 1]] == [  # type: ignore[union-attr]
        "clip-row-1",
        "clip-row-2",
        "clip-row-3",
    ]
    assert case.project.current is case.timeline
    assert case.resolve.reopens == 1
    attempt = case.read("update-attempt.json")
    assert attempt["completed"] and attempt["outcomes"][0]["status"] == "verified"
    # The update folder is now a baseline the read-back accepts unchanged.
    assert report["baselineComplete"]
    after = timeline_baseline.load_baseline(case.output)
    assert after.updated_in_place and after.saved["timelineName"] == "T"
    observed = observe_current(case.resolve, after.saved, after.view)
    assert observed["differenceCount"] == 0


def test_cli_remembers_the_verified_update_as_the_next_app_baseline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    registry = update_plan_job.UpdateBaselines(tmp_path / "baseline-index")
    registry.remember(case.baseline)
    previous = registry.get(PROJECT_ID, DOCUMENT)
    assert previous is not None
    monkeypatch.setattr(update_plan_job, "UpdateBaselines", lambda: registry)
    update = cli.update_once

    def run(options: cli.UpdateOptions, choose: cli.Chooser) -> dict[str, Any]:
        return update(
            options, choose, resolve_factory=lambda: case.resolve, prepare=case.prepare
        )

    monkeypatch.setattr(cli, "update_once", run)
    assert (
        cli.main(
            [
                "--baseline-output",
                str(case.baseline),
                "--script",
                str(case.script),
                "--output",
                str(case.output),
                "--all-safe-rows",
            ]
        )
        == 0
    )
    remembered = registry.get(PROJECT_ID, DOCUMENT)
    assert remembered is not None
    assert remembered.id != previous.id
    assert remembered.folder == case.output
    assert remembered.timeline_name == case.timeline.name
    assert remembered.timeline_uid == previous.timeline_uid


def test_retry_after_later_import_reuses_archive_bin_and_first_media(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, {**SWAP, "row-3": ("another-picture", 10)})
    import_media = case.project.ImportMedia
    save_project = case.resolve.SaveProject
    add_folder = case.project.AddSubFolder
    marker = case.baseline / STARTED_NAME
    calls = 0
    saves = 0

    def save_with_intent() -> bool:
        nonlocal saves
        setup = json.loads(marker.read_text())["setup"]
        assert setup["archiveName"] == "T archive 2026-11-14 093000"
        assert setup["binName"] == "VERA update 2026-11-14 093000"
        if saves == 0:
            assert setup["archiveId"] is setup["binId"] is None
            assert setup["saved"] is False
            assert not setup["media"]
        saves += 1
        return save_project()

    def add_folder_with_archive(parent: Folder, name: str) -> Folder:
        setup = json.loads(marker.read_text())["setup"]
        assert setup["archiveId"] == case.project.timelines[1].GetUniqueId()
        assert setup["saved"] is True
        assert setup["binId"] is None
        return add_folder(parent, name)

    def reject_second(paths: list[str]) -> list[Media]:
        setup = json.loads(marker.read_text())["setup"]
        assert setup["binId"] == case.project.root.children[0].GetUniqueId()
        nonlocal calls
        calls += 1
        if calls == 2:
            return []
        return import_media(paths)

    monkeypatch.setattr(case.project, "AddSubFolder", add_folder_with_archive)
    monkeypatch.setattr(case.resolve, "SaveProject", save_with_intent)
    monkeypatch.setattr(case.project, "ImportMedia", reject_second)
    with pytest.raises(UncertainResult, match="did not import"):
        case.run("safe")
    archive = case.project.timelines[1]
    folder = case.project.root.children[0]
    first_media = folder.clips[0]
    setup = json.loads(marker.read_text())["setup"]
    assert setup["archiveId"] == archive.GetUniqueId()
    assert setup["binId"] == folder.GetUniqueId()
    assert list(setup["media"].values()) == [
        {"id": first_media.GetMediaId(), "path": first_media.path}
    ]
    assert case.clip("row-2").media.name == "clip-row-2"  # type: ignore[union-attr]
    case.output = tmp_path / "retry"
    report = case.run("safe")
    assert report["status"] == "updated"
    assert report["archiveTimeline"] == archive.name
    assert case.project.timelines == [case.timeline, archive]
    assert case.project.root.children == [folder]
    assert folder.clips[0].GetMediaId() == f"media-{first_media.name}"
    assert folder.clips[0].path == first_media.path
    assert len(folder.clips) == 2
    assert calls == 3
    assert report["retainedMediaPaths"] == [first_media.path]
    assert case.read("timeline-update.json")["retainedMediaPaths"] == [first_media.path]
    assert first_media.path in case.said[-1]
    assert not marker.exists()

    case.baseline, case.output = case.output, tmp_path / "third"
    case.document, case.manifest, case.view = _build(
        "build-3",
        {"row-1": ("third-picture", 10), **SWAP, "row-3": ("another-picture", 10)},
    )
    case.script.write_text(json.dumps(case.document))
    # The retry-specific save and import spies belong to the first attempt.
    monkeypatch.setattr(case.resolve, "SaveProject", save_project)
    monkeypatch.setattr(case.project, "ImportMedia", import_media)
    monkeypatch.setattr(case.project, "AddSubFolder", add_folder)
    assert case.run("safe")["status"] == "updated"
    assert case.read("timeline-update.json")["retainedMediaPaths"] == [first_media.path]


def test_setup_retry_failure_preserves_previous_edit_failure_report_pointer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)

    def stop_before_edit(*_: Any) -> None:
        raise native.NativeUpdateError("cannot edit")

    monkeypatch.setattr(native, "swap_picture", stop_before_edit)
    with pytest.raises(UncertainResult, match="cannot edit"):
        case.run("safe")
    first = case.output
    assert (first / "update-report.json").is_file()
    marker = case.baseline / STARTED_NAME
    assert json.loads(marker.read_text())["setup"]["editsStarted"] is True
    case.project.root.children[0].clips.clear()
    case.output = tmp_path / "retry"
    with pytest.raises(UncertainResult, match="cannot be identified"):
        case.run("safe")
    assert json.loads(marker.read_text())["output"] == str(first)
    case.clip("row-1").properties["ZoomX"] = 1.25
    case.output = tmp_path / "third"
    with pytest.raises(NeedsAction, match="stopped partway") as refusal:
        case.run("safe")
    assert str(first) in str(refusal.value)


def test_retry_after_discarding_unsaved_setup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    original_import = case.project.ImportMedia
    monkeypatch.setattr(case.project, "ImportMedia", lambda _: [])
    with pytest.raises(UncertainResult, match="did not import"):
        case.run("safe")
    # Model close without saving: Resolve has the same inventory as before.
    case.project.timelines = [case.timeline]
    case.project.root.children.clear()
    case.project.SetCurrentTimeline(case.timeline)
    monkeypatch.setattr(case.project, "ImportMedia", original_import)
    case.output = tmp_path / "retry"
    assert case.run("safe")["status"] == "updated"
    assert len(case.project.timelines) == 2
    assert len(case.project.root.children) == 1


@pytest.mark.parametrize("remaining", ["archive", "nested-bin", "moved-media"])
def test_partial_setup_disappearance_does_not_admit_fresh_setup(
    remaining: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, {**SWAP, "row-3": ("another-picture", 10)})
    existing = case.project.AddSubFolder(case.project.root, "Existing")
    original_import = case.project.ImportMedia
    calls = 0

    def reject_second(paths: list[str]) -> list[Media]:
        nonlocal calls
        calls += 1
        return [] if calls == 2 else original_import(paths)

    monkeypatch.setattr(case.project, "ImportMedia", reject_second)
    with pytest.raises(UncertainResult, match="did not import"):
        case.run("safe")
    folder = case.project.root.children.pop()
    if remaining != "archive":
        case.project.timelines = [case.timeline]
    if remaining == "nested-bin":
        existing.children.append(folder)
    elif remaining == "moved-media":
        existing.clips.extend(folder.clips)
    case.project.SetCurrentTimeline(case.timeline)
    before = native.snapshot(case.timeline)
    case.output = tmp_path / "retry"
    with pytest.raises(
        UncertainResult, match=r"can no longer be found|cannot be identified"
    ):
        case.run("safe")
    assert case.project.root.children == [existing]
    assert len(case.project.timelines) == (2 if remaining == "archive" else 1)
    assert calls == 2
    assert native.snapshot(case.timeline) == before


def test_setup_only_hand_work_is_refused_without_claiming_clip_edits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    monkeypatch.setattr(case.project, "ImportMedia", lambda _: [])
    with pytest.raises(UncertainResult, match="did not import"):
        case.run("safe")
    case.clip("row-1").properties["ZoomX"] = 1.25
    case.output = tmp_path / "retry"
    saves = case.resolve.saves
    with pytest.raises(NeedsAction, match="stopped before editing any clip") as refusal:
        case.run("safe")
    assert "fresh Build" in str(refusal.value)
    assert "no later work to keep" in str(refusal.value)
    assert "preserve your work" in str(refusal.value)
    assert case.project.timelines[1].GetUniqueId() in str(refusal.value)
    assert case.project.root.children[0].GetUniqueId() in str(refusal.value)
    assert case.resolve.saves == saves
    assert len(case.project.timelines) == 2


@pytest.mark.parametrize("during_retry", [False, True])
def test_unreadable_setup_inventory_refuses_without_saving(
    during_retry: bool, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    if during_retry:
        monkeypatch.setattr(case.resolve, "SaveProject", lambda: False)
        with pytest.raises(UncertainResult, match="could not save"):
            case.run("safe")
        case.output = tmp_path / "retry"
    monkeypatch.setattr(case.project.root, "GetClipList", lambda: None)
    saves = case.resolve.saves
    with pytest.raises(NeedsAction, match="Media Pool inventory is unreadable"):
        case.run("safe")
    assert case.resolve.saves == saves
    assert case.project.timelines == [case.timeline]
    assert not case.project.root.children


def test_failed_initial_save_does_not_fence_a_new_selection(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, {**SWAP, "row-3": ("another-picture", 10)})
    save = case.resolve.SaveProject
    monkeypatch.setattr(case.resolve, "SaveProject", lambda: False)
    with pytest.raises(UncertainResult, match="could not save"):
        case.run("safe")
    assert len(case.project.timelines) == 1
    assert not case.project.root.children
    monkeypatch.setattr(case.resolve, "SaveProject", save)
    case.output = tmp_path / "retry"
    assert case.run(["2"])["status"] == "updated"


def test_save_confirmation_must_be_durable_before_archive_creation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    mark = mark_started
    marker = case.baseline / STARTED_NAME

    def fail_save_checkpoint(*args: Any) -> None:
        setup = args[-1]
        if setup["saved"] is True:
            raise OSError("save confirmation disk full")
        mark(*args)

    monkeypatch.setattr(cli, "mark_started", fail_save_checkpoint)
    with pytest.raises(UncertainResult, match="save confirmation disk full"):
        case.run("safe")
    assert case.resolve.saves == 1
    assert json.loads(marker.read_text())["setup"]["saved"] is False
    assert case.project.timelines == [case.timeline]
    assert not case.project.root.children
    case.project.root.clips.append(Media("unrelated"))
    monkeypatch.setattr(cli, "mark_started", mark)
    case.output = tmp_path / "retry"
    assert case.run("safe")["status"] == "updated"


@pytest.mark.parametrize("hand_edit", [False, True])
def test_failed_initial_save_with_unrelated_pool_change_saves_before_setup(
    hand_edit: bool, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    save = case.resolve.SaveProject
    duplicate = case.timeline.DuplicateTimeline
    monkeypatch.setattr(case.resolve, "SaveProject", lambda: False)
    with pytest.raises(UncertainResult, match="could not save"):
        case.run("safe")
    case.project.root.clips.append(Media("unrelated"))
    if hand_edit:
        case.clip("row-1").properties["ZoomX"] = 1.25
    monkeypatch.setattr(case.resolve, "SaveProject", save)

    def duplicate_after_save(name: str) -> Timeline:
        assert case.resolve.saves == 1
        return duplicate(name)

    monkeypatch.setattr(case.timeline, "DuplicateTimeline", duplicate_after_save)
    case.output = tmp_path / "retry"
    assert case.run("safe")["status"] == "updated"
    assert len(case.project.timelines) == 2
    assert len(case.project.root.clips) == 1


def test_failed_initial_save_does_not_fence_hand_work(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    save = case.resolve.SaveProject
    monkeypatch.setattr(case.resolve, "SaveProject", lambda: False)
    with pytest.raises(UncertainResult, match="could not save"):
        case.run("safe")
    case.clip("row-1").properties["ZoomX"] = 1.25
    monkeypatch.setattr(case.resolve, "SaveProject", save)
    case.output = tmp_path / "retry"
    assert case.run("safe")["status"] == "updated"
    assert case.clip("row-1").properties["ZoomX"] == 1.25


@pytest.mark.parametrize(
    "damage",
    [
        "archive",
        "archive-name",
        "archive-content",
        "bin",
        "bin-name",
        "subfolder",
        "unrecorded-media",
        "media-id",
        "path",
        "bytes",
    ],
)
def test_retry_refuses_unverified_setup_without_creating_duplicates(
    damage: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, {**SWAP, "row-3": ("another-picture", 10)})
    original_import = case.project.ImportMedia
    calls = 0

    def reject_second(paths: list[str]) -> list[Media]:
        nonlocal calls
        calls += 1
        if calls == 2:
            if damage == "unrecorded-media":
                # Resolve may write despite reporting a failed call.
                original_import(paths)
            return []
        return original_import(paths)

    monkeypatch.setattr(case.project, "ImportMedia", reject_second)
    with pytest.raises(UncertainResult, match="did not import"):
        case.run("safe")
    folder = case.project.root.children[0]
    if damage == "archive":
        case.project.timelines[1].uid = "different-archive"
    elif damage == "archive-name":
        case.project.timelines[1].name = "renamed archive"
    elif damage == "archive-content":
        case.project.timelines[1].length += 1
    elif damage == "bin":
        folder.uid = "different-bin"
    elif damage == "bin-name":
        folder.name = "renamed bin"
    elif damage == "subfolder":
        folder.children.append(Folder("unexpected", "unexpected"))
    elif damage == "media-id":
        folder.clips[0].name = "different-media"
    elif damage == "path":
        folder.clips[0].path = str(tmp_path / "other-picture")
    elif damage == "bytes":
        Path(folder.clips[0].path).write_bytes(b"changed since the import")
    before = native.snapshot(case.timeline)
    saves = case.resolve.saves
    case.output = tmp_path / "retry"
    with pytest.raises(
        UncertainResult,
        match={
            "archive": "timeline can no longer be found by its ID",
            "archive-name": "recorded archive cannot be identified",
            "archive-content": "archive copy differs",
            "bin": "recorded update bin cannot be identified",
            "bin-name": "recorded update bin cannot be identified",
            "subfolder": "unexpected subfolders",
            "media-id": "recorded replacement picture cannot be identified",
            "path": "recorded replacement picture cannot be identified",
            "unrecorded-media": "contains unrecorded media",
            "bytes": "differs from the current package",
        }[damage],
    ):
        case.run("safe")
    assert len(case.project.timelines) == 2
    assert case.project.root.children == [folder]
    assert calls == 2
    assert case.resolve.saves == saves
    assert native.snapshot(case.timeline) == before


@pytest.mark.parametrize("object_kind", ["archive", "bin"])
def test_retry_refuses_creation_with_no_returned_id(
    object_kind: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    duplicate = case.timeline.DuplicateTimeline
    add_folder = case.project.AddSubFolder
    calls = 0

    def uncertain_duplicate(name: str) -> None:
        nonlocal calls
        calls += 1
        duplicate(name + " renamed")

    def uncertain_bin(parent: Folder, name: str) -> None:
        nonlocal calls
        calls += 1
        add_folder(parent, name + " renamed")

    if object_kind == "archive":
        monkeypatch.setattr(case.timeline, "DuplicateTimeline", uncertain_duplicate)
    else:
        monkeypatch.setattr(case.project, "AddSubFolder", uncertain_bin)
    with pytest.raises(UncertainResult, match="VERA did not edit any clip"):
        case.run("safe")
    case.project.SetCurrentTimeline(case.timeline)
    case.output = tmp_path / "retry"
    with pytest.raises(UncertainResult, match="inventory changed before"):
        case.run("safe")
    assert calls == 1
    assert len(case.project.timelines) == 2
    assert len(case.project.root.children) == (1 if object_kind == "bin" else 0)
    assert not case.project.imported


def test_retry_refuses_legacy_marker_without_setup_ids(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    monkeypatch.setattr(case.project, "ImportMedia", lambda _: [])
    with pytest.raises(UncertainResult, match="did not import"):
        case.run("safe")
    marker = case.baseline / STARTED_NAME
    note = json.loads(marker.read_text())
    del note["setup"]
    marker.write_text(json.dumps(note))
    case.output = tmp_path / "retry"
    saves = case.resolve.saves
    with pytest.raises(NeedsAction, match="no recorded setup IDs"):
        case.run("safe")
    assert case.resolve.saves == saves
    assert len(case.project.timelines) == 2
    assert len(case.project.root.children) == 1
    assert json.loads(marker.read_text()) == note


def test_retry_refuses_a_different_selection_for_incomplete_setup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, {**SWAP, "row-3": ("another-picture", 10)})
    monkeypatch.setattr(case.project, "ImportMedia", lambda _: [])
    with pytest.raises(UncertainResult, match="did not import"):
        case.run("safe")
    case.output = tmp_path / "retry"
    with pytest.raises(NeedsAction, match="same script and selected rows"):
        case.run(["2"])
    assert len(case.project.timelines) == 2
    assert len(case.project.root.children) == 1


def test_longer_row_and_the_rows_after_it_are_refused_with_the_reason(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, {"row-2": ("clip-row-2", 14)})
    report = case.run("safe")
    assert report["status"] == "unchanged"
    reasons = {row["label"][:5]: row["reason"] for row in report["rowsRefused"]}
    assert "changes length from 10 to 14" in reasons["Row 2"]
    assert "would move 4 frames" in reasons["Row 3"]
    assert "cannot move or trim" in reasons["Row 3"]
    assert len(case.project.timelines) == 1
    with pytest.raises(NeedsAction, match="cannot be updated"):
        Case(tmp_path / "again", monkeypatch, {"row-2": ("clip-row-2", 14)}).run(["2"])


def test_reorder_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    case = Case(tmp_path, monkeypatch, {}, order=("row-2", "row-1", "row-3"))
    report = case.run("safe")
    assert report["status"] == "unchanged"
    assert any("changed position" in row["reason"] for row in report["rowsRefused"])


def test_conflict_row_needs_naming_and_is_reported_out_of_sync(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    editor = Item("editor-clip", 12, 4, Media("b-roll"))
    case.timeline.tracks["video", 2] = [editor]
    report = case.run("safe")
    assert report["status"] == "unchanged"
    assert report["rowsOutOfSync"][0]["reason"] == "In conflict and not named."
    assert "In conflict" in case.said[0]
    assert len(case.project.timelines) == 1

    named = Case(tmp_path / "named", monkeypatch, SWAP)
    named.timeline.tracks["video", 2] = [Item("editor-clip", 12, 4, Media("b-roll"))]
    report = named.run(["2"])
    assert report["status"] == "updated"
    assert named.clip("row-2").media.name == "new-picture"  # type: ignore[union-attr]
    kept = named.timeline.tracks["video", 2][0]
    assert (kept.start, kept.duration, kept.media.name) == (12, 4, "b-roll")  # type: ignore[union-attr]


def test_hand_moved_clip_cannot_be_swapped_even_when_named(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    case.clip("row-2").source_start = 3
    with pytest.raises(NeedsAction, match="by hand in Resolve"):
        case.run(["2"])
    assert len(case.project.timelines) == 1


def _transition(build_row: str = "row-2", duration: int = 4) -> dict[str, Any]:
    return {
        "id": "dissolve-1",
        "fromRowId": "row-1",
        "toRowId": "row-2",
        "trackId": "v",
        "boundaryFrame": 10,
        "outgoingEventId": "event-row-1",
        "incomingEventId": f"event-{build_row}",
        "requestedDurationFrames": duration,
        "alignment": "center",
        "startFrame": 10 - duration // 2,
        "endFrame": 10 + duration // 2,
        "disposition": "apply",
    }


def test_row_with_a_transition_is_updated_and_the_transition_stays(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP, transitions=[_transition()])
    case.package.manifest = {**case.package.manifest, "transitions": [_transition()]}
    dissolve = Item("dissolve", 8, 4, None)
    case.timeline.tracks["video", 1].insert(1, dissolve)
    report = case.run("safe")
    assert report["status"] == "updated"
    assert any("transition" in line for line in case.said[0].splitlines())
    assert dissolve in case.timeline.tracks["video", 1]
    assert (dissolve.start, dissolve.duration) == (8, 4)


def test_changed_transition_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP, transitions=[_transition()])
    report = case.run("safe")
    assert report["status"] == "unchanged"
    assert {row["label"][:5] for row in report["rowsRefused"]} == {"Row 1", "Row 2"}
    assert "transition" in report["rowsRefused"][0]["reason"]


def test_unconfirmed_write_stops_and_is_not_retried(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    case.clip("row-2").finalize_ok = False
    with pytest.raises(UncertainResult, match="without saving, open it again and run"):
        case.run("safe")
    assert case.read("update-attempt.json")["outcomes"][0]["status"] == "uncertain"
    report = case.read("update-report.json")
    assert report["status"] == "uncertain"
    assert report["rowsUncertain"][0]["rowId"] == "row-2"
    assert len(case.project.timelines) == 2  # The archive still has his work.
    assert case.resolve.reopens == 0
    assert not (case.output / "row-timeline-map.json").exists()
    assert not (case.output / "timeline-update.json").exists()


def test_losing_his_marker_on_the_swapped_clip_stops_the_update(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    clip = case.clip("row-2")
    clip.markers[5] = {"name": "fix colour here", "customData": ""}
    clip.finalize_drops_markers = True
    with pytest.raises(UncertainResult, match="your markers"):
        case.run("safe")


def test_rows_named_out_of_order_are_applied_and_recorded_in_plan_order(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, {**SWAP, "row-3": ("another-picture", 10)})
    report = case.run(["3", "2"])
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["row-2", "row-3"]
    attempt = case.read("update-attempt.json")
    first, second = (outcome["receipt"] for outcome in attempt["outcomes"])
    assert attempt["completed"] and first["after"] == second["before"]
    assert attempt["baseline"] == second["after"]


def test_timeline_edited_while_plan_is_shown_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)

    def choose(_plans: Any) -> str:
        case.clip("row-1").properties["ZoomX"] = 2.0
        return "safe"

    with pytest.raises(NeedsAction, match="changed while the plan was shown"):
        cli.update_once(
            cli.UpdateOptions(case.baseline, case.script, case.output),
            choose,
            emit=lambda _: None,
            resolve_factory=lambda: case.resolve,
            prepare=case.prepare,
        )
    assert len(case.project.timelines) == 1


def test_row_left_out_stays_out_of_sync_and_keeps_the_earlier_baseline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, {**SWAP, "row-3": ("another-picture", 10)})
    report = case.run(["2"])
    assert report["status"] == "updated"
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["row-2"]
    assert [row["rowId"] for row in report["rowsOutOfSync"]] == ["row-3"]
    assert case.clip("row-3").media.name == "clip-row-3"  # type: ignore[union-attr]
    assert not report["baselineComplete"]
    assert "remembers them" in case.said[-1]

    # The partial update's folder is the baseline for finishing the job later.
    later = timeline_baseline.load_baseline(case.output)
    assert (
        observe_current(case.resolve, later.saved, later.view)["differenceCount"] == 0
    )
    case.baseline, case.output = case.output, tmp_path / "second"
    case.manifest = {**case.manifest, "buildId": "build-3"}
    report = case.run("safe")
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["row-3"]
    assert report["baselineComplete"]
    assert case.clip("row-3").media.name == "another-picture"  # type: ignore[union-attr]
    assert case.clip("row-2").media.name == "new-picture"  # type: ignore[union-attr]
    assert len(case.project.timelines) == 3  # One archive per update.
    final = timeline_baseline.load_baseline(case.output)
    assert (
        observe_current(case.resolve, final.saved, final.view)["differenceCount"] == 0
    )


@pytest.mark.parametrize(
    ("version", "build", "allowed"),
    [
        ("21.1.0", 14, False),
        ("21.1.1", 10, True),
        ("21.1.2", 3, False),
        ("21.2.0", 6, True),
        ("21.2.1", 6, False),
    ],
)
def test_update_studio_admission_before_any_timeline_read(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    version: str,
    build: int,
    allowed: bool,
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP)
    case.resolve.version = [*map(int, version.split(".")), build, ""]
    if allowed:
        assert case.run(None)["status"] == "unchanged"
        assert "Safe to update" in case.said[0]
        return

    def unexpected_read() -> Any:
        pytest.fail("Update read the project manager before verifying Studio support")

    monkeypatch.setattr(case.resolve, "GetProjectManager", unexpected_read)
    with pytest.raises(NeedsAction) as refused:
        case.run("safe")
    assert str(refused.value) == (
        "unsupported connected Resolve edition or build. "
        f"Found Resolve Studio {version} build {build}. "
        "VERA accepts Resolve Studio 21.1.1 build 10, 21.2.0 build 6, 21.2.1 build 7."
    )


def test_studio_2121_can_grow_one_row_in_place(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=(21, 2, 1, 7))
    report = case.run("safe")
    assert report["status"] == "updated"
    assert report["baselineComplete"]
    assert (case.clip("row-2").duration, case.clip("row-3").start) == (14, 24)
    assert len(case.project.timelines) == 2
    assert case.resolve.reopens == 1


def test_studio_2121_refuses_an_update_that_does_not_lengthen_a_row(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP, version=(21, 2, 1, 7))
    with pytest.raises(NeedsAction, match="can lengthen one existing row at a time"):
        case.run(["2"])
    assert len(case.project.timelines) == 1
    assert case.resolve.reopens == 0


def test_studio_2121_refuses_an_update_with_a_hand_added_transition(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=(21, 2, 1, 7))
    dissolve = Item("dissolve", 18, 4, None)
    dissolve.timeline = case.timeline
    case.timeline.tracks["video", 1].append(dissolve)
    with pytest.raises(
        NeedsAction, match="has not been checked with Resolve transitions"
    ):
        case.run("safe")
    assert len(case.project.timelines) == 1
    assert case.resolve.reopens == 0


def test_non_picture_change_is_refused() -> None:
    document, manifest, view = _build("b1", {row: (row, 10) for row in ROWS})
    _, new_manifest, new_view = _build("b2", {**{r: (r, 10) for r in ROWS}})
    view["events"][1]["v2Event"]["kind"] = "narration"
    new_view["events"][1]["v2Event"]["kind"] = "narration"
    new_view["events"][1]["v2Event"]["provenance"]["deliveredSourceHash"] = "other"
    row = {
        "rowId": "row-2",
        "scriptChange": "changed",
        "reordered": False,
        "shiftFrames": 0,
        "baselineStartFrame": 10,
        "baselineEndFrame": 20,
        "currentStartFrame": 10,
        "currentEndFrame": 20,
        "state": "script_changed",
        "reason": "",
        "hazards": [],
    }
    plans = planning.plan_rows(
        baseline_manifest=manifest,
        baseline_view=view,
        baseline_document=document,
        current_manifest=new_manifest,
        current_view=new_view,
        current_document=document,
        saved_map={
            "rows": [{"items": [{"eventId": "event-row-2", "resolveItemId": "uid-2"}]}]
        },
        comparison={"rows": [row]},
        observation={
            "rows": [{"items": [{"resolveItemId": "uid-2", "status": ["unchanged"]}]}]
        },
        takes={"uid-2": 0},
    )
    assert "narration, music" in plans[0]["refusal"]
    assert plans[0]["edits"] == []


def test_plan_and_attempt_match_the_contract_fixture(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The TypeScript #328 contract loads this same file; see its test."""
    case = Case(tmp_path, monkeypatch, {**SWAP, "row-3": ("clip-row-3", 12)})
    case.run("safe")
    attempt = case.read("update-attempt.json")
    assert attempt["plan"]["hash"] == planning.outbound_hash(
        {key: value for key, value in attempt["plan"].items() if key != "hash"}
    )
    assert [item["disposition"] for item in attempt["plan"]["changes"]] == [
        "selected",
        "blocked",
    ]
    if os.environ.get("VERA_WRITE_UPDATE_FIXTURE") == "1":
        FIXTURE.write_text(json.dumps(attempt, sort_keys=True, indent=2) + "\n")
    assert json.loads(FIXTURE.read_text()) == attempt


# --- Resolve Studio 21.2: rows may change length and later rows move in place.

V212 = (21, 2, 0, 6)
LONGER = {"row-2": ("clip-row-2", 14)}


def test_longer_row_moves_later_rows_in_place_and_keeps_their_finishing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    graded = case.clip("row-3")
    graded.nodes, graded.properties["ZoomX"] = 3, 1.4
    graded.markers[4] = {"name": "hand note", "customData": ""}
    editor = Item("editor-clip", 22, 4, Media("b-roll"))
    editor.timeline = case.timeline
    case.timeline.tracks["video", 2] = [editor]
    report = case.run("safe")
    assert report["status"] == "updated"
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["row-2"]
    assert [row["rowId"] for row in report["rowsMovedAlong"]] == ["row-3"]
    assert "Also moves: Row 3" in case.said[0] and "10 to 14 frames" in case.said[0]
    grown = case.clip("row-2")
    assert (grown.start, grown.duration) == (10, 14)
    assert (graded.start, graded.duration) == (24, 10)
    assert (graded.nodes, graded.properties["ZoomX"]) == (3, 1.4)
    assert graded.markers[4]["name"] == "hand note"
    assert (editor.start, editor.duration) == (26, 4)  # It rode along with row 3.
    assert case.clip("row-1").start == 0
    assert len(case.project.timelines) == 2 and case.resolve.reopens == 1
    assert case.read("update-attempt.json")["completed"]
    after = timeline_baseline.load_baseline(case.output)
    assert after.manifest["buildId"] == "build-2"
    observed = observe_current(case.resolve, after.saved, after.view)
    assert observed["differenceCount"] == 1  # Only the clip he added himself.

    # A further edit starts from this update: row 2 goes back to its old length.
    case.baseline, case.output = case.output, tmp_path / "second"
    case.document, manifest, case.view = _build(
        "build-3", {row: (f"clip-{row}", 10) for row in ROWS}
    )
    case.manifest = manifest
    case.script.write_text(json.dumps(case.document))
    report = case.run("safe")
    assert report["status"] == "updated"
    assert (grown.duration, graded.start, editor.start) == (10, 20, 22)


def test_atomic_retime_clears_only_the_overlap_from_the_editor_clips_old_position(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    coupled = Item("moves-with-row-3", 22, 4, Media("b-roll"))
    unrelated = Item("spans-rows-1-and-2", 8, 4, Media("b-roll"))
    for clip in (coupled, unrelated):
        clip.timeline = case.timeline
    case.timeline.tracks["video", 2] = [unrelated, coupled]

    report = case.run("safe")

    assert report["status"] == "unchanged"
    assert "An unassigned editor clip overlaps" in case.said[0]
    assert "An editor clip attributed to another row overlaps" not in case.said[0]
    assert (unrelated.start, coupled.start) == (8, 22)


def test_all_safe_rows_waits_when_a_row_of_a_length_change_is_in_conflict(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    editor = Item("editor-clip", 8, 4, Media("b-roll"))  # Across the 1|2 cut.
    editor.timeline = case.timeline
    case.timeline.tracks["video", 2] = [editor]
    report = case.run("safe")
    assert report["status"] == "unchanged" and len(case.project.timelines) == 1
    # Naming the row in conflict is the explicit go-ahead; row 3 only moves.
    named = Case(tmp_path / "one", monkeypatch, LONGER, version=V212)
    clip = _hand_clip(named, "editor-clip", 8, 4)
    report = named.run(["2"])
    assert report["status"] == "updated" and clip.start == 8
    assert (named.clip("row-2").duration, named.clip("row-3").start) == (14, 24)


def test_shorter_row_trims_first_and_pulls_later_rows_earlier(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, {"row-1": ("clip-row-1", 6)}, version=V212)
    report = case.run("safe")
    assert report["status"] == "updated"
    assert [
        (item.start, item.duration) for item in case.timeline.tracks["video", 1]
    ] == [(0, 6), (6, 10), (16, 10)]
    assert case.timeline.GetEndFrame() == 26


def test_length_change_moves_music_warning_marker_and_refreshes_its_note(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(
        tmp_path, monkeypatch, LONGER, version=V212, bed="theme", short_bed=True
    )
    baseline_marker = _attach_music_warning_marker(
        case.package.manifest, case.package.view, 26, "Music ends at frame 26"
    )
    _attach_music_warning_marker(case.manifest, case.view, 30, "Music ends at frame 30")
    case.timeline.markers[26] = {
        "color": "Yellow",
        "name": baseline_marker["name"],
        "note": baseline_marker["note"],
        "duration": 1,
        "customData": _marker_stamp(baseline_marker),
    }

    bed = _bed(case)
    report = case.run("safe")

    assert report["status"] == "updated"
    assert list(case.timeline.markers) == [30]
    assert case.timeline.markers[30]["note"] == "Music ends at frame 30"
    assert _bed(case) is bed and (bed.start, bed.duration) == (24, 6)
    assert not any("markers are not updated" in line for line in case.said)


def test_new_longer_narration_replaces_the_clip_and_carries_its_settings(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    voices = {row: f"voice-{row}" for row in ROWS}
    case = Case(
        tmp_path,
        monkeypatch,
        LONGER,
        version=V212,
        voices=voices,
        new_voices={**voices, "row-2": "retake"},
    )
    old = case.clip("row-2", "voice")
    old.properties["AudioVolume"] = -6.0
    old.fades = {"FadeIn": 4.0, "FadeOut": 4.0}
    report = case.run("safe")
    assert report["status"] == "updated"
    assert any("new recording" in line for line in case.said[0].splitlines())
    tones = sorted(case.timeline.tracks["audio", 1], key=lambda item: item.start)
    assert [(t.start, t.duration) for t in tones] == [(0, 10), (10, 14), (24, 10)]
    new = tones[1]
    assert new is not old and new.media.name == "retake"  # type: ignore[union-attr]
    assert new.properties["AudioVolume"] == -6.0 and new.fades["FadeIn"] == 4.0
    assert new.color == "" and case.timeline.GetTrackCount("audio") == 1
    after = timeline_baseline.load_baseline(case.output)
    assert (
        observe_current(case.resolve, after.saved, after.view)["differenceCount"] == 0
    )


def test_script_transition_on_the_opened_cut_is_put_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    plan = {
        **_transition(),
        "fromRowId": "row-2",
        "toRowId": "row-3",
        "boundaryFrame": 20,
        "outgoingEventId": "event-row-2",
        "incomingEventId": "event-row-3",
        "startFrame": 18,
        "endFrame": 22,
        "effectIdentity": {"name": "Cross Dissolve", "category": "simple"},
    }
    moved = {**plan, "boundaryFrame": 24, "startFrame": 22, "endFrame": 26}
    case = Case(
        tmp_path,
        monkeypatch,
        LONGER,
        version=V212,
        old_transitions=[plan],
        transitions=[moved],
    )
    dissolve = Item("dissolve", 18, 4, None)
    dissolve.timeline = case.timeline
    case.timeline.tracks["video", 1].append(dissolve)
    report = case.run("safe")
    assert report["status"] == "updated"
    assert any("puts the script's transition back" in line for line in case.said)
    spans = [
        (item.start, item.duration)
        for item in case.timeline.tracks["video", 1]
        if item.media is None
    ]
    assert spans == [(22, 4)] and dissolve not in case.timeline.tracks["video", 1]


def test_hand_made_transition_on_the_opened_cut_stops_before_any_change(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    dissolve = Item("dissolve", 18, 4, None)
    dissolve.timeline = case.timeline
    case.timeline.tracks["video", 1].append(dissolve)
    report = case.run("safe")
    assert report["status"] == "unchanged"
    assert "made by hand at frame 18" in report["rowsRefused"][0]["reason"]
    assert "Refused" in case.said[0]  # He sees it in the plan, before agreeing.
    assert len(case.project.timelines) == 1 and case.clip("row-2").duration == 10


def test_hand_made_transition_between_rows_that_move_together_goes_along(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, {"row-1": ("clip-row-1", 14)}, version=V212)
    dissolve = Item("dissolve", 18, 4, None)  # On the 2|3 cut at frame 20.
    dissolve.timeline = case.timeline
    case.timeline.tracks["video", 1].append(dissolve)
    report = case.run("safe")
    assert report["status"] == "updated"
    assert dissolve in case.timeline.tracks["video", 1]
    assert (dissolve.start, dissolve.duration) == (22, 4)


def test_a_reordered_row_and_a_hand_changed_later_clip_no_longer_block_the_update(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(planning, "ALLOW_ROW_STRUCTURE_CHANGES", True)
    case = Case(
        tmp_path, monkeypatch, {}, version=V212, order=("row-2", "row-1", "row-3")
    )
    report = case.run("safe")
    assert report["status"] == "updated" and not report["rowsRefused"]
    assert [case.clip(row).start for row in ROWS] == [10, 0, 20]

    moved = Case(tmp_path / "moved", monkeypatch, LONGER, version=V212)
    moved.clip("row-3").source_start = 3  # Slides as it stands.
    report = moved.run("safe")
    assert report["status"] == "updated"
    assert _places(moved) == [(0, 10), (10, 14), (24, 10)]
    assert moved.clip("row-3").source_start == 3


def test_same_length_swap_still_works_alone_on_the_newer_resolve(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP, version=V212)
    report = case.run("safe")
    assert report["status"] == "updated"
    assert case.clip("row-2").media.name == "new-picture"  # type: ignore[union-attr]
    assert timeline_baseline.load_baseline(case.output).updated_in_place


def _hand_clip(case: Case, uid: str, start: int, length: int, track: int = 2) -> Item:
    clip = Item(uid, start, length, Media("b-roll"))
    clip.timeline = case.timeline
    case.timeline.tracks.setdefault(("video", track), []).append(clip)
    return clip


def test_hand_transition_starting_on_the_cut_is_also_refused_in_the_plan(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    dissolve = Item("dissolve", 20, 4, None)  # Starts on the 2|3 cut.
    dissolve.timeline = case.timeline
    case.timeline.tracks["video", 1].append(dissolve)
    report = case.run("safe")
    assert report["status"] == "unchanged"
    assert "made by hand at frame 20" in report["rowsRefused"][0]["reason"]
    assert case.clip("row-2").duration == 10


def test_script_adding_a_transition_to_a_changed_row_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    added = {
        **_transition(),
        "fromRowId": "row-2",
        "toRowId": "row-3",
        "boundaryFrame": 24,
        "startFrame": 22,
        "endFrame": 26,
        "effectIdentity": {"name": "Cross Dissolve", "category": "simple"},
    }
    case = Case(tmp_path, monkeypatch, LONGER, version=V212, transitions=[added])
    report = case.run("safe")
    assert report["status"] == "unchanged"
    assert any("adds a transition" in row["reason"] for row in report["rowsRefused"])
    assert len(case.project.timelines) == 1


def test_swap_on_a_moving_row_keeps_its_script_transition_without_doubling_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    plan = {
        **_transition(),
        "fromRowId": "row-2",
        "toRowId": "row-3",
        "boundaryFrame": 20,
        "outgoingEventId": "event-row-2",
        "incomingEventId": "event-row-3",
        "startFrame": 18,
        "endFrame": 22,
        "effectIdentity": {"name": "Cross Dissolve", "category": "simple"},
    }
    case = Case(
        tmp_path,
        monkeypatch,
        {"row-1": ("clip-row-1", 14), "row-2": ("new-picture", 10)},
        version=V212,
        old_transitions=[plan],
        transitions=[{**plan, "boundaryFrame": 24, "startFrame": 22, "endFrame": 26}],
    )
    dissolve = Item("dissolve", 18, 4, None)
    dissolve.timeline = case.timeline
    case.timeline.tracks["video", 1].append(dissolve)
    report = case.run("safe")
    assert report["status"] == "updated"
    assert case.clip("row-2").media.name == "new-picture"  # type: ignore[union-attr]
    dissolves = [i for i in case.timeline.tracks["video", 1] if i.media is None]
    assert dissolves == [dissolve] and dissolve.start == 22


def test_two_clips_are_never_put_on_top_of_each_other(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, SWAP, version=V212)
    _hand_clip(case, "stays", 6, 4)
    _hand_clip(case, "moves", 10, 4)
    with pytest.raises(retime.RetimePrecheckError, match="on top of each other"):
        retime.precheck(case.timeline, [], {"moves": -4}, [])


def test_a_clip_he_added_that_a_shorter_row_cannot_hold_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, {"row-1": ("clip-row-1", 6)}, version=V212)
    _hand_clip(case, "stays", 6, 4)  # Row 2 would now play under it.
    _hand_clip(case, "moves", 10, 4)
    report = case.run("safe")
    assert report["status"] == "unchanged"
    assert any("too short to hold it" in r["reason"] for r in report["rowsRefused"])
    assert case.clip("row-1").duration == 10 and len(case.project.timelines) == 1


def test_end_card_past_the_last_row_moves_and_the_result_is_accepted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    card = _hand_clip(case, "end-card", 30, 5)
    report = case.run("safe")
    assert report["status"] == "updated"
    assert (card.start, card.duration) == (34, 5)
    assert case.timeline.GetEndFrame() == 39


def test_one_row_longer_and_a_later_one_shorter(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(
        tmp_path,
        monkeypatch,
        {"row-1": ("clip-row-1", 14), "row-2": ("clip-row-2", 6)},
        version=V212,
    )
    report = case.run("safe")
    assert report["status"] == "updated"
    assert [(i.start, i.duration) for i in case.timeline.tracks["video", 1]] == [
        (0, 14),
        (14, 6),
        (20, 10),
    ]


def test_failed_length_change_reports_every_row_as_unconfirmed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    case.clip("row-2").resize_ok = False  # Fails after row 3 has already moved.
    with pytest.raises(UncertainResult, match="without saving, open it again and run"):
        case.run("safe")
    attempt = case.read("update-attempt.json")
    assert [o["status"] for o in attempt["outcomes"]] == ["uncertain"]
    report = case.read("update-report.json")
    assert [row["rowId"] for row in report["rowsUncertain"]] == ["row-2", "row-3"]
    assert not report["rowsOutOfSync"]
    assert not (case.output / "row-timeline-map.json").exists()


def _bed(case: Case) -> Item:
    return case.timeline.tracks["audio", 5][0]


def test_music_bed_under_a_lengthened_row_is_extended_in_place(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212, bed="theme")
    bed = _bed(case)
    bed.properties["AudioVolume"] = -18.0
    bed.fades = {"FadeIn": 6.0, "FadeOut": 12.0}
    report = case.run("safe")
    assert report["status"] == "updated"
    assert _bed(case) is bed and (bed.start, bed.duration) == (0, 34)
    assert bed.properties["AudioVolume"] == -18.0 and bed.fades["FadeOut"] == 12.0
    after = timeline_baseline.load_baseline(case.output)
    assert (
        observe_current(case.resolve, after.saved, after.view)["differenceCount"] == 0
    )


def test_music_bed_is_left_alone_by_a_same_length_swap_on_either_version(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for number, version in enumerate(((21, 1, 1, 10), V212)):
        case = Case(
            tmp_path / str(number), monkeypatch, SWAP, version=version, bed="theme"
        )
        bed = _bed(case)
        report = case.run("safe")
        assert report["status"] == "updated"
        assert case.clip("row-2").media.name == "new-picture"  # type: ignore[union-attr]
        assert _bed(case) is bed and (bed.start, bed.duration) == (0, 30)


def test_music_bed_changed_to_another_file_is_refused_not_dropped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(
        tmp_path, monkeypatch, LONGER, version=V212, bed="theme", new_bed="other"
    )
    report = case.run("safe")
    # The song change is refused and stays out of sync; the bed it is on is
    # kept, not dropped, and only stretched over the row that grew.
    assert [r["rowId"] for r in report["rowsRefused"]] == ["row-1"]
    assert "music or source sound" in report["rowsRefused"][0]["reason"]
    assert report["status"] == "updated" and not report["baselineComplete"]
    assert (_bed(case).media.name, _bed(case).duration) == ("theme", 34)  # type: ignore[union-attr]


# --- #593: choose individual changed rows when the length changes.

TWO = {"row-1": ("clip-row-1", 14), "row-3": ("clip-row-3", 6)}


def _places(case: Case) -> list[tuple[int, int]]:
    return [(i.start, i.duration) for i in case.timeline.tracks["video", 1]]


def test_one_of_two_length_changes_is_applied_alone_and_the_plan_says_so(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, TWO, version=V212)
    graded = case.clip("row-2")
    graded.nodes, graded.properties["ZoomX"] = 3, 1.4
    report = case.run(["1"])
    plan = case.said[0]
    assert "Safe to update" in plan and "Row 1" in plan and "Row 3" in plan
    assert "Also moves: Row 2" in plan  # Disclosed before anything is written.
    assert "must be chosen together" not in plan
    # Row 1 has its new length; row 3 only moves and keeps its old length.
    assert report["status"] == "updated"
    assert _places(case) == [(0, 14), (14, 10), (24, 10)]
    assert (graded.nodes, graded.properties["ZoomX"]) == (3, 1.4)
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["row-1"]
    assert [row["rowId"] for row in report["rowsMovedAlong"]] == ["row-2", "row-3"]
    assert [row["rowId"] for row in report["rowsOutOfSync"]] == ["row-3"]
    assert not report["baselineComplete"]
    # The archive is the original timeline, untouched.
    archive = case.project.timelines[1]
    assert [(i.start, i.duration) for i in archive.tracks["video", 1]] == [
        (0, 10),
        (10, 10),
        (20, 10),
    ]
    assert case.resolve.reopens == 1
    attempt = case.read("update-attempt.json")
    assert [
        (item["change"]["id"], item["disposition"])
        for item in attempt["plan"]["changes"]
    ] == [("timeline-length-change", "selected"), ("row-3", "skipped")]
    roles = {
        edit["rowId"]: edit["role"]
        for edit in attempt["plan"]["changes"][0]["change"]["edits"]
    }
    assert roles == {
        "row-1": "chosen",
        "row-2": "moves along",
        "row-3": "moves along",  # Its own new length was not chosen.
    }
    assert attempt["completed"] and attempt["plan"]["hash"] == planning.outbound_hash(
        {k: v for k, v in attempt["plan"].items() if k != "hash"}
    )


def test_the_row_left_out_is_still_out_of_sync_for_the_next_update(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, TWO, version=V212)
    case.run(["1"])
    record = case.read("timeline-update.json")
    assert record["mode"] == "mixed" and record["updatedRows"] == ["row-1"]
    after = timeline_baseline.load_baseline(case.output)
    assert after.manifest["events"][-1]["recordRange"]["endFrame"] == 34
    observed = observe_current(case.resolve, after.saved, after.view)
    assert observed["differenceCount"] == 0  # The folder describes what Resolve holds.

    # Running the same script again finds row 3 still waiting, and applies it.
    case.baseline, case.output = case.output, tmp_path / "second"
    case.document, case.manifest, case.view = _build(
        "build-3", {**{r: (f"clip-{r}", 10) for r in ROWS}, **TWO}
    )
    case.script.write_text(json.dumps(case.document))
    report = case.run("safe")
    assert "Row 3" in case.said[0] and "10 to 6 frames" in case.said[0]
    assert "Row 1" not in case.said[0].split("Safe to update:")[1].split("Row 3")[0]
    assert report["status"] == "updated" and report["baselineComplete"]
    assert _places(case) == [(0, 14), (14, 10), (24, 6)]
    final = timeline_baseline.load_baseline(case.output)
    assert (
        observe_current(case.resolve, final.saved, final.view)["differenceCount"] == 0
    )


def test_choosing_the_other_row_pulls_the_earlier_ones_nowhere(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, TWO, version=V212)
    report = case.run(["3"])
    assert report["status"] == "updated"
    assert _places(case) == [(0, 10), (10, 10), (20, 6)]
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["row-3"]
    assert not report["rowsMovedAlong"]
    assert [row["rowId"] for row in report["rowsOutOfSync"]] == ["row-1"]


def test_choosing_every_changed_row_still_brings_the_whole_timeline_to_the_script(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, TWO, version=V212)
    report = case.run("safe")
    assert report["status"] == "updated" and report["baselineComplete"]
    assert _places(case) == [(0, 14), (14, 10), (24, 6)]
    assert case.read("timeline-update.json")["mode"] == "full"


def test_rows_chosen_in_any_order_give_the_same_frozen_plan(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    hashes = []
    for number, choice in enumerate((["1", "3"], ["3", "1"])):
        case = Case(tmp_path / str(number), monkeypatch, TWO, version=V212)
        case.run(choice)
        hashes.append(case.read("update-plan.json")["hash"])
    assert hashes[0] == hashes[1]


def test_a_row_that_follows_another_cannot_be_chosen_on_its_own(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212, bed="theme")
    with pytest.raises(NeedsAction, match="no change of its own"):
        case.run(["1"])  # Row 1's bed only follows row 2's new length.
    assert len(case.project.timelines) == 1


def test_a_later_row_trimmed_by_hand_slides_and_stays_his(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, {"row-1": ("clip-row-1", 14)}, version=V212)
    case.clip("row-3").source_start = 3
    report = case.run("safe")
    assert report["status"] == "updated" and not report["rowsRefused"]
    assert _places(case) == [(0, 14), (14, 10), (24, 10)]
    after = timeline_baseline.load_baseline(case.output)
    seen = observe_current(case.resolve, after.saved, after.view)
    assert seen["differenceCount"] == 1  # Still reported as a change he made.


def test_a_refused_row_does_not_stop_a_change_that_does_not_depend_on_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    changed = {"row-1": ("clip-row-1", 14), "row-3": ("clip-row-3", 14)}
    case = Case(tmp_path, monkeypatch, changed, version=V212)
    _hand_clip(case, "over-the-cut", 8, 4)  # Rows 1|2 would move by different amounts.
    report = case.run("safe")
    # Row 3 is last, so nothing has to move for it; row 1 cannot change length.
    assert report["status"] == "updated"
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["row-3"]
    assert [row["rowId"] for row in report["rowsRefused"]] == ["row-1"]
    assert "different amounts" in report["rowsRefused"][0]["reason"]
    assert _places(case) == [(0, 10), (10, 10), (20, 14)]


def test_a_script_marker_follows_its_row_and_ties_nothing_together(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, TWO, version=V212, bed="theme", short_bed=True)
    _markers(case)
    assert case.run(["1"])["status"] == "updated"
    assert _places(case) == [(0, 14), (14, 10), (24, 10)]
    # Row 3 kept its earlier clips and slid 4 frames, so its warning did too.
    assert {f: m["note"] for f, m in case.timeline.markers.items()} == {
        30: "Music ends at frame 30"
    }


def test_a_marker_that_belongs_to_nothing_ties_the_length_changes_together(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def loose(case: Case) -> Case:
        for manifest, view in (
            (case.package.manifest, case.package.view),
            (case.manifest, case.view),
        ):
            _attach_music_warning_marker(manifest, view, 26, "Loose")
            manifest["events"][-1]["provenance"]["blockId"] = None
        return case

    case = loose(Case(tmp_path, monkeypatch, TWO, version=V212))
    with pytest.raises(NeedsAction, match="must be updated together"):
        case.run(["1"])
    assert len(case.project.timelines) == 1
    assert "Must be chosen together with" in case.said[0]
    assert "follow the whole timeline" in case.said[0]
    # "All safe rows" chooses them together, and they are applied together.
    case = loose(Case(tmp_path / "all", monkeypatch, TWO, version=V212))
    assert case.run("safe")["status"] == "updated"
    assert _places(case) == [(0, 14), (14, 10), (24, 6)]


def test_rows_tied_together_are_not_held_back_by_a_clip_that_moves_with_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, TWO, version=V212)
    for manifest, view in (
        (case.package.manifest, case.package.view),
        (case.manifest, case.view),
    ):
        _attach_music_warning_marker(manifest, view, 26, "Loose")
        manifest["events"][-1]["provenance"]["blockId"] = None
    his = _hand_clip(case, "his", 14, 4)  # Over row 2, which only moves.
    report = case.run("safe")
    assert report["status"] == "updated" and his.start == 18, case.said
    assert case.said[0].count("Also moves: Row 2") == 1


def test_one_row_tied_to_the_whole_timeline_needs_no_companion(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    for manifest, view in (
        (case.package.manifest, case.package.view),
        (case.manifest, case.view),
    ):
        _attach_music_warning_marker(manifest, view, 26, "Loose")
        manifest["events"][-1]["provenance"]["blockId"] = None
    assert case.run(["2"])["status"] == "updated"
    assert "together with" not in case.said[0]
    assert "Also moves: Row 3" in case.said[0]


def test_a_swap_that_keeps_the_length_is_chosen_without_the_length_changes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(
        tmp_path, monkeypatch, {**TWO, "row-2": ("new-picture", 10)}, version=V212
    )
    report = case.run(["2"])
    assert report["status"] == "updated"
    assert case.clip("row-2").media.name == "new-picture"  # type: ignore[union-attr]
    assert _places(case) == [(0, 10), (10, 10), (20, 10)]
    assert sorted(row["rowId"] for row in report["rowsOutOfSync"]) == ["row-1", "row-3"]


def test_clearing_a_choice_that_fails_the_live_check_writes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, {"row-1": ("clip-row-1", 14)}, version=V212)
    _hand_clip(case, "stays", 2, 4)
    _hand_clip(case, "moves", 10, 4)
    stays = case.timeline.tracks["video", 2][0]
    stays.start, stays.duration = 12, 4  # Row 2's move would land on top of it.
    report = case.run("safe")
    assert report["status"] == "unchanged"
    assert len(case.project.timelines) == 1 and _places(case) == [
        (0, 10),
        (10, 10),
        (20, 10),
    ]


def test_a_tampered_mixed_record_is_refused_before_resolve_is_asked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, TWO, version=V212)
    case.run(["1"])
    record_path = case.output / "timeline-update.json"
    good = record_path.read_text()
    changes: list[dict[str, Any]] = [
        {"updatedRows": ["row-3"]},
        {"updatedRows": []},
        {"mode": "other"},
    ]
    for change in changes:
        record_path.write_text(json.dumps({**json.loads(good), **change}))
        with pytest.raises(ValueError):
            timeline_baseline.load_baseline(case.output)
    record_path.write_text(good)
    timeline_baseline.load_baseline(case.output)


# --- #593 review round 1.


def test_a_same_length_narration_retake_is_never_swept_in_by_choosing_another_row(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    voices = {row: f"voice-{row}" for row in ROWS}
    case = Case(
        tmp_path,
        monkeypatch,
        {"row-1": ("clip-row-1", 14)},
        version=V212,
        voices=voices,
        new_voices={**voices, "row-2": "retake"},
    )
    spoken = case.clip("row-2", "voice")
    report = case.run(["1"])
    assert report["status"] == "updated"
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["row-1"]
    assert "narration" in case.said[0]  # Why row 2 cannot be chosen alone.
    assert [row["rowId"] for row in report["rowsOutOfSync"]] == ["row-2"]
    # Row 2 only moved; its own recording and clip were not replaced.
    assert case.clip("row-2", "voice") is spoken
    assert spoken.media.name == "voice-row-2"  # type: ignore[union-attr]
    assert spoken.start == 14
    assert case.read("timeline-update.json")["mode"] == "mixed"


def test_a_picture_swap_with_a_hand_trimmed_narration_is_chosen_without_moving_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    voices = {row: f"voice-{row}" for row in ROWS}
    case = Case(
        tmp_path,
        monkeypatch,
        {"row-1": ("clip-row-1", 14), "row-2": ("new-picture", 10)},
        version=V212,
        voices=voices,
    )
    case.clip("row-2", "voice").source_start = 3  # Trimmed by hand.
    report = case.run(["2"])  # Hand work on the row itself: he names it.
    assert report["status"] == "updated"
    assert [row["rowId"] for row in report["rowsUpdated"]] == ["row-2"]
    assert case.clip("row-2").media.name == "new-picture"  # type: ignore[union-attr]
    assert (case.clip("row-2").start, case.clip("row-2", "voice").start) == (10, 10)
    assert not report["rowsRefused"]  # Row 1 could still slide it.
    assert "In conflict" in case.said[0]  # Offered, and not by "all safe rows".


def _markers(case: Case) -> None:
    baseline_marker = _attach_music_warning_marker(
        case.package.manifest, case.package.view, 26, "Music ends at frame 26"
    )
    _attach_music_warning_marker(case.manifest, case.view, 30, "Music ends at frame 30")
    case.timeline.markers[26] = {
        "color": "Yellow",
        "name": baseline_marker["name"],
        "note": baseline_marker["note"],
        "duration": 1,
        "customData": _marker_stamp(baseline_marker),
    }


def test_a_marker_does_not_spread_one_rows_refusal_to_another(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, TWO, version=V212, bed="theme", short_bed=True)
    _markers(case)
    _hand_clip(case, "over-the-cut", 8, 4)  # Rows 1|2 would move by different amounts.
    report = case.run("safe")
    assert [r["rowId"] for r in report["rowsUpdated"]] == ["row-3"]
    assert [r["rowId"] for r in report["rowsRefused"]] == ["row-1"]
    assert "different amounts" in report["rowsRefused"][0]["reason"]
    assert "Must be chosen together" not in case.said[0]
    assert "Refused" in case.said[0]  # Before he chooses anything.


def test_two_rows_that_each_pass_but_together_collide_are_refused_before_any_write(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    both = {"row-1": ("clip-row-1", 14), "row-3": ("clip-row-3", 14)}
    case = Case(tmp_path, monkeypatch, both, version=V212, bed="theme")
    bed = _bed(case)
    bed.handle = 6  # Room to stretch 4 frames for one row, not 8 for both.
    with pytest.raises(NeedsAction, match="too short"):
        case.run(["1", "3"])
    assert "Safe to update" in case.said[0] and "Row 1" in case.said[0]
    assert "Refused" not in case.said[0]  # Each is fine alone, so both were offered.
    assert len(case.project.timelines) == 1 and case.resolve.saves == 0
    assert (bed.start, bed.duration, case.clip("row-3").start) == (0, 30, 20)
    assert not case.output.joinpath("update-plan.json").exists()
    # Chosen one at a time, each is accepted.
    alone = Case(tmp_path / "alone", monkeypatch, both, version=V212, bed="theme")
    _bed(alone).handle = 6
    assert alone.run(["1"])["status"] == "updated"


def test_a_clip_without_the_handle_to_grow_is_refused_before_the_archive(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    case.clip("row-2").handle = 2  # The script needs 4 more frames.
    report = case.run("safe")
    assert report["status"] == "unchanged"
    assert "source is too short" in report["rowsRefused"][0]["reason"]
    assert len(case.project.timelines) == 1 and case.resolve.saves == 0
    assert case.clip("row-2").duration == 10


def test_a_changed_archive_after_reopen_is_uncertain_and_publishes_no_baseline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    reopen = case.resolve.LoadProject

    def tampered(name: str) -> Project:
        project = reopen(name)
        project.timelines[1].tracks["video", 1][0].properties["ZoomX"] = 1.5
        return project

    case.resolve.LoadProject = tampered  # type: ignore[assignment]
    with pytest.raises(UncertainResult, match="archive copy changed"):
        case.run("safe")
    assert not (case.output / "row-timeline-map.json").exists()
    assert not (case.output / "timeline-update.json").exists()
    assert case.read("update-report.json")["status"] == "uncertain"


def test_an_updated_clip_that_reopens_at_its_old_length_is_uncertain(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, LONGER, version=V212)
    reopen = case.resolve.LoadProject

    def tampered(name: str) -> Project:
        project = reopen(name)
        case.clip("row-2").duration = 10  # Resolve forgot the new length.
        return project

    case.resolve.LoadProject = tampered  # type: ignore[assignment]
    with pytest.raises(UncertainResult, match="could not be confirmed"):
        case.run("safe")
    assert not (case.output / "row-timeline-map.json").exists()
    assert not (case.output / "timeline-update.json").exists()
    assert case.read("update-attempt.json")["outcomes"][0]["status"] == "uncertain"


def test_rows_that_moved_are_reported_even_when_their_own_change_waits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = Case(tmp_path, monkeypatch, TWO, version=V212)
    report = case.run(["1"])
    assert [r["rowId"] for r in report["rowsMovedAlong"]] == ["row-2", "row-3"]
    pending = {r["rowId"]: r["reason"] for r in report["rowsOutOfSync"]}
    assert list(pending) == ["row-3"] and "moved to make room" in pending["row-3"]


@pytest.mark.parametrize("frozen", [None, {"speechOverNarration": "warn"}])
def test_update_keeps_the_sound_defaults_of_the_finished_build(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, frozen: dict[str, Any] | None
) -> None:
    """New default fades must not look like edits to an older finished timeline."""
    package = (tmp_path / "finished/package").resolve()
    (package / "Builds/build-1").mkdir(parents=True)
    (package / "Builds/build-1/compiler-dependencies.json").write_text(
        json.dumps({} if frozen is None else {"rowAudioTreatment": frozen})
    )
    monkeypatch.setattr(
        timeline_baseline,
        "_load_readback_package",
        lambda _root, **_: SimpleNamespace(
            root=package, manifest={"buildId": "build-1"}
        ),
    )
    seen: list[Any] = []
    monkeypatch.setattr(
        cli,
        "compile_prepared",
        lambda options, **_: seen.append(options.row_audio_treatment),
    )
    checked: Any = SimpleNamespace()
    monkeypatch.setattr(cli, "package_compiled", lambda *_, **__: (checked, {}, {}))
    options = cli.UpdateOptions(
        tmp_path / "finished", tmp_path / "script.json", tmp_path / "updated"
    )
    assert cli.prepare_current(options, StageTimings()) is checked
    assert seen == [frozen]


def test_update_refuses_to_move_a_placed_effect() -> None:
    def view(start: int) -> dict[str, Any]:
        record = {"startFrame": start, "durationFrames": 6}
        original = {
            "kind": "row_audio",
            "provenance": {"blockId": "r1"},
            "recordRange": {"startFrame": start, "endFrame": start + 6},
        }
        return {
            "tracks": [{"id": "effects-a7", "kind": "audio", "index": 7}],
            "sources": [{"id": "hit", "kind": "audio", "contentHash": "h"}],
            "events": [
                {
                    "id": "effect",
                    "sourceId": "hit",
                    "trackId": "effects-a7",
                    "recordRange": record,
                    "sourceRange": {"startFrame": 0, "durationFrames": 6},
                    "v2Event": original,
                }
            ],
        }

    refusal, edits, _ = planning._retime_row(
        {"rowId": "r1", "scriptChange": "unchanged", "reordered": False},
        baseline_manifest={},
        baseline_view=view(24),
        current_manifest={},
        current_view=view(48),
        saved_items={"effect": {"resolveItemId": "native-effect"}},
        observed={"native-effect": {"status": ["unchanged"]}},
        takes={},
        saved_map={},
        observation={},
        kind_of_change=None,
    )
    assert refusal is not None and "Build the timeline afresh" in refusal
    assert edits == []


@pytest.mark.parametrize("duration", [10, 14])
def test_a_reframed_clip_explains_why_its_update_is_refused(
    duration: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(Item, "GetProperty", Item.GetProperties, raising=False)
    case = Case(
        tmp_path, monkeypatch, {"row-2": ("new-picture", duration)}, version=V212
    )
    case.clip("row-2").properties["ZoomX"] = 1.25
    report = case.run("safe")
    refusal = next(row for row in report["rowsRefused"] if row["rowId"] == "row-2")
    assert "reframed by hand in Resolve" in refusal["reason"]
    assert len(case.project.timelines) == 1


def test_app_plan_reuses_cli_decisions_and_replays_without_resolve_writes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import hashlib
    import pickle

    from test_issue382_build_agent import JOB, PROJECT, SNAPSHOT, FakeTransport
    from vera_timeline_agent.build_agent_service import (
        AgentTransportRefusal,
        LocalBuildAgentService,
    )

    document_id = "aaa77777-1111-4444-a111-111111111111"
    monkeypatch.setattr(sys.modules[__name__], "DOCUMENT", document_id)
    monkeypatch.setattr(sys.modules[__name__], "PROJECT_ID", PROJECT)
    monkeypatch.setattr(Item, "GetProperty", Item.GetProperties, raising=False)
    case = Case(
        tmp_path,
        monkeypatch,
        {
            "row-1": ("new-picture", 10),
            "row-2": ("clip-row-2", 14),
        },
        version=V212,
    )
    case.clip("row-1").properties["ZoomX"] = 1.25
    monkeypatch.setattr(
        update_plan_job,
        "exclusive_resolve_build",
        lambda: exclusive_resolve_build(tmp_path / "resolve.lock"),
    )

    def prepare(options: cli.UpdateOptions, timings: StageTimings) -> Any:
        assert json.loads(options.script.read_bytes()) == case.document
        return case.prepare(options, timings)

    monkeypatch.setattr(cli, "prepare_current", prepare)
    registry = update_plan_job.UpdateBaselines(tmp_path / "baseline-index")
    closed = update_plan_job.UpdatePlanJob(registry, resolve_factory=lambda: None)
    request = {"projectId": PROJECT, "documentJson": json.dumps(case.document)}
    assert closed.plan(request, case.script, tmp_path)["refusal"] == "no_earlier_build"
    registry.remember(case.baseline)
    assert closed.plan(request, case.script, tmp_path)["refusal"] == "resolve_closed"

    class Transport(FakeTransport):
        def __init__(self) -> None:
            super().__init__()
            script = json.dumps(case.document)
            self.data.update(
                jobKind="update_plan",
                mode="studio",
                documentJson=script,
                documentRevision=1,
                documentDigest="sha256:" + hashlib.sha256(script.encode()).hexdigest(),
            )
            self.results: list[dict[str, Any]] = []
            self.observations: list[dict[str, Any]] = []

        def observe_update_plan_target(self, observation: dict[str, Any]) -> None:
            self.observations.append(observation)

        def report_update_plan(
            self, job_id: str, epoch: int, report: dict[str, Any]
        ) -> None:
            assert (job_id, epoch) == (JOB, 1)
            self.results.append(report)
            if len(self.results) == 1:
                raise AgentTransportRefusal("response lost")

    transport = Transport()
    project = case.project
    real_open = project.current
    assert real_open is not None
    project.current = Timeline(project, "Other", "other-uid", 30)
    late = update_plan_job.UpdatePlanJob(registry, resolve_factory=lambda: case.resolve)
    assert (
        late.plan(request, case.script, tmp_path)["refusal"] == "another_timeline_open"
    )
    project.current = real_open

    def agent() -> LocalBuildAgentService:
        return LocalBuildAgentService(
            tmp_path / "agent",
            PROJECT,
            transport,
            update_plans=update_plan_job.UpdatePlanJob(
                update_plan_job.UpdateBaselines(registry.root),
                resolve_factory=lambda: case.resolve,
            ),
        )

    before = pickle.dumps(project)
    baseline_bytes = (case.baseline / "row-timeline-map.json").read_bytes()
    with pytest.raises(AgentTransportRefusal, match="response lost"):
        agent().run_one(JOB)
    assert (
        agent().run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT) == "plan_ready"
    )
    first, replay = transport.results
    assert first == replay
    assert first["timelineDigest"] == transport.observations[-1]["timelineDigest"]
    assert str(case.baseline) not in json.dumps(first)
    assert {row["rowId"]: row["disposition"] for row in first["rows"]} == {
        "row-1": "refused",
        "row-2": "will_update",
        "row-3": "also_moves",
    }
    assert "reframed by hand in Resolve" in first["rows"][0]["reason"]
    assert pickle.dumps(project) == before
    assert (case.baseline / "row-timeline-map.json").read_bytes() == baseline_bytes
    project.current = Timeline(project, "Other", "other-uid", 30)
    assert agent().poll() == [JOB]
    assert transport.observations[-1]["timelineDigest"] is None


def _app_plan_case(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    changes: dict[str, tuple[str, int]],
    *,
    bed: str | None = None,
) -> tuple[Case, update_plan_job.UpdatePlanJob, dict[str, Any]]:
    from test_issue382_build_agent import JOB, PROJECT

    monkeypatch.setattr(sys.modules[__name__], "DOCUMENT", JOB)
    monkeypatch.setattr(sys.modules[__name__], "PROJECT_ID", PROJECT)
    monkeypatch.setattr(Item, "GetProperty", Item.GetProperties, raising=False)
    case = Case(tmp_path, monkeypatch, changes, version=V212, bed=bed)
    monkeypatch.setattr(cli, "prepare_current", case.prepare)
    monkeypatch.setattr(
        update_plan_job,
        "exclusive_resolve_build",
        lambda: exclusive_resolve_build(tmp_path / "resolve.lock"),
    )
    registry = update_plan_job.UpdateBaselines(tmp_path / "baseline-index")
    registry.remember(case.baseline)
    planner = update_plan_job.UpdatePlanJob(
        registry, resolve_factory=lambda: case.resolve
    )
    request = {
        "projectId": PROJECT,
        "documentJson": json.dumps(case.document),
        "documentRevision": 1,
    }
    return case, planner, request


def test_app_plan_reports_only_the_settled_updates_and_moves(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    both = {"row-1": ("clip-row-1", 14), "row-3": ("clip-row-3", 14)}
    case, planner, request = _app_plan_case(tmp_path, monkeypatch, both, bed="theme")
    _bed(case).handle = 6  # Each row needs 4 frames from the same music bed.

    plan = planner.plan(request, case.script, tmp_path)
    rows = {row["rowId"]: row for row in plan["rows"]}
    assert {key: row["disposition"] for key, row in rows.items()} == {
        "row-1": "will_update",
        "row-2": "also_moves",
        "row-3": "also_moves",
    }
    assert rows["row-1"]["moves"] == ["row-2", "row-3"]
    assert "source is too short" in rows["row-3"]["reason"]
    assert case.resolve.saves == 0


def test_app_plan_freshness_detects_a_change_in_available_source_frames(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case, planner, request = _app_plan_case(tmp_path, monkeypatch, LONGER)
    project_id, document_id = request["projectId"], case.document["id"]

    before = planner.plan(request, case.script, tmp_path)
    assert (
        before["timelineDigest"]
        == planner.observe(project_id, document_id)["timelineDigest"]
    )
    assert (
        next(row for row in before["rows"] if row["rowId"] == "row-2")["disposition"]
        == "will_update"
    )

    case.clip(
        "row-2"
    ).handle = 2  # Positions and the visible source range stay the same.
    observed = planner.observe(project_id, document_id)
    after = planner.plan(request, case.script, tmp_path)
    assert (
        before["timelineDigest"]
        != observed["timelineDigest"]
        == after["timelineDigest"]
    )
    row = next(row for row in after["rows"] if row["rowId"] == "row-2")
    assert row["disposition"] == "refused"
    assert "source is too short" in row["reason"]


@pytest.mark.slow
@pytest.mark.parametrize("projected", [False, True], ids=["script", "webpage-slate"])
def test_app_plan_uses_qualified_adapters_and_the_frozen_build_document(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, projected: bool
) -> None:
    import pickle
    from typing import cast

    from test_issue382_build_agent import (
        JOB,
        PROJECT,
        SNAPSHOT,
        FakeInputAuthority,
        FakeTransport,
        digest,
        manifest,
        visual_only_submission,
    )
    from test_youtube_page_package import _case, _slate
    from vera_timeline_agent import prep_media_inputs
    from vera_timeline_agent.build_agent_service import (
        LocalBuildAgentService,
        QualifiedStagePipeline,
    )
    from vera_timeline_agent.build_media_stage import (
        MediaStageAuthorization,
        MediaStagePort,
    )
    from vera_timeline_agent.build_narration_stage import NarrationStagePort
    from vera_timeline_agent.build_package_stage import PackageStagePort
    from vera_timeline_agent.media_preparation import (
        MediaTools,
        PreparationAuthorization,
    )
    from vera_timeline_agent.narration.models import identity_hash
    from vera_timeline_agent.narration.service import NarrationService
    from vera_timeline_agent.v2_package import _compiler_hash

    if projected:
        source = None
        page = _case(tmp_path / "page")
        fixture = {
            "document": json.loads(page.document_path.read_bytes()),
            "dependencies": json.loads(page.dependencies_path.read_bytes()),
        }
        (placement,) = fixture["dependencies"].pop("youtubePages")
        payload_id = placement["payloadId"]
        handoff = _slate(payload_id)
        document, dependencies = fixture["document"], fixture["dependencies"]
        document["projectId"] = PROJECT
        del document["liveContentHash"]
        document["liveContentHash"] = _compiler_hash(document)
        data = manifest("studio")
        script = json.dumps(document)
        data.update(documentJson=script, documentDigest=digest(script))
        dependencies["build"].update(buildId=JOB, buildClass="preview")
        dependencies["document"].update(
            projectId=PROJECT,
            revision=data["documentRevision"],
            settingsHash=data["settingsDigest"],
            contentHash=document["liveContentHash"],
        )
        dependencies["authoringDefaults"]["settingsHash"] = data["settingsDigest"]
        dependencies["timeline"]["frameRate"] = {
            "numerator": 24000,
            "denominator": 1001,
        }
        dependencies["preparedMedia"] = []
        (occurrence,) = dependencies["occurrenceResolutions"]
        data["selectedSources"] = [
            {
                "sourceId": occurrence["mediaReferenceId"],
                "revision": "saved",
                "sha256": occurrence["sourceSnapshot"]["contentHash"],
            }
        ]
    else:
        payload_id = None
        handoff = {}
        data, dependencies, source = visual_only_submission(tmp_path)
        script = data["documentJson"]
        document = json.loads(script)
    data["jobKind"] = "update_plan"

    class Transport(FakeTransport):
        result: dict[str, Any] | None = None

        def frozen_page_inputs(
            self, job_id: str, epoch: int, payload: str
        ) -> dict[str, Any]:
            assert (job_id, epoch, payload) == (JOB, 1, payload_id)
            return {
                "snapshotDigest": SNAPSHOT,
                "pageInputs": {"projectRoot": str(tmp_path), "handoff": handoff},
            }

        def observe_update_plan_target(self, observation: dict[str, Any]) -> None:
            assert observation["documentId"] == document["id"]

        def report_update_plan(
            self, job_id: str, epoch: int, report: dict[str, Any]
        ) -> None:
            assert (job_id, epoch) == (JOB, 1)
            self.result = report

    transport = Transport(data)
    authority = FakeInputAuthority(transport, dependencies)
    if source is not None:
        authority.accepted[source.source_id] = source
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    monkeypatch.setattr(sys.modules[__name__], "PROJECT_ID", PROJECT)
    monkeypatch.setattr(sys.modules[__name__], "DOCUMENT", document["id"])
    monkeypatch.setattr(cli, "default_cache_root", lambda: tmp_path / "package-cache")
    case = Case(tmp_path, monkeypatch, {}, version=V212)
    (case.baseline / "Builds/build-1/compiler-dependencies.json").write_text("{}")
    monkeypatch.setattr(
        update_plan_job,
        "exclusive_resolve_build",
        lambda: exclusive_resolve_build(tmp_path / "resolve.lock"),
    )
    registry = update_plan_job.UpdateBaselines(tmp_path / "baselines")
    registry.remember(case.baseline)
    before = pickle.dumps(case.project)
    root = tmp_path / "agent"
    tools = MediaTools()
    preparation = PreparationAuthorization(
        "synthetic",
        (root / "inputs",),
        root / "outputs",
        identity_hash(tools.fingerprint())
        if source is not None
        else "sha256:" + "a" * 64,
        minimum_free_bytes=0,
    )
    narration = NarrationStagePort(
        cast(
            NarrationService,
            SimpleNamespace(provider=SimpleNamespace(adapter_version="synthetic/v1")),
        )
    )

    def agent(snapshot_id: str) -> LocalBuildAgentService:
        return LocalBuildAgentService(
            root,
            PROJECT,
            transport,
            input_authority=authority,
            accepted_source_roots=(source.path.parent,) if source is not None else (),
            pipeline=QualifiedStagePipeline(
                narration,
                MediaStagePort(
                    MediaStageAuthorization(PROJECT, snapshot_id, preparation, {}),
                    tools=tools,
                ),
                PackageStagePort(),
            ),
            update_plans=update_plan_job.UpdatePlanJob(
                registry, resolve_factory=lambda: case.resolve
            ),
        )

    assert agent("0" * 64).run_one(JOB) == "needs_action"
    assert transport.reports == [
        ("transport", "running", None, "media_authorization_pending"),
    ]
    assert transport.result is None
    assert not (root / "update-plans" / JOB / "plan.json").exists()
    assert not (root / "outputs" / JOB).exists()
    (snapshot,) = (root / "snapshots").glob("*.json")
    resumed = agent(snapshot.stem)
    status = resumed.run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)
    assert status == "plan_ready", transport.result
    assert transport.result and transport.result["rows"]
    assert (root / "update-plans" / JOB / "document.json").read_text() == script
    assert pickle.dumps(case.project) == before
    assert transport.claims == 1
