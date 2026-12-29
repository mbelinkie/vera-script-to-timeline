import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

try {
  if (process.version !== "v24.19.0") throw new Error("pinned Node v24.19.0 required");
  const directory = new URL("./", import.meta.url).href;
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    return nextResolve(context.parentURL?.startsWith(directory) && specifier.startsWith("./") && specifier.endsWith(".js")
      ? `${specifier.slice(0, -3)}.ts` : specifier, context);
  } });
  const { freezeRecordedConform } = await import("./recorded-conform-snapshot.ts");
  const { canonicalJson } = await import("./compiler-core.ts");
  hooks.deregister();
  const input = JSON.parse(readFileSync(0, "utf8")) as Parameters<typeof freezeRecordedConform>[0];
  process.stdout.write(canonicalJson(freezeRecordedConform(input)));
} catch (error: unknown) {
  process.stderr.write(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
