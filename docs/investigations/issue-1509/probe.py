"""Issue #1509 throwaway Resolve Studio investigation."""

import json
import os
import re
import time
from pathlib import Path

import DaVinciResolveScript as dvr

ROOT = Path(os.environ["VERA_1509_FIXTURE"]).resolve()
NAME = os.environ["VERA_1509_PROJECT"]
if not NAME.startswith("VERA-1509-throwaway-"):
    raise ValueError("Use a new VERA-1509-throwaway-* project name")
VERSION = [21, 2, 1, 7]
resolve = dvr.scriptapp("Resolve")
assert resolve and resolve.GetVersion()[:4] == VERSION
assert "Studio" in resolve.GetProductName()
manager = resolve.GetProjectManager()


def owned_project():
    project = manager.GetCurrentProject()
    assert project and project.GetName() == NAME, (
        "Load only the named throwaway project"
    )
    return project


def start():
    project = manager.CreateProject(NAME)
    assert project and owned_project().GetName() == NAME, "CreateProject refused"
    for key, value in [
        ("timelineFrameRate", "30"),
        ("timelinePlaybackFrameRate", "30"),
        ("timelineResolutionWidth", "1920"),
        ("timelineResolutionHeight", "1080"),
    ]:
        if project.GetSetting(key) != value:
            assert project.SetSetting(key, value), key
    clips = project.GetMediaPool().ImportMedia([str(ROOT / "counter.mp4")])
    assert len(clips) == 1, "Counter clip import incomplete"
    assert manager.SaveProject(), "SaveProject refused"
    print(
        json.dumps(
            {
                "build": resolve.GetVersion(),
                "fixture_count": len(clips),
                "fps": project.GetSetting("timelineFrameRate"),
            },
            indent=2,
        )
    )


def setup(name):
    project = owned_project()
    pool = project.GetMediaPool()
    assert all(
        project.GetTimelineByIndex(i).GetName() != name
        for i in range(1, project.GetTimelineCount() + 1)
    )
    counter = next(
        clip
        for clip in pool.GetRootFolder().GetClipList()
        if clip.GetName() == "counter.mp4"
    )
    timeline = pool.CreateEmptyTimeline(name)
    assert timeline and project.SetCurrentTimeline(timeline)
    assert timeline.SetStartTimecode("00:00:00:00")
    items = pool.AppendToTimeline(
        [dict(mediaPoolItem=counter, startFrame=30, endFrame=299, recordFrame=0)]
    )
    assert items
    (video,) = timeline.GetItemListInTrack("video", 1)
    (audio,) = timeline.GetItemListInTrack("audio", 1)
    assert video.GetDuration() == audio.GetDuration() == 269
    assert video.GetSourceStartFrame() == audio.GetSourceStartFrame() == 30
    print(
        json.dumps(
            {
                "timeline": name,
                "video_start": video.GetSourceStartFrame(),
                "audio_start": audio.GetSourceStartFrame(),
                "duration": video.GetDuration(),
            }
        )
    )
    return video


CASES = json.loads((ROOT / "checkpoints.json").read_text())["checkpoints"]
FRAMES = sorted({round(item["sourceSeconds"] * 30) - 30 for item in CASES.values()})


def get_timeline(project, dpr):
    found = [
        project.GetTimelineByIndex(i) for i in range(1, project.GetTimelineCount() + 1)
    ]
    (timeline,) = [t for t in found if t.GetName() == f"DPR{dpr}"]
    assert project.SetCurrentTimeline(timeline) and resolve.OpenPage("edit")
    return timeline


def import_comp(project, dpr):
    timeline = get_timeline(project, dpr)
    (item,) = timeline.GetItemListInTrack("video", 1)
    assert item.AddFusionComp()
    seed_comp = ROOT / f"source-node-{dpr}.comp"
    assert item.ExportFusionComp(str(seed_comp), 1)
    node_pattern = re.compile(r"\t\tMediaIn1 = Loader \{.*?\n\t\t\},", re.S)
    source_node = node_pattern.search(seed_comp.read_text()).group(0)
    template = (ROOT / f"native-dpr{dpr}.comp").read_text()
    template, replaced = node_pattern.subn(lambda _: source_node, template, count=1)
    assert replaced == 1
    for name in ("page-still.png", "mask-first.png", "mask-second.png"):
        asset = ROOT / f"text-stills-dpr{dpr}" / name
        assert asset.is_file()
        pattern = rf'(Filename = ")[^"]*/{re.escape(name)}(")'
        template, replaced = re.subn(
            pattern, lambda match, path=asset: match[1] + str(path) + match[2], template
        )
        assert replaced == 1
    canonical = ROOT / f"replay-dpr{dpr}.comp"
    canonical.write_text(template)
    assert item.ImportFusionComp(str(canonical))
    assert item.GetFusionCompCount() == 1
    comp = item.GetFusionCompByIndex(1)
    return sorted(tool.Name for tool in comp.GetToolList(False).values())


def read_timeline(project, dpr):
    timeline = get_timeline(project, dpr)
    (v,) = timeline.GetItemListInTrack("video", 1)
    (a,) = timeline.GetItemListInTrack("audio", 1)
    assert v.GetFusionCompCount() == 1
    comp = v.GetFusionCompByIndex(1)
    report = {
        "timeline": timeline.GetName(),
        "frame_rate": timeline.GetSetting("timelineFrameRate"),
        "source": [v.GetSourceStartFrame(), v.GetSourceEndFrame()],
        "duration": v.GetDuration(),
        "audio_source": [a.GetSourceStartFrame(), a.GetSourceEndFrame()],
        "audio_duration": a.GetDuration(),
        "audio_mapping": a.GetSourceAudioChannelMapping(),
        "nodes": sorted(tool.Name for tool in comp.GetToolList(False).values()),
    }
    assert report["source"] == report["audio_source"] == [30, 299]
    assert report["duration"] == report["audio_duration"] == 269
    return report


def capture(project, stage):
    for dpr in (3, 4):
        timeline = get_timeline(project, dpr)
        folder = ROOT / "stills" / stage / f"dpr{dpr}"
        folder.mkdir(parents=True, exist_ok=True)
        for frame in FRAMES:
            tc = f"00:00:{frame // 30:02}:{frame % 30:02}"
            for _ in range(2):
                assert timeline.SetCurrentTimecode(tc)
                deadline = time.monotonic() + 2
                while (
                    timeline.GetCurrentTimecode() != tc and time.monotonic() < deadline
                ):
                    time.sleep(0.1)
                if timeline.GetCurrentTimecode() == tc:
                    break
            assert timeline.GetCurrentTimecode() == tc, (
                timeline.GetName(),
                tc,
                timeline.GetCurrentTimecode(),
            )
            time.sleep(0.5)
            dest = folder / f"{frame:03}.png"
            assert project.ExportCurrentFrameAsStill(str(dest)), str(dest)
        print(stage, dpr, len(FRAMES), "stills", flush=True)


def run():
    start()
    project = owned_project()
    for dpr in (3, 4):
        setup(f"DPR{dpr}")
    for dpr in (3, 4):
        print("Imported", dpr, import_comp(project, dpr), flush=True)
    assert manager.SaveProject()
    before = [read_timeline(project, dpr) for dpr in (3, 4)]
    capture(project, "before")
    begin = time.monotonic()
    assert manager.SaveProject() and manager.CloseProject(project)
    again = manager.LoadProject(NAME)
    assert again and again.GetName() == NAME
    after = [read_timeline(again, dpr) for dpr in (3, 4)]
    seconds = time.monotonic() - begin
    assert before == after
    report = {
        "build": resolve.GetVersion(),
        "structural_reopen_seconds": seconds,
        "timelines": after,
        "frames": FRAMES,
    }
    (ROOT / "structure.json").write_text(json.dumps(report, indent=2) + "\n")
    print("Structural reopen", seconds, flush=True)
    capture(again, "after")
    print("Complete", flush=True)


if __name__ == "__main__":
    run()
