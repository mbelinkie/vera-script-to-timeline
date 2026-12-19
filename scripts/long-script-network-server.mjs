/* global performance */
// Preload ONLY in the disposable benchmark host. Measure the real request
// handler through response headers without changing production code or APIs.
import { channel } from "node:diagnostics_channel";

export function instrumentRequest({ request, response }, now = () => performance.now()) {
  if (!(request.method === "POST" && request.url === "/authoring/command") &&
      !(request.method === "PUT" && /^\/authoring\/projects\/[^/]+\/document$/u.test(request.url))) return;
  const start = now();
  const writeHead = response.writeHead;
  response.writeHead = function (...args) {
    this.setHeader("x-vera-benchmark-handler-ms", String(Math.max(0, now() - start).toFixed(3)));
    return writeHead.apply(this, args);
  };
}

// NODE_OPTIONS preloads this module in the fixture child only. Unit imports
// must not instrument their own process.
if (process.argv[1]?.endsWith("/fidelity-app-host.ts")) {
  channel("http.server.request.start").subscribe(message => instrumentRequest(message));
}
