"""Issue #169 throwaway check of word-timed page highlights in Resolve.

prepare   make a synthetic page, the product's highlighted pictures and recipe
run       build, save, close, reopen and compare in a new throwaway project
"""

import importlib.util
import json
import os
import re
import sys
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageDraw
from vera_timeline_agent.page_spotlight_package import MEDIA_TOKEN, spotlight_files
from vera_timeline_agent.youtube_page_package import SOURCE_TOKEN

ROOT = Path(
    os.environ.get("VERA_169_ROOT", "~/.local/share/vera/issue-169/resolve-check")
).expanduser()
PAGE, OUTPUT, DURATION = (3840, 2160), (1920, 1080), 96
A, B = "group-a", "group-b"
BOXES = {
    A: {"x": 400, "y": 400, "width": 1200, "height": 160},
    B: {"x": 2200, "y": 1400, "width": 1000, "height": 300},
}
# A normal page, then A, then B before A has finished fading, then normal again.
CUES = [(12, [A]), (16, [B]), (60, [])]
FADE = 8
# Page pixels to read: inside A, inside B, and well outside both.
POINTS = {A: (1000, 480), B: (2700, 1550), "outside": (1900, 1000)}
SAMPLES = (0, 11, 12, 14, 16, 18, 20, 24, 40, 60, 64, 68, 95)

spec = importlib.util.spec_from_file_location(
    "probe165", Path(__file__).parents[1] / "issue-165" / "probe.py"
)
shared = importlib.util.module_from_spec(spec)
spec.loader.exec_module(shared)
require = shared.require


def event():
    return {
        "eventId": "00000000-0000-4000-8000-000000000169",
        "recordRange": {"startFrame": 0, "endFrame": DURATION},
        "pageSpotlight": {
            "fadeFrames": FADE,
            "cues": [
                {"cueId": str(frame), "frame": frame, "groupIds": groups}
                for frame, groups in CUES
            ],
        },
    }


def prepare():
    ROOT.mkdir(parents=True, exist_ok=True)
    page = Image.new("RGB", PAGE, "white")
    draw = ImageDraw.Draw(page)
    draw.rectangle((0, 0, PAGE[0] - 1, PAGE[1] - 1), outline=(0, 90, 200), width=24)
    page.save(ROOT / "page.png")
    revision = {
        "capture": {"width": PAGE[0], "height": PAGE[1]},
        "groups": [
            {"id": group, "regions": [{"shape": "box", "box": box}]}
            for group, box in BOXES.items()
        ],
    }
    given = {
        "revision": revision,
        "appearance": {"dimPercent": 55, "featherPageUnits": 5},
    }
    raw = BytesIO()
    page.save(raw, format="PNG")
    for path, data in spotlight_files(event(), given, raw.getvalue()).items():
        name = Path(path).name
        (ROOT / name).write_bytes(data)
    print(f"Prepared the page, two pictures and the recipe in {ROOT}")


def expected(frame):
    """Each point's grey level, worked out without Fusion."""
    levels = dict.fromkeys(POINTS, 255.0)
    for start, groups in CUES:
        mix = min(1, max(0, (frame - start) / FADE))
        for point in levels:
            target = 255 if not groups or point in groups else 115
            levels[point] += (target - levels[point]) * mix
    return levels


def observe(resolve, project, timeline, folder):
    folder.mkdir()
    require(resolve.OpenPage("edit"), "the Edit page did not open")
    report = {}
    for frame in SAMPLES:
        timecode = f"00:00:{frame // 24:02}:{frame % 24:02}"
        require(timeline.SetCurrentTimecode(timecode), timecode)
        picture = folder / f"{frame:03}.png"
        shared.stable_still(project, timeline, timecode, picture)
        image = Image.open(picture).convert("RGB")
        require(image.size == OUTPUT, f"still is {image.size}")
        scale = OUTPUT[0] / PAGE[0]
        found = {
            name: image.getpixel((round(x * scale), round(y * scale)))[0]
            for name, (x, y) in POINTS.items()
        }
        for name, level in expected(frame).items():
            require(
                abs(found[name] - level) <= 4,
                f"frame {frame}, {name}: {found[name]}, expected {level:.0f}",
            )
        report[frame] = found
    return report


def run():
    import DaVinciResolveScript as dvr

    name = os.environ["VERA_169_PROJECT"]
    require(
        re.fullmatch(r"VERA-169-throwaway-[A-Za-z0-9-]+", name),
        "Use a new VERA-169-throwaway-* project name",
    )
    stills = ROOT / name
    stills.mkdir()
    resolve = dvr.scriptapp("Resolve")
    require(resolve and "Studio" in resolve.GetProductName(), "Open Resolve Studio")
    manager = resolve.GetProjectManager()
    project = manager.CreateProject(name)
    require(project, "Resolve refused a new project; the name may exist")
    for key, value in {
        "timelineFrameRate": "24",
        "timelineResolutionWidth": str(OUTPUT[0]),
        "timelineResolutionHeight": str(OUTPUT[1]),
    }.items():
        require(project.SetSetting(key, value), f"Resolve refused {key}")
    pool = project.GetMediaPool()
    (media,) = pool.ImportMedia([str(ROOT / "page.png")])
    timeline = pool.CreateEmptyTimeline("highlights")
    require(timeline and project.SetCurrentTimeline(timeline), "timeline")
    require(timeline.SetStartTimecode("00:00:00:00"), "start timecode")
    clip = {"mediaPoolItem": media, "startFrame": 0, "endFrame": DURATION}
    require(pool.AppendToTimeline([{**clip, "recordFrame": 0}]), "append refused")
    (item,) = timeline.GetItemListInTrack("video", 1)
    require(item.GetDuration() == DURATION, f"the page lasts {item.GetDuration()}")
    require(item.AddFusionComp(), "no Fusion composition")
    seed = stills / "seed.comp"
    require(item.ExportFusionComp(str(seed), 1), "export refused")
    source = re.search(r"\t\tMediaIn1 = Loader \{.*?\n\t\t\},", seed.read_text(), re.S)
    require(source, "no MediaIn in the exported composition")
    (recipe,) = ROOT.glob("*.comp")
    final = stills / "highlights.comp"
    final.write_text(
        recipe.read_text()
        .replace(MEDIA_TOKEN, str(ROOT))
        .replace(SOURCE_TOKEN, source.group(0).strip())
    )
    require(item.ImportFusionComp(str(final)), "import refused")
    item.LoadFusionCompByName(item.GetFusionCompNameList()[-1])
    observe(resolve, project, timeline, stills / "before")
    require(manager.SaveProject() and manager.CloseProject(project), "save and close")
    project = manager.LoadProject(name)
    require(project and project.GetName() == name, "reopen")
    timeline = project.GetTimelineByIndex(1)
    require(project.SetCurrentTimeline(timeline), "timeline after reopening")
    after = observe(resolve, project, timeline, stills / "after")
    result = {"build": resolve.GetVersion(), "levels": after}
    (stills / "result.json").write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps(result, indent=2))
    print(f"PASS. Pictures are in {stills}. Delete project {name} when done.")


if __name__ == "__main__":
    if sys.argv[1:] not in (["prepare"], ["run"]):
        raise SystemExit(__doc__)
    {"prepare": prepare, "run": run}[sys.argv[1]]()
