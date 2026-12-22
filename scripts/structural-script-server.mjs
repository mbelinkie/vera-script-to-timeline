/* global performance */
// Test host only, independent of production routes and the #1819 network test.
import { channel } from "node:diagnostics_channel";

export function structuralRequestKind(path, method) {
  if (method === "POST" && path === "/authoring/command") return "command";
  if (method === "POST" && path === "/authoring/research-insert") return "clip";
  if (method === "POST" && /^\/authoring\/projects\/[^/]+\/sorting-trial$/u.test(path)) return "sorting";
  if (method === "POST" && /^\/authoring\/projects\/[^/]+\/document\/extras-operations$/u.test(path)) return "restore";
  if (method === "PUT" && /^\/authoring\/projects\/[^/]+\/document$/u.test(path)) return "save";
  return null;
}

export function instrumentStructuralRequest({ request, response }, clock = () => performance.now(),
  cpu = start => process.cpuUsage(start)) {
  if (!structuralRequestKind(request.url, request.method)) return;
  const start = clock(), cpuStart = cpu();
  const writeHead = response.writeHead;
  response.writeHead = function (...args) {
    const usage = cpu(cpuStart);
    // Request-window process CPU, not exclusive handler CPU: concurrent reads
    // and GC can contribute. Do not label this number as CPU self time.
    this.setHeader("x-vera-structural-process-cpu-ms", ((usage.user + usage.system) / 1000).toFixed(3));
    this.setHeader("x-vera-structural-handler-ms", (clock() - start).toFixed(3));
    return writeHead.apply(this, args);
  };
}

if (process.argv[1]?.endsWith("/fidelity-app-host.ts")) {
  channel("http.server.request.start").subscribe(message => instrumentStructuralRequest(message));
}
