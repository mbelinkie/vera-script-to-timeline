# Setting up a show's intro and outro

The Intro and Outro in **+ Visual** belong to a show, so their files are never in this repository. VERA reads them from
`intro-outro/versions.json` in its private asset folder (`countdowns-<database>`, beside the identity file). With no such file, the menu doesn't offer them.

Everything a redesign would replace is one named version. A script records the version it used, and a version is never rewritten: give a
redesign its own `id` and set it up the same way. New intros and outros then use it; older scripts keep theirs.

Write a `version.json` outside the repository, then run `node scripts/set-up-intro-outro.mjs version.json <asset folder>`:

```json
{
  "id": "my-show-2025",
  "name": "My Show 2025",
  "framesPerSecond": 30,
  "intro": {
    "shots": ["shot-1", "shot-2"], "shotSeconds": [4, 2.5],
    "title": "Name of the installed Fusion title",
    "music": "intro.wav", "musicLeadSeconds": 1,
    "pictures": { "bubble": "bubble-cutout.png", "second": "shot-2.jpg" },
    "bubble": { "left": 60, "top": 40, "width": 50 }
  },
  "outro": {
    "animation": "closing", "music": "outro.wav",
    "hitSeconds": 90, "startSeconds": 23, "fadeInSeconds": 1,
    "pictures": { "closing": "closing.jpg" }
  }
}
```

- Paths may be absolute. Pictures are copied; animations and music are only read, to measure and fingerprint them.
- `bubble` is where the title puts the picture at Image Size 100%, in percent of the frame. `width` is the picture's width.
- `bubble-cutout.png` is the first shot with a clear hole where the picture shows through.
- An animation is a folder of numbered PNG pictures, or an H.264 movie. VERA makes a movie of a folder, in its own asset folder,
  with every picture kept as one frame. `framesPerSecond` is how fast those pictures play.
- Music is a 48 kHz stereo WAV, 16 or 24 bits.
- `title` is a title installed in Resolve, with controls named PhotoLoader, PhotoAdjust and PhotoBoost, keyed to the first animation
  frame for frame.
- `resolve` in the result is for the Resolve build: each file's path, hash and length. If a file moves or changes, a build stops
  and names it.

## Building in Resolve

Studio **21.2.1 build 7** only, External scripting set to Local, a new 24 fps project, from the command line. Give Prep Media the same asset folder:

```sh
uv run --frozen python -m vera_timeline_agent.prep_media --script script.json --inputs <inputs> \
  --project-root <project> --show-files <asset folder>
```

Then run the build command as usual. The saved script doesn't change; only the build's copy does:

| Saved | Built |
| --- | --- |
| Intro | Shot 1 with the live bubble, a 6-frame Swish, shot 2, then the script's own transition |
| Outro | The closing animation plays once even if the narration ends sooner. Its last frame holds to the end of the row, with 2 seconds of extra source footage for trimming. A row with no words lasts until the music ends or the animation finishes, whichever is later |
| Music | The show's own files at 0 dB, with the hit in the first frame of the new picture |

To change the bubble in Resolve, open the timeline named **Intro bubble**, select the title and use its controls.

**Not supported in the same build:** stills with VERA's slow zoom, Cross Dissolve and Edge Wipe. The build stops and says so. A recorded On Camera take
after the Intro still can't have a Swish.
