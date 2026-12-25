/** Started by the Python Build agent only. The four renderer settings come from
 * the qualified host, never from a document or a job. */
import { serveOrdinaryPdfBuild } from "./ordinary-pdf-build.js";
import { LinuxPdfCropSandbox } from "./pdf-crop-sandbox.js";

const [runtimeRoot, runtimeDigest, bubblewrapPath, delegatedCgroup] = process.argv.slice(2);
// The agent's stop request cancels the render, which empties its own lane.
const stop = new AbortController();
process.once("SIGTERM", () => stop.abort());
const ok = await serveOrdinaryPdfBuild(process.stdin, process.stdout, () => new LinuxPdfCropSandbox({
  runtimeRoot: runtimeRoot ?? "", runtimeDigest: runtimeDigest ?? "",
  bubblewrapPath: bubblewrapPath ?? "", delegatedCgroup: delegatedCgroup ?? "" }), stop.signal);
process.stdin.destroy();
process.exitCode = ok ? 0 : 1;
