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
  "intro": {
    "shots": ["shot-1.mov", "shot-2.mov"], "shotSeconds": [4, 2.5],
    "title": "Name of the installed Fusion title",
    "music": "intro.wav", "musicLeadSeconds": 1,
    "pictures": { "bubble": "bubble-cutout.png", "second": "shot-2.jpg" },
    "bubble": { "left": 60, "top": 40, "width": 50 }
  },
  "outro": {
    "animation": "closing.mov", "music": "outro.wav",
    "hitSeconds": 90, "startSeconds": 23, "fadeInSeconds": 1,
    "pictures": { "closing": "closing.jpg" }
  }
}
```

- Paths may be absolute. Pictures are copied; animations and music are only read, to measure and fingerprint them.
- `bubble` is where the title puts the picture at Image Size 100%, in percent of the frame. `width` is the picture's width.
- `bubble-cutout.png` is the first shot with a clear hole where the picture shows through.
- `resolve` in the result is for the Resolve build ([#2559](https://github.com/mbelinkie/vera-script-to-timeline/issues/2559)): each file's path, hash and length.
