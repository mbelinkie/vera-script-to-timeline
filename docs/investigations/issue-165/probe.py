"""Issue #165 throwaway check of the still YouTube page composite in Resolve.

prepare   make synthetic media, compositions and reference pictures (no Resolve)
run       build, save, close, reopen and compare in a new throwaway project
"""

import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageStat
from vera_timeline_agent.youtube_page_package import (
    PAGE_TOKEN,
    SOURCE_TOKEN,
    page_composition,
)

ROOT = Path(
    os.environ.get("VERA_165_ROOT", "~/.local/share/vera/issue-165/resolve-check")
).expanduser()
PAGE = (1280, 2880)
OUTPUT = (1920, 1080)
FRAMES = 300
DURATION = 120
SAMPLES = (0, 1, 59, 119)
PLAYER = {"x": 0, "y": 112, "width": 1280, "height": 720}
# Rectangles as compiled by packages/contracts/src/youtube-page-composite.ts.
CASES = {
    "wide-top": {
        "size": (1280, 720),
        "source_in": 30,
        "clip": PLAYER,
        "framing": {"x": 0, "y": 0, "width": 1280},
    },
    "four-three-crop": {
        "size": (640, 480),
        "source_in": 47,
        "clip": {"x": 160, "y": 112, "width": 960, "height": 720},
        "framing": {"x": 100, "y": 300, "width": 960},
    },
    "end": {
        "size": (1280, 720),
        "source_in": 30,
        "clip": PLAYER,
        "framing": {"x": 0, "y": 1050, "width": 1280},
    },
    # New on December 26: never yet tried in Resolve.
    "corrected-player": {
        "size": (640, 480),
        "source_in": 30,
        "player": {"x": 100, "y": 200, "width": 800, "height": 800},
        "clip": {"x": 100, "y": 300, "width": 800, "height": 600},
        "framing": {"x": 0, "y": 100, "width": 1280},
    },
    "past-the-page": {
        "size": (1280, 720),
        "source_in": 30,
        "clip": PLAYER,
        "framing": {"x": -640, "y": 0, "width": 2560},
        "beyond": "#FFFFFF",
    },
}
BITS = 9
VERSION = [21, 2, 1]
# Resolve's name for the project rate, and the exact rate ffmpeg encodes.
RATE = os.environ.get("VERA_165_RATE", "30")
EXACT_RATE = {"30": "30", "23.976": "24000/1001"}[RATE]
BASE = {"30": 30, "23.976": 24}[RATE]


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def clip_frame(size, number):
    """A picture that names its own source frame in nine black or white blocks."""
    width, height = size
    image = Image.new("RGB", size, (20, 40, 160))
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, width - 1, height - 1), outline=(255, 160, 0), width=8)
    block = width // (BITS + 2)
    for bit in range(BITS):
        shade = 255 if number >> bit & 1 else 0
        left = block * (bit + 1)
        draw.rectangle(
            (left, height * 4 // 10, left + block - 1, height * 8 // 10),
            fill=(shade,) * 3,
        )
    return image


def page_picture():
    image = Image.new("RGB", (1920, 4320), "white")
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 168, 1919, 1247), fill=(200, 30, 30))  # must never show
    for y in range(0, 4320, 150):
        draw.rectangle((0, y, 59, y + 20), fill=(0, 120, 60))
        draw.rectangle((1860, y, 1919, y + 20), fill=(120, 0, 120))
    draw.rectangle((42, 1956, 270, 2004), fill=(240, 192, 96))  # view count
    draw.rectangle((42, 2010, 1794, 2190), fill=(24, 100, 171))  # description
    return image


def output_rect(rect, framing):
    scale = OUTPUT[0] / framing["width"]
    return (
        (rect["x"] - framing["x"]) * scale,
        (rect["y"] - framing["y"]) * scale,
        rect["width"] * scale,
        rect["height"] * scale,
    )


def reference(case, frame):
    """The composite drawn independently of Resolve, from the same rectangles."""
    page = Image.open(ROOT / "page.png").convert("RGB")
    canvas = page.copy()
    player = case.get("player", PLAYER)
    raster = page.width / PAGE[0]

    def paste(image, rect):
        x, y, w, h = (round(rect[k] * raster) for k in ("x", "y", "width", "height"))
        canvas.paste(image.resize((w, h), Image.Resampling.BICUBIC), (x, y))

    paste(Image.new("RGB", (8, 8), "black"), player)
    paste(clip_frame(case["size"], case["source_in"] + frame), case["clip"])
    x, y, width = (case["framing"][k] * raster for k in ("x", "y", "width"))
    # White surrounds the page wherever the framing reaches past it.
    margin = canvas.width
    around = Image.new(
        "RGB", (canvas.width + 2 * margin, canvas.height + 2 * margin), "white"
    )
    around.paste(canvas, (margin, margin))
    left, top = x + margin, y + margin
    return around.resize(
        OUTPUT,
        Image.Resampling.BICUBIC,
        box=(left, top, left + width, top + width * 9 / 16),
    )


def composition(case):
    """The product's own composition, for one compiled event."""
    first = case["source_in"]
    composite = {
        "page": {"raster": {"width": 1920, "height": 4320}},
        "player": case.get("player", PLAYER),
        "clip": case["clip"],
        "framing": case["framing"],
    }
    if "beyond" in case:
        composite["beyondPage"] = case["beyond"]
    event = {
        "sourceRange": {"startFrame": first, "endFrame": first + DURATION},
        "recordRange": {"startFrame": 0, "endFrame": DURATION},
        "youtubePageComposite": composite,
    }
    text = page_composition(event, case["size"], OUTPUT)
    return text.replace(PAGE_TOKEN, str(ROOT / "page.png"))


def prepare():
    ROOT.mkdir(parents=True, exist_ok=True)
    page_picture().save(ROOT / "page.png")
    for name, case in CASES.items():
        width, height = case["size"]
        encode = subprocess.Popen(
            [
                "ffmpeg", "-v", "error", "-y",
                "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{width}x{height}",
                "-r", EXACT_RATE, "-i", "-",
                "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
                "-vf", "scale=out_color_matrix=bt709:out_range=tv",
                "-c:v", "libx264", "-crf", "8", "-pix_fmt", "yuv420p",
                "-colorspace", "bt709", "-color_primaries", "bt709",
                "-color_trc", "bt709", "-c:a", "pcm_s16le",
                "-frames:v", str(FRAMES), "-shortest", str(ROOT / f"{name}.mov"),
            ],
            stdin=subprocess.PIPE,
        )  # fmt: skip
        for number in range(FRAMES):
            encode.stdin.write(clip_frame(case["size"], number).tobytes())
        encode.stdin.close()
        require(encode.wait() == 0, f"ffmpeg failed for {name}")
        (ROOT / f"{name}.comp").write_text(composition(case))
        for frame in SAMPLES:
            image = reference(case, frame)
            image.save(ROOT / f"{name}-{frame:03}-reference.png")
            require(source_frame(case, image) in expected(case, frame), "reference")
    print(f"Prepared {len(CASES)} cases in {ROOT}")


def expected(case, frame):
    # End framing shows no part of the player, so there is no frame to read.
    return (None,) if case is CASES["end"] else (case["source_in"] + frame,)


def source_frame(case, image):
    x, y, width, height = output_rect(case["clip"], case["framing"])
    row = round(y + height * 0.6)
    if not 0 <= row < OUTPUT[1]:
        return None
    block = width / case["size"][0] * (case["size"][0] // (BITS + 2))
    bits = [
        image.getpixel((round(x + block * (bit + 1.5)), row))[0] > 127
        for bit in range(BITS)
    ]
    return sum(1 << bit for bit, value in enumerate(bits) if value)


def compare(case, frame, picture, name):
    image = Image.open(picture).convert("RGB")
    require(image.size == OUTPUT, f"{name}: still is {image.size}")
    found = source_frame(case, image)
    require(
        found in expected(case, frame),
        f"{name} frame {frame}: shows source frame {found}",
    )
    target = Image.open(ROOT / f"{name}-{frame:03}-reference.png")
    difference = max(ImageStat.Stat(ImageChops.difference(image, target)).mean)
    require(difference < 4, f"{name} frame {frame}: mean difference {difference:.2f}")
    return round(difference, 3)


def run():
    import DaVinciResolveScript as dvr

    project_name = os.environ["VERA_165_PROJECT"]
    require(
        re.fullmatch(r"VERA-165-throwaway-[A-Za-z0-9-]+", project_name),
        "Use a new VERA-165-throwaway-* project name",
    )
    stills = ROOT / project_name
    stills.mkdir()
    resolve = dvr.scriptapp("Resolve")
    require(
        resolve
        and resolve.GetVersion()[:3] == VERSION
        and "Studio" in resolve.GetProductName(),
        "Open Resolve Studio 21.2.1 first",
    )
    manager = resolve.GetProjectManager()
    project = manager.CreateProject(project_name)
    require(project, "Resolve refused a new project; the name may exist")
    for key, value in {
        "timelineFrameRate": RATE,
        "timelineResolutionWidth": str(OUTPUT[0]),
        "timelineResolutionHeight": str(OUTPUT[1]),
    }.items():
        require(project.SetSetting(key, value), f"Resolve refused {key}")
    pool = project.GetMediaPool()
    for name, case in CASES.items():
        (media,) = pool.ImportMedia([str(ROOT / f"{name}.mov")])
        timeline = pool.CreateEmptyTimeline(name)
        require(timeline and project.SetCurrentTimeline(timeline), name)
        require(timeline.SetStartTimecode("00:00:00:00"), "start timecode")
        first = case["source_in"]
        require(
            pool.AppendToTimeline(
                [
                    {
                        "mediaPoolItem": media,
                        "startFrame": first,
                        "endFrame": first + DURATION,
                        "recordFrame": 0,
                    }
                ]
            ),
            f"{name}: append refused",
        )
        (item,) = timeline.GetItemListInTrack("video", 1)
        # Resolve writes this item's own MediaIn; the page graph is built around it.
        require(item.AddFusionComp(), f"{name}: no Fusion composition")
        seed = stills / f"{name}-seed.comp"
        require(item.ExportFusionComp(str(seed), 1), f"{name}: export refused")
        source = re.search(
            r"\t\tMediaIn1 = Loader \{.*?\n\t\t\},", seed.read_text(), re.S
        )
        require(source, f"{name}: no MediaIn in the exported composition")
        graph = (ROOT / f"{name}.comp").read_text()
        final = stills / f"{name}.comp"
        final.write_text(graph.replace(SOURCE_TOKEN, source.group(0).strip()))
        require(item.ImportFusionComp(str(final)), f"{name}: import refused")
        item.LoadFusionCompByName(attached_composition(item)[0])
    before = observe(resolve, project, stills / "before")
    begin = time.monotonic()
    require(manager.SaveProject() and manager.CloseProject(project), "save and close")
    project = manager.LoadProject(project_name)
    require(project and project.GetName() == project_name, "reopen")
    seconds = time.monotonic() - begin
    after = observe(resolve, project, stills / "after")
    for name in CASES:
        require(before[name]["tools"] == after[name]["tools"], f"{name}: tools changed")
        for frame in SAMPLES:
            # The decoder may round one level differently after a reopen.
            old, new = (
                Image.open(stills / when / f"{name}-{frame:03}.png").convert("RGB")
                for when in ("before", "after")
            )
            change = max(
                high for _, high in ImageChops.difference(old, new).getextrema()
            )
            require(change <= 1, f"{name} frame {frame}: changed by {change} levels")
    result = {
        "build": resolve.GetVersion(),
        "reopen_seconds": round(seconds, 2),
        "cases": after,
    }
    (stills / "result.json").write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps(result, indent=2))
    print(f"PASS. Pictures are in {stills}. Delete project {project_name} when done.")


def attached_composition(item):
    found = [
        (name, item.GetFusionCompByName(name))
        for name in item.GetFusionCompNameList()
        if any(
            tool.Name == "ClipMerge"
            for tool in item.GetFusionCompByName(name).GetToolList(False).values()
        )
    ]
    require(len(found) == 1, "Expected exactly one page composition")
    return found[0]


def observe(resolve, project, folder):
    folder.mkdir()
    report = {}
    timelines = {
        timeline.GetName(): timeline
        for timeline in (
            project.GetTimelineByIndex(index)
            for index in range(1, project.GetTimelineCount() + 1)
        )
    }
    for name, case in CASES.items():
        timeline = timelines[name]
        require(project.SetCurrentTimeline(timeline) and resolve.OpenPage("edit"), name)
        (video,) = timeline.GetItemListInTrack("video", 1)
        (audio,) = timeline.GetItemListInTrack("audio", 1)
        first = case["source_in"]
        for item in (video, audio):
            require(
                (item.GetSourceStartFrame(), item.GetDuration()) == (first, DURATION),
                f"{name}: clip or sound moved",
            )
        _, comp = attached_composition(video)
        tools = {tool.Name: tool for tool in comp.GetToolList(False).values()}
        require(
            tools["SourceClock"].SourceTime.GetExpression()
            == f"time + MediaIn1.GlobalIn + {first}",
            f"{name}: source clock lost",
        )
        report[name] = {"tools": sorted(tools), "mean_difference": {}}
        for frame in SAMPLES:
            picture = folder / f"{name}-{frame:03}.png"
            timecode = f"00:00:{frame // BASE:02}:{frame % BASE:02}"
            require(timeline.SetCurrentTimecode(timecode), timecode)
            stable_still(project, timeline, timecode, picture)
            report[name]["mean_difference"][frame] = compare(case, frame, picture, name)
    return report


def stable_still(project, timeline, timecode, picture):
    """Two identical stills in a row, each with the playhead on the frame.

    Resolve can move the playhead just after a timeline switch, so a moved
    playhead is put back and the count starts again.
    """
    previous = None
    for _ in range(12):
        time.sleep(0.5)
        if timeline.GetCurrentTimecode() != timecode:
            require(timeline.SetCurrentTimecode(timecode), timecode)
            previous = None
            continue
        require(project.ExportCurrentFrameAsStill(str(picture)), "still refused")
        if timeline.GetCurrentTimecode() != timecode:
            previous = None
            continue
        current = picture.read_bytes()
        if current == previous:
            return
        previous = current
    raise RuntimeError(f"No stable still for {picture.name}")


if __name__ == "__main__":
    if sys.argv[1:] not in (["prepare"], ["run"]):
        raise SystemExit(__doc__)
    {"prepare": prepare, "run": run}[sys.argv[1]]()
