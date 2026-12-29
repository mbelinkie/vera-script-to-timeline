"""The real import worker with stand-ins for the speech engines (#1966).

What is "said" is the script's first line, starting where the sound first gets
loud. A recording of 25 seconds or more says something else entirely. While a
file called `hang` is in the folder named by VERA_TEST_ENGINES, recognition
waits in a process group of its own, as the real engines do. A file called
`takes` there makes it a whole shoot: that first line is read quickly as many
times as the file says, and the second sentence of the second read gets no times.
"""

import json
import os
import subprocess
import time
import wave
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import vera_timeline_agent.presenter_import as worker
import vera_timeline_agent.presenter_readings as readings
import vera_timeline_agent.presenter_takes as takes
import vera_timeline_agent.review_proxy as proxy
from vera_word_timing.adapters.local_engines import ParakeetRecognizer
from vera_word_timing.ports import PortRefusal

NOTES = Path(os.environ["VERA_TEST_ENGINES"])
# Paid services' keys belong to the host; no step of an import may be given them.
assert "OPENROUTER_API_KEY" not in os.environ


def recognise(self, audio, **_):
    if (NOTES / "hang").exists():
        with subprocess.Popen(["sleep", "300"], start_new_session=True) as engine:
            (NOTES / "engine.pid").write_text(str(engine.pid))
        raise PortRefusal("recognizer", "provider-failed", "stopped")
    with (NOTES / "runs").open("a") as runs:
        runs.write("run\n")
    return {}


def stages(audio, recognizer, config, *, script_text, policy, **_):
    recognizer.recognise(audio, language="en", policy=policy)
    with wave.open(str(audio.path)) as sound:
        rate, count = sound.getframerate(), sound.getnframes()
        samples = np.frombuffer(sound.readframes(count), dtype="<i2")
    start = int(np.argmax(np.abs(samples) > 1000)) / rate + 0.05
    line = said = script_text.splitlines()[0]
    reads = int((NOTES / "takes").read_text()) if (NOTES / "takes").exists() else 0
    pace, length = (90, 70) if reads else (400, 250)
    untimed = line.count(".") + 1 if reads > 1 else -1
    if reads:
        said = " ".join([line] * reads)
    elif count / rate >= 25:
        said = "purple elephants juggle quietly underneath seven marble staircases"
    tokens, words = [], []
    sentence = first = 0
    for index, word in enumerate(said.split()):
        # Each sentence is said in the next loud stretch, three seconds on.
        a = round((start + 3 * sentence) * 1000) + pace * (index - first)
        timed = sentence != untimed
        if word.endswith("."):
            sentence, first = sentence + 1, index + 1
        tokens.append(
            {
                "index": index,
                "display": word,
                "anchorStartMs": a if timed else None,
                "anchorEndMs": a + length if timed else None,
            }
        )
        words.append(
            {
                "tokenIndex": index,
                "text": word.strip(".").lower(),
                "startMs": a if timed else None,
                "endMs": a + length if timed else None,
                "status": "acoustic" if timed else "missing",
            }
        )
    return SimpleNamespace(
        recognition={"tokens": tokens},
        reconciliation={},
        alignment={"artifactId": "stand-in", "words": words},
    )


def wait_with_decoded_audio(pending):
    (pending / "samples.wav").write_text("unfinished decoded speech")
    marker = NOTES / "prepare.json"
    staging = marker.with_suffix(".tmp")
    staging.write_text(json.dumps({"pending": str(pending), "pid": os.getpid()}))
    staging.rename(marker)
    while True:
        time.sleep(1)


run_tool = worker.run_tool
execute_stage = proxy._execute_stage


def sound_or_wait(command, **options):
    output = Path(command[-1])
    if output.name == "samples.wav" and (NOTES / "hang-prepare").exists():
        wait_with_decoded_audio(output.parent)
    return run_tool(command, **options)


def clip_or_wait(source, stage, directory, cache_root):
    if stage == "audio" and (NOTES / "hang-prepare").exists():
        wait_with_decoded_audio(directory)
    return execute_stage(source, stage, directory, cache_root)


worker.run_tool = sound_or_wait
proxy._execute_stage = clip_or_wait
readings.load_dictionary = lambda config: ""
takes.script_to_timeline = stages
ParakeetRecognizer.recognise = recognise
raise SystemExit(worker.main())
