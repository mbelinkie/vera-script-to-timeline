# Ask someone to build: approved design rules

Approved by the Producer in chat on December 23, 2026: "Approve with emails". Mockup (private): https://claude.ai/artifact/F8HxpR66YqbvyXTfiZuWNg
Files: `source/` (Main = working prototype, P* = Producer screens, A* = Editor screens).
The source files are for reading: they run on the private canvas, not when opened directly. All names, text and links in them are samples.
Tickets: #2045 (request), #2046 (script lock), #2047 (emails), #2048 (screens), #2042 (Update button).

**The styling is rough.** Take the wording, layout, steps and behavior from here. Use VERA's real components and shared design rules for the look. Do not match it pixel for pixel.
The eight "build goes wrong" screens (#70) are a separate design and are not approved by this.

## Who
- The Producer is really the head writer and may not have Resolve. An Editor does everything that needs Resolve.
- An Editor's Build button is gray until a Producer asks for a build. A Producer's is never gray for that reason.

## The request
- "Ask someone to build" is the Producer's main button; "Build in Resolve" is second.
- Fields: Rough cut or Finished video, who, note, "Lock the script for Editors while Alex works". Sending it approves this version of the script.
- Rough cut: build and export, no polish; lock off by default. Finished video: build, polish, export; lock on by default.
- Status: Sent, Building (or Updating), Polishing (or Exporting), Ready to watch. No percentage or time remaining.
- The Editor sees the request, the note and any missing file before building. The note stays visible while they work.
- The Editor sends back a link to the video. Then: "Looks good" closes the request and unlocks; "Needs changes" unlocks and allows a new request with only a note, no script edit needed.
- If the script has not changed, the next request has nothing to update; the Editor keeps working in the same timeline.

## Lock
- "Lock script for Editors" checkbox at the top of the script. Only Producers can change it. It also works without a request.
- Editors see who locked it and can still read and comment. Anything already typed is saved before the lock takes hold.
- A Producer edit while a request is open asks first. Before the Editor starts, going ahead takes back the request. After that, the Editor keeps the version that was sent and the edits go into the next one.

## Telling people
- A large bar at the top of every VERA page: green "Your video is ready to watch" for the Producer, blue "Dana asked you for a finished video" for the Editor. It stays until they press its button.
- Two emails, part of the first version: one to the Editor when asked, one to the Producer when the video is ready. "Copy message" stays as a second way to tell someone.

## Update
- After the first build, "Update timeline" is the main button. "Build new timeline" warns that hand work is not copied; the old timeline is not deleted.
- The plan reuses the approved outbound review (#128). No second review screen.
- The Editor's by-hand list holds only what VERA refused, with the reason. With nothing refused, the box is not shown.
- An update that stops partway names the backup and offers "Use the backup".
