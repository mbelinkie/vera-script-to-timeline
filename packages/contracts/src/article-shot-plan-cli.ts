// Frozen post-preparation article shot planning, not a delivery receipt.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

try {
  if (process.version !== "v24.19.0") throw new Error("pinned Node v24.19.0 required");
  if (process.argv.length !== 4) throw new Error("expected document and prepared dependencies paths");
  const directory = new URL("./", import.meta.url).href;
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    return nextResolve(context.parentURL?.startsWith(directory) && specifier.startsWith("./") && specifier.endsWith(".js")
      ? specifier.slice(0, -3) + ".ts" : specifier, context);
  } });
  const { planArticleShotsV2 } = await import("./compiler-core-v2.ts");
  const { canonicalJson } = await import("./compiler-core.ts");
  hooks.deregister();
  const raw = process.argv.slice(2).map(path => readFileSync(path));
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const result = planArticleShotsV2(JSON.parse(decoder.decode(raw[0])), JSON.parse(decoder.decode(raw[1])));
  const response = canonicalJson({
    schemaVersion: "vera-article-shot-plan/v1", runtime: process.version,
    inputs: raw.map(bytes => `sha256:${createHash("sha256").update(bytes).digest("hex")}`),
    result,
  });
  if (Buffer.byteLength(response) > 16_000_000) throw new RangeError("Article shot plan exceeds the bridge limit");
  process.stdout.write(response);
  process.exitCode = result.ok ? 0 : 1;
} catch (error: unknown) {
  process.stderr.write(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
