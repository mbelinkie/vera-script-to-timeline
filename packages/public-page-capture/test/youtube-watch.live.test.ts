import { homedir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { NodePinnedTransport, SystemDnsResolver } from "../src/policy.js";
import { nextLiveCheckDirectory, runYouTubeWatchCheck } from "./support/youtube-watch-check.js";

// Contacts YouTube. The Producer approved one run (#1032), which stopped at the
// response size limit (evidence in live-check/), and then up to five more. Each
// writes a new folder, live-check-2/ to live-check-6/, and none after that.
// Skipped everywhere except `npm run youtube:live-check`.
it.skipIf(process.env.VERA_YOUTUBE_LIVE_CHECK !== "1")(
  "runs one approved signed-out watch-page check",
  async () => {
    const outputDirectory = nextLiveCheckDirectory(join(homedir(), ".local/share/vera/issue-1032"));
    const { result } = await runYouTubeWatchCheck({
      url: "https://youtu.be/WmcWZ2Bzoho",
      videoId: "WmcWZ2Bzoho",
      resolver: new SystemDnsResolver(),
      transport: new NodePinnedTransport(),
      outputDirectory,
    });
    console.log(`Evidence: ${outputDirectory}\n${JSON.stringify(result, null, 2)}`);
    expect(result.resultCode).toBe("captured");
  },
  90_000,
);
