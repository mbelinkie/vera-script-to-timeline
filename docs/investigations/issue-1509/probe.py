"""Issue #1509 throwaway Resolve Studio investigation."""

import hashlib
import json
import os
import re
import time
from pathlib import Path

import DaVinciResolveScript as dvr

ROOT = Path(os.environ["VERA_1509_FIXTURE"]).resolve()
NAME = os.environ["VERA_1509_PROJECT"]
if not re.fullmatch(r"VERA-1509-throwaway-[A-Za-z0-9-]+", NAME):
    raise ValueError("Use a new VERA-1509-throwaway-* project name")
OUTPUT = ROOT / NAME
COUNTER_FRAMES = (0, 60, 252)
CLOCK = "time + MediaIn1.GlobalIn + 30"
VERSION = [21, 2, 1, 7]


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


resolve = dvr.scriptapp("Resolve")
require(
    resolve and resolve.GetVersion()[:4] == VERSION,
    "Rejected probe operation: resolve and resolve.GetVersion()[:4] == VERSION",
)
require(
    "Studio" in resolve.GetProductName(),
    'Rejected probe operation: "Studio" in resolve.GetProductName()',
)
manager = resolve.GetProjectManager()


def owned_project():
    project = manager.GetCurrentProject()
    require(
        project and project.GetName() == NAME, "Load only the named throwaway project"
    )
    return project


def start():
    project = manager.CreateProject(NAME)
    require(project and owned_project().GetName() == NAME, "CreateProject refused")
    for key, value in [
        ("timelineFrameRate", "30"),
        ("timelinePlaybackFrameRate", "30"),
        ("timelineResolutionWidth", "1920"),
        ("timelineResolutionHeight", "1080"),
    ]:
        if project.GetSetting(key) != value:
            require(project.SetSetting(key, value), key)
    clips = project.GetMediaPool().ImportMedia([str(ROOT / "counter.mp4")])
    require(len(clips) == 1, "Counter clip import incomplete")
    require(manager.SaveProject(), "SaveProject refused")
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
    require(
        all(
            project.GetTimelineByIndex(i).GetName() != name
            for i in range(1, project.GetTimelineCount() + 1)
        ),
        "Rejected probe operation: all(",
    )
    counter = next(
        clip
        for clip in pool.GetRootFolder().GetClipList()
        if clip.GetName() == "counter.mp4"
    )
    timeline = pool.CreateEmptyTimeline(name)
    require(
        timeline and project.SetCurrentTimeline(timeline),
        "Rejected probe operation: timeline and project.SetCurrentTimeline(timeline)",
    )
    require(
        timeline.SetStartTimecode("00:00:00:00"),
        'Rejected probe operation: timeline.SetStartTimecode("00:00:00:00")',
    )
    items = pool.AppendToTimeline(
        [dict(mediaPoolItem=counter, startFrame=30, endFrame=299, recordFrame=0)]
    )
    require(items, "Rejected probe operation: items")
    (video,) = timeline.GetItemListInTrack("video", 1)
    (audio,) = timeline.GetItemListInTrack("audio", 1)
    require(
        video.GetDuration() == audio.GetDuration() == 269,
        "Rejected probe operation: video.GetDuration() == audio.GetDuration() == 269",
    )
    require(
        video.GetSourceStartFrame() == audio.GetSourceStartFrame() == 30,
        "The linked clip did not start at source frame 30",
    )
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
    require(
        project.SetCurrentTimeline(timeline) and resolve.OpenPage("edit"),
        "Could not open the expected probe timeline in Edit",
    )
    return timeline


def import_comp(project, dpr):
    timeline = get_timeline(project, dpr)
    (item,) = timeline.GetItemListInTrack("video", 1)
    require(item.GetFusionCompCount() == 0, "Expected a fresh timeline item")
    require(item.AddFusionComp(), "Could not create the temporary source comp")
    seed_comp = OUTPUT / f"source-node-{dpr}.comp"
    require(
        item.ExportFusionComp(str(seed_comp), 1),
        "Rejected probe operation: item.ExportFusionComp(str(seed_comp), 1)",
    )
    node_pattern = re.compile(r"\t\tMediaIn1 = Loader \{.*?\n\t\t\},", re.S)
    source_node = node_pattern.search(seed_comp.read_text()).group(0)
    template = (ROOT / f"native-dpr{dpr}.comp").read_text()
    template, replaced = node_pattern.subn(lambda _: source_node, template, count=1)
    require(replaced == 1, "Rejected probe operation: replaced == 1")
    for name in ("page-still.png", "mask-first.png", "mask-second.png"):
        asset = ROOT / f"text-stills-dpr{dpr}" / name
        require(asset.is_file(), "Rejected probe operation: asset.is_file()")
        pattern = rf'(Filename = ")[^"]*/{re.escape(name)}(")'
        template, replaced = re.subn(
            pattern, lambda match, path=asset: match[1] + str(path) + match[2], template
        )
        require(replaced == 1, "Rejected probe operation: replaced == 1")
    canonical = OUTPUT / f"replay-dpr{dpr}.comp"
    canonical.write_text(template)
    require(
        item.ImportFusionComp(str(canonical)),
        "Rejected probe operation: item.ImportFusionComp(str(canonical))",
    )
    name, comp = find_probe_comp(item)
    item.LoadFusionCompByName(name)
    return sorted(tool.Name for tool in comp.GetToolList(False).values())


def find_probe_comp(item):
    matches = []
    for name in item.GetFusionCompNameList():
        comp = item.GetFusionCompByName(name)
        if comp and any(
            tool.Name == "SourceClock" for tool in comp.GetToolList(False).values()
        ):
            matches.append((name, comp))
    require(len(matches) == 1, "Expected exactly one imported source-clock comp")
    return matches[0]


def read_timeline(project, dpr):
    timeline = get_timeline(project, dpr)
    (v,) = timeline.GetItemListInTrack("video", 1)
    (a,) = timeline.GetItemListInTrack("audio", 1)
    _, comp = find_probe_comp(v)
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
    require(
        report["source"] == report["audio_source"] == [30, 299],
        "Video or audio source extent changed",
    )
    require(
        report["duration"] == report["audio_duration"] == 269,
        "Video or audio duration changed",
    )
    return report


def capture(project, stage):
    for dpr in (3, 4):
        timeline = get_timeline(project, dpr)
        folder = OUTPUT / "stills" / stage / f"dpr{dpr}"
        folder.mkdir(parents=True, exist_ok=True)
        for frame in FRAMES:
            tc = f"00:00:{frame // 30:02}:{frame % 30:02}"
            for _ in range(2):
                require(
                    timeline.SetCurrentTimecode(tc),
                    "Rejected probe operation: timeline.SetCurrentTimecode(tc)",
                )
                deadline = time.monotonic() + 2
                while (
                    timeline.GetCurrentTimecode() != tc and time.monotonic() < deadline
                ):
                    time.sleep(0.1)
                if timeline.GetCurrentTimecode() == tc:
                    break
            require(
                timeline.GetCurrentTimecode() == tc,
                (
                    timeline.GetName(),
                    tc,
                    timeline.GetCurrentTimecode(),
                ),
            )
            dest = folder / f"{frame:03}.png"
            capture_stable_still(project, dest)
            if frame in COUNTER_FRAMES:
                reference = ROOT / "stills" / "after" / f"dpr{dpr}" / dest.name
                require(
                    digest(dest) == digest(reference),
                    f"{stage} DPR {dpr} elapsed {frame}: expected source {frame + 30}"
                    f" in the verified reference still; output differed",
                )
        print(stage, dpr, len(FRAMES), "stills", flush=True)


def digest(path):
    return hashlib.sha256(path.read_bytes()).digest()


def capture_stable_still(project, dest):
    candidate = dest.with_name(dest.stem + "-candidate.png")
    previous = None
    for _ in range(4):
        time.sleep(0.5)
        require(project.ExportCurrentFrameAsStill(str(candidate)), str(candidate))
        current = digest(candidate)
        if current == previous:
            candidate.rename(dest)
            return
        previous = current
        candidate.unlink()
    raise RuntimeError(f"Resolve did not produce two matching exports for {dest}")


def preflight():
    require((ROOT / "counter.mp4").is_file(), "Missing synthetic counter clip")
    for dpr in (3, 4):
        template = (ROOT / f"native-dpr{dpr}.comp").read_text()
        require(
            "SourceClock = TimeStretcher" in template
            and f'Expression = "{CLOCK}"' in template,
            f"DPR {dpr} template is missing the verified source clock",
        )
        for file in ("page-still.png", "mask-first.png", "mask-second.png"):
            require(
                (ROOT / f"text-stills-dpr{dpr}" / file).is_file(), f"Missing {file}"
            )
        for frame in COUNTER_FRAMES:
            reference = ROOT / "stills" / "after" / f"dpr{dpr}" / f"{frame:03}.png"
            require(reference.is_file(), f"Missing verified counter still: {reference}")
    OUTPUT.mkdir()


def source_clock(project, dpr):
    timeline = get_timeline(project, dpr)
    (item,) = timeline.GetItemListInTrack("video", 1)
    _, comp = find_probe_comp(item)
    tools = {tool.Name: tool for tool in comp.GetToolList(False).values()}
    expression = tools["SourceClock"].SourceTime.GetExpression()
    require(expression == CLOCK, f"DPR {dpr} lost its verified source clock")
    return {
        "global_in": tools["MediaIn1"].GetInput("GlobalIn", 0),
        "expression": expression,
    }


def match_stills():
    differences = []
    for dpr in (3, 4):
        relative = Path(f"dpr{dpr}")
        for frame in FRAMES:
            name = relative / f"{frame:03}.png"
            first = OUTPUT / "stills" / "before" / name
            second = OUTPUT / "stills" / "after" / name
            if digest(first) != digest(second):
                differences.append(str(name))
    return differences


def run():
    preflight()
    start()
    project = owned_project()
    for dpr in (3, 4):
        setup(f"DPR{dpr}")
    for dpr in (3, 4):
        print("Imported", dpr, import_comp(project, dpr), flush=True)
    require(manager.SaveProject(), "Rejected probe operation: manager.SaveProject()")
    before = [read_timeline(project, dpr) for dpr in (3, 4)]
    before_clock = [source_clock(project, dpr) for dpr in (3, 4)]
    capture(project, "before")
    begin = time.monotonic()
    require(
        manager.SaveProject() and manager.CloseProject(project),
        "Could not save and close the probe project",
    )
    again = manager.LoadProject(NAME)
    require(
        again and again.GetName() == NAME,
        "Rejected probe operation: again and again.GetName() == NAME",
    )
    after = [read_timeline(again, dpr) for dpr in (3, 4)]
    after_clock = [source_clock(again, dpr) for dpr in (3, 4)]
    seconds = time.monotonic() - begin
    require(before == after, "Rejected probe operation: before == after")
    report = {
        "build": resolve.GetVersion(),
        "structural_reopen_seconds": seconds,
        "timelines": after,
        "frames": FRAMES,
        "source_clock_before": before_clock,
        "source_clock_after": after_clock,
    }
    print("Structural reopen", seconds, flush=True)
    capture(again, "after")
    differences = match_stills()
    report["different_stills_after_reopen"] = differences
    (OUTPUT / "structure.json").write_text(json.dumps(report, indent=2) + "\n")
    require(not differences, f"Still mismatch after reopen: {differences}")
    print(f"Complete; {len(FRAMES) * 2} stills matched after reopen", flush=True)


if __name__ == "__main__":
    run()
