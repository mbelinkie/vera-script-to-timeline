import { execFile } from "node:child_process";
import { promisify } from "node:util";

/**
 * Opens a file chooser on this Mac and answers the picked absolute path, or
 * null when the person cancels. The only way a path enters #85: a browser
 * request can open the chooser, never name a file.
 */
export type LocalFileChooser = (signal: AbortSignal) => Promise<string | null>;

const run = promisify(execFile);
const CHOOSER_TIMEOUT_MS = 10 * 60_000;
const SCRIPT = [
  "activate",
  'set picked to choose file with prompt "Choose a video, picture or sound for VERA" ' +
    'of type {"public.movie", "public.image", "public.audio"} without multiple selections allowed',
  "POSIX path of picked",
].flatMap((line) => ["-e", line]);

/** The Mac's own Open window. Fixed script and arguments; nothing is interpolated. */
export const chooseFileOnMac: LocalFileChooser = async (signal) => {
  try {
    const { stdout } = await run("/usr/bin/osascript", SCRIPT, {
      encoding: "utf8", timeout: CHOOSER_TIMEOUT_MS, maxBuffer: 64 * 1024, signal,
      env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" },
    });
    // osascript adds exactly one newline; a file name may itself end in one.
    return stdout.replace(/\n$/u, "") || null;
  } catch (error) {
    // -128 is AppleScript's "User canceled".
    const { stderr } = error as { stderr?: unknown };
    if (typeof stderr === "string" && stderr.includes("(-128)")) return null;
    // The original error can carry a private path. Never pass it on.
    // eslint-disable-next-line preserve-caught-error
    throw new Error("The Mac file chooser could not be opened.");
  }
};
