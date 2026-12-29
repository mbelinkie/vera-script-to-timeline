# Check Resolve again, from Project settings (#2431)

A Producer can press **Check Resolve again** under Transitions, Graphics
templates or Render presets. VERA asks DaVinci Resolve on this Mac for its
edition and version, and all three places show the answer, the computer's name
and the time. It never opens Resolve, and it saves nothing.

## Turning it on

The check is off until the Mac that runs `npm run serve:authoring` is told
whose project it may answer for. While it is off, the button says a fresh check
could not be made.

1. Outside the repository, make a file only you can read (`chmod 600`):
   `{"projectId": "<project UUID>", "principalId": "<Producer's user UUID>"}`
2. Set `VERA_STT_LOCAL_RESOLVE_BUILDER_FILE` to its full path before starting
   the host. A wrong path, wrong permissions or a computer that isn't a Mac
   stops the host from starting.

It covers one project and one person. The shared host never offers it.
