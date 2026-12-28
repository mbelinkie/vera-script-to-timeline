// Frozen post-preparation article shot planning, not a delivery receipt.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

try {
  if (process.version !== "v24.19.0") throw new Error("pinned Node v24.19.0 required");
  if (![4, 7].includes(process.argv.length)) throw new Error("expected document and prepared dependencies paths, optionally payload ID and half-open frame range");
  const directory = new URL("./", import.meta.url).href;
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    return nextResolve(context.parentURL?.startsWith(directory) && specifier.startsWith("./") && specifier.endsWith(".js")
      ? specifier.slice(0, -3) + ".ts" : specifier, context);
  } });
  const { planArticleShotsV2 } = await import("./compiler-core-v2.ts");
  const { canonicalJson } = await import("./compiler-core.ts");
  const { sampleArticleFrames } = await import("./article-presentation-timing.ts");
  hooks.deregister();
  const raw = process.argv.slice(2, 4).map(path => readFileSync(path));
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const result = planArticleShotsV2(JSON.parse(decoder.decode(raw[0])), JSON.parse(decoder.decode(raw[1])));
  const request = process.argv.length === 7 ? { payloadId: process.argv[4]!, startFrame: Number(process.argv[5]), endFrame: Number(process.argv[6]) } : null;
  const sampled = request && result.ok ? (() => {
    const entry = result.entries.find(item => item.payloadId === request.payloadId);
    if (!entry) throw new Error("Article occurrence is not in the frozen plan.");
    return { ok: true, entry, samples: sampleArticleFrames(entry.plan, request) };
  })() : result;
  const response = canonicalJson({
    schemaVersion: "vera-article-shot-plan/v1", runtime: process.version,
    inputs: raw.map(bytes => `sha256:${createHash("sha256").update(bytes).digest("hex")}`),
    ...(request ? { request } : {}),
    result: sampled,
  });
  if (Buffer.byteLength(response) > 16_000_000) throw new RangeError("Article shot plan exceeds the bridge limit");
  process.stdout.write(response);
  process.exitCode = result.ok ? 0 : 1;
} catch (error: unknown) {
  process.stderr.write(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
