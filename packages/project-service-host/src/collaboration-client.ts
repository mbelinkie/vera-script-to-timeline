import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { browserStructureValidator } from "@vera/contracts/authoring-v2-structure";

let client: Promise<string> | undefined;

/** The live script's browser client, built once per process. It holds no project or account data. */
export function collaborationClient(): Promise<string> {
  client ??= build({
    entryPoints: [fileURLToPath(new URL("./collaboration-browser.ts", import.meta.url))],
    bundle: true, platform: "browser", format: "esm", write: false, logLevel: "silent",
    alias: { "node:crypto": fileURLToPath(new URL("./collaboration-browser-crypto.ts", import.meta.url)) },
    plugins: [{
      name: "authoring-structure-validator",
      setup(builder) {
        builder.onResolve({ filter: new RegExp("authoring-v2-structure\\.js$") }, () =>
          ({ path: "script-document-v2", namespace: "authoring-schema" }));
        builder.onLoad({ filter: new RegExp("."), namespace: "authoring-schema" }, () => ({
          contents: browserStructureValidator(),
          resolveDir: fileURLToPath(new URL(".", import.meta.url)),
        }));
      },
    }],
  }).then((result) => result.outputFiles[0]!.text).catch((error: unknown) => {
    client = undefined;
    throw error;
  });
  return client;
}
