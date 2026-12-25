/** The free computer voice for the script preview (#1922). Add another system by writing another `PreviewVoice`. */
import { spawn } from "node:child_process";

export interface PreviewVoice {
  /** Names the voice; audio is cached by this and the spoken text. */
  readonly id: string;
  /**
   * Speak `text` into a new 16-bit mono 48 kHz WAV at `path`, on this computer only. The text is a writer's words:
   * never put it in a command, an argument or a request. Reject when it cannot be spoken.
   */
  speak(text: string, path: string, signal: AbortSignal): Promise<void>;
}

export const PREVIEW_VOICE_SAMPLE_RATE = 48_000;
/** Present on every Mac and spoken by the Mac itself. Named so that cached audio always matches its voice. */
const MAC_VOICE = "Samantha";

/** The built-in macOS `say` command. No shell is involved, and the words reach it only through its standard input. */
export function createMacSayVoice(command = "/usr/bin/say"): PreviewVoice {
  return {
    id: `macos-say:${MAC_VOICE}`,
    speak: (text, path, signal) => new Promise((resolve, reject) => {
      const child = spawn(command, ["-v", MAC_VOICE, "-f", "-", "-o", path, "--file-format=WAVE",
        `--data-format=LEI16@${PREVIEW_VOICE_SAMPLE_RATE}`], {
        shell: false, signal, killSignal: "SIGKILL", stdio: ["pipe", "ignore", "ignore"],
        env: { ...process.env, LC_ALL: "en_US.UTF-8" },
      });
      child.once("error", reject);
      child.once("close", (code) => { if (code === 0) resolve(); else reject(new Error("The computer voice failed.")); });
      // Closing early shows up as the exit code.
      child.stdin.on("error", () => undefined);
      // `say` obeys commands written as [[...]] inside its text; in a script they are only words.
      child.stdin.end(text.replace(/\[(?=\[)/gu, "[ "));
    }),
  };
}

/** Null where no voice is supported yet; those rows stay silent for their estimated length. */
export function systemPreviewVoice(platform: NodeJS.Platform = process.platform): PreviewVoice | null {
  return platform === "darwin" ? createMacSayVoice() : null;
}
