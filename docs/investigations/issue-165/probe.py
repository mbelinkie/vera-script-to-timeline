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
}
BITS = 9
VERSION = [21, 2, 1]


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
    raster = page.width / PAGE[0]

    def paste(image, rect):
        x, y, w, h = (round(rect[k] * raster) for k in ("x", "y", "width", "height"))
        canvas.paste(image.resize((w, h), Image.Resampling.BICUBIC), (x, y))

    paste(Image.new("RGB", (8, 8), "black"), PLAYER)
    paste(clip_frame(case["size"], case["source_in"] + frame), case["clip"])
    x, y, width = (case["framing"][k] * raster for k in ("x", "y", "width"))
    return canvas.resize(
        OUTPUT, Image.Resampling.BICUBIC, box=(x, y, x + width, y + width * 9 / 16)
    )


def merge(name, background, foreground, rect, native_width):
    x, y, width, height = rect
    center = ((x + width / 2) / OUTPUT[0], 1 - (y + height / 2) / OUTPUT[1])
    return f"""
        {name} = Merge {{ Inputs = {{
            Background = Input {{ SourceOp = "{background}", Source = "Output", }},
            Foreground = Input {{ SourceOp = "{foreground}", Source = "Output", }},
            Center = Input {{ Value = {{ {center[0]!r}, {center[1]!r} }}, }},
            Size = Input {{ Value = {width / native_width!r}, }},
            PerformDepthMerge = Input {{ Value = 0, }},
        }}, }},"""


def background(name, width, height):
    return f"""
        {name} = Background {{ Inputs = {{
            GlobalOut = Input {{ Value = {DURATION - 1}, }},
            UseFrameFormatSettings = Input {{ Value = 0, }},
            Width = Input {{ Value = {width}, }},
            Height = Input {{ Value = {height}, }},
            TopLeftRed = Input {{ Value = 0, }}, TopLeftGreen = Input {{ Value = 0, }},
            TopLeftBlue = Input {{ Value = 0, }}, TopLeftAlpha = Input {{ Value = 1, }},
        }}, }},"""


def composition(case):
    framing = case["framing"]
    whole = {"x": 0, "y": 0, "width": PAGE[0], "height": PAGE[1]}
    last = DURATION - 1
    return f"""Composition {{
    CurrentTime = 0, RenderRange = {{ 0, {last} }},
    GlobalRange = {{ {-case["source_in"]}, {DURATION} }}, HiQ = true,
    Tools = {{
        PagePicture = Loader {{ Clips = {{ Clip {{
            ID = "Clip1", Filename = "{ROOT / "page.png"}", FormatID = "PNGFormat",
            Length = 1, LengthSetManually = true, TrimIn = 0, TrimOut = 0,
            ExtendFirst = 0, ExtendLast = {last}, Loop = 0, AspectMode = 0, Depth = 0,
            TimeCode = 0, GlobalStart = 0, GlobalEnd = {last}
        }} }}, Inputs = {{
            ["Clip1.PNGFormat.PostMultiply"] = Input {{ Value = 1, }},
        }}, }},
        @SOURCE@
        SourceClock = TimeStretcher {{ Inputs = {{
            SourceTime = Input {{ Expression = "{clock(case)}", }},
            InterpolateBetweenFrames = Input {{ Value = 0, }},
            Input = Input {{ SourceOp = "MediaIn1", Source = "Output", }},
        }}, }},{background("Canvas", *OUTPUT)}{background("PlayerFill", 1280, 720)}{
        merge("PageMerge", "Canvas", "PagePicture", output_rect(whole, framing), 1920)
    }{
        merge(
            "FillMerge", "PageMerge", "PlayerFill", output_rect(PLAYER, framing), 1280
        )
    }{
        merge(
            "ClipMerge",
            "FillMerge",
            "SourceClock",
            output_rect(case["clip"], framing),
            case["size"][0],
        )
    }
        MediaOut1 = MediaOut {{ Inputs = {{
            Index = Input {{ Value = "0", }},
            Input = Input {{ SourceOp = "ClipMerge", Source = "Output", }},
        }}, }},
    }}
}}
"""


def clock(case):
    return f"time + MediaIn1.GlobalIn + {case['source_in']}"


def prepare():
    ROOT.mkdir(parents=True, exist_ok=True)
    page_picture().save(ROOT / "page.png")
    for name, case in CASES.items():
        width, height = case["size"]
        encode = subprocess.Popen(
            [
                "ffmpeg", "-v", "error", "-y",
                "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{width}x{height}",
                "-r", "30", "-i", "-",
                "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
                "-vf", "scale=out_color_matrix=bt709:out_range=tv",
                "-c:v", "libx264", "-crf", "8", "-pix_fmt", "yuv420p",
                "-colorspace", "bt709", "-color_primaries", "bt709",
                "-color_trc", "bt709", "-c:a", "pcm_s16le",
                "-t", str(FRAMES / 30), str(ROOT / f"{name}.mov"),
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
        "timelineFrameRate": "30",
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
        final.write_text(graph.replace("@SOURCE@", source.group(0).strip()))
        require(item.ImportFusionComp(str(final)), f"{name}: import refused")
        item.LoadFusionCompByName(page_composition(item)[0])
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


def page_composition(item):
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
        _, comp = page_composition(video)
        tools = {tool.Name: tool for tool in comp.GetToolList(False).values()}
        require(
            tools["SourceClock"].SourceTime.GetExpression() == clock(case),
            f"{name}: source clock lost",
        )
        report[name] = {"tools": sorted(tools), "mean_difference": {}}
        for frame in SAMPLES:
            picture = folder / f"{name}-{frame:03}.png"
            timecode = f"00:00:{frame // 30:02}:{frame % 30:02}"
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
