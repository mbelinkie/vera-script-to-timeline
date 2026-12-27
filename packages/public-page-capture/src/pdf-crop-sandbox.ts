import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdir, realpath, rmdir, statfs } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** A crop's whole parser tree, including inspection and startup, shares these limits. */
export const PDF_CROP_LIMITS = Object.freeze({
  wallMs: 10_000, cpuMs: 8_000, peakBytes: 512 * 1024 * 1024,
  outputBytes: 32 * 1024 * 1024, diagnosticBytes: 64 * 1024,
});

/** How long a finished command's process tree may take to disappear. */
const TREE_EXIT_MS = 500;

export class PdfCropRefusal extends Error {
  override readonly name = "PdfCropRefusal";
  constructor(readonly code: string) { super(`PDF crop refused: ${code}.`); }
}

export interface PdfCropUsage {
  readonly wallMs: number;
  readonly cpuMs: number;
  readonly peakBytes: number;
}

export interface PdfCropCommand {
  readonly tool: "pdfinfo" | "pdftoppm";
  readonly args: readonly string[];
  readonly input: Buffer;
  readonly outputLimit: number;
}

export interface PdfCropSession {
  execute(command: PdfCropCommand): Promise<{ stdout: Buffer; stderr: Buffer }>;
}

/** Trusted, provisioned worker port. Never accept this or its runtime identity
 * from an authored document. A receipt is returned only after tree teardown. */
export interface PdfCropSandbox {
  readonly runtimeDigest: string;
  run<T>(operation: (session: PdfCropSession) => Promise<T>, signal?: AbortSignal):
    Promise<{ result: T; usage: PdfCropUsage }>;
}

export function checkCropCancellation(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PdfCropRefusal("cancelled");
}

export function checkCropUsage(usage: PdfCropUsage): void {
  if (![usage.wallMs, usage.cpuMs, usage.peakBytes].every(v => Number.isFinite(v) && v > 0) ||
      !Number.isSafeInteger(usage.peakBytes) ||
      usage.wallMs > PDF_CROP_LIMITS.wallMs || usage.cpuMs > PDF_CROP_LIMITS.cpuMs ||
      usage.peakBytes > PDF_CROP_LIMITS.peakBytes) throw new PdfCropRefusal("resource_limit");
}

/** Values come from cgroup v2, not from the renderer or its stdout. */
function counter(value: string, key: string): number {
  const raw = new RegExp(`^${key} (\\d+)$`, "mu").exec(value)?.[1];
  const number = raw === undefined ? NaN : Number(raw);
  if (!Number.isSafeInteger(number) || number < 0) throw new PdfCropRefusal("sandbox_accounting_unavailable");
  return number;
}

/** Deployment must supply an immutable, qualified minimal root filesystem
 * (Poppler binaries, shared libraries and fonts only) and an exclusive delegated
 * cgroup v2 lane. No host filesystem, home, network or credentials are mounted.
 * This constructor never falls back to running a parser directly on the host. */
export interface LinuxPdfCropSandboxOptions {
  readonly runtimeRoot: string;
  readonly runtimeDigest: string;
  readonly bubblewrapPath: string;
  readonly delegatedCgroup: string;
}

export class LinuxPdfCropSandbox implements PdfCropSandbox {
  private active = false;
  private disabled = false;
  readonly runtimeDigest: string;

  constructor(private readonly options: LinuxPdfCropSandboxOptions) {
    this.runtimeDigest = options.runtimeDigest;
    if (!/^sha256:[a-f0-9]{64}$/u.test(this.runtimeDigest) ||
        ![options.runtimeRoot, options.bubblewrapPath, options.delegatedCgroup]
          .every(path => isAbsolute(path) && resolve(path) !== "/") ||
        !resolve(options.delegatedCgroup).startsWith("/sys/fs/cgroup/"))
      throw new PdfCropRefusal("sandbox_unavailable");
  }

  async run<T>(operation: (session: PdfCropSession) => Promise<T>, signal?: AbortSignal):
    Promise<{ result: T; usage: PdfCropUsage }> {
    checkCropCancellation(signal);
    if (this.disabled || process.platform !== "linux" || !process.getuid || process.getuid() === 0)
      throw new PdfCropRefusal("sandbox_unavailable");
    if (this.active) throw new PdfCropRefusal("renderer_busy");
    this.active = true;
    const start = performance.now();
    let directory: string | undefined;
    let child: ChildProcess | undefined;
    let refusal: PdfCropRefusal | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let ready = false;
    let outcome: { result: T; usage: PdfCropUsage } | undefined;
    let failure: PdfCropRefusal | undefined;
    const read = (name: string) => readFileSync(join(directory!, name), "utf8");
    const write = (name: string, value: string) => writeFileSync(join(directory!, name), value);
    const populated = () => counter(read("cgroup.events"), "populated");
    const cpuMs = () => counter(read("cpu.stat"), "usage_usec") / 1000;
    const peakBytes = () => {
      const raw = read("memory.peak").trim();
      if (!/^\d+$/u.test(raw) || !Number.isSafeInteger(Number(raw)))
        throw new PdfCropRefusal("sandbox_accounting_unavailable");
      return Number(raw);
    };
    const stop = (code: string) => {
      refusal ??= new PdfCropRefusal(code);
      // Kill a launcher which has not yet joined the cgroup as well as its tree.
      child?.kill("SIGKILL");
      if (ready) {
        try { write("cgroup.kill", "1"); } catch { this.disabled = true; }
      }
    };
    const cancel = () => stop("cancelled");
    const throwIfRefused = () => { if (refusal) throw refusal; };
    const enforce = () => {
      if (signal?.aborted) stop("cancelled");
      else if (performance.now() - start >= PDF_CROP_LIMITS.wallMs) stop("timeout");
      else if (ready) {
        try {
          // Leave headroom for scheduler/monitor jitter; the cgroup also
          // throttles aggregate CPU to 75% of one core and caps memory/swap.
          if (cpuMs() >= PDF_CROP_LIMITS.cpuMs - 250 ||
              peakBytes() > PDF_CROP_LIMITS.peakBytes || counter(read("memory.events"), "oom") > 0)
            stop("resource_limit");
        } catch { stop("sandbox_accounting_unavailable"); }
      }
    };
    try {
      if ((await statfs(this.options.delegatedCgroup)).type !== 0x63677270 ||
          await realpath(this.options.runtimeRoot) === "/" ||
          !((await realpath(this.options.delegatedCgroup)).startsWith("/sys/fs/cgroup/")))
        throw new PdfCropRefusal("sandbox_unavailable");
      // Atomic cross-process ownership of one render lane. A surviving cgroup
      // after a crash requires the host's explicit reconciliation, not removal
      // by a second worker. Never assign an existing directory to cleanup.
      const lane = join(this.options.delegatedCgroup, "vera-pdf-active");
      try { await mkdir(lane); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new PdfCropRefusal("renderer_busy");
        throw error;
      }
      directory = lane;
      write("memory.max", String(PDF_CROP_LIMITS.peakBytes));
      write("memory.swap.max", "0");
      write("memory.oom.group", "1");
      write("pids.max", "16");
      write("cpu.max", "75000 100000");
      if (read("memory.max").trim() !== String(PDF_CROP_LIMITS.peakBytes) || read("memory.swap.max").trim() !== "0" ||
          read("pids.max").trim() !== "16" || read("cpu.max").trim() !== "75000 100000")
        throw new PdfCropRefusal("sandbox_accounting_unavailable");
      // Verify that required controllers and tree-wide termination exist.
      write("cgroup.kill", "1");
      ready = true;
      signal?.addEventListener("abort", cancel, { once: true });
      timer = setInterval(enforce, 25);
      const session: PdfCropSession = {
        execute: async command => {
          enforce();
          throwIfRefused();
          if (child || populated() !== 0) throw new PdfCropRefusal("sandbox_tree_not_empty");
          if (command.tool !== "pdfinfo" && command.tool !== "pdftoppm") throw new PdfCropRefusal("sandbox_command_invalid");
          if (!Number.isSafeInteger(command.outputLimit) || command.outputLimit < 1 ||
              command.outputLimit > PDF_CROP_LIMITS.outputBytes) throw new PdfCropRefusal("resource_limit");
          const buffers: Buffer[][] = [[], []];
          const sizes = [0, 0];
          const limits = [command.outputLimit, PDF_CROP_LIMITS.diagnosticBytes];
          const args = ["--unshare-user", "--unshare-pid", "--unshare-net", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup",
            "--disable-userns", "--die-with-parent", "--new-session", "--clearenv",
            "--cap-drop", "ALL", "--ro-bind", this.options.runtimeRoot, "/", "--proc", "/proc",
            "--dev", "/dev", "--tmpfs", "/tmp", "--chdir", "/tmp", "--setenv", "LANG", "C",
            "--setenv", "HOME", "/tmp", "--", `/usr/bin/${command.tool}`, ...command.args];
          // The constant launcher joins the cgroup BEFORE executing any parser.
          // A host watchdog also stops this invocation if the JS monitor is
          // delayed. Its duration is the remaining *shared* crop budget.
          const remaining = Math.floor(PDF_CROP_LIMITS.wallMs - (performance.now() - start));
          if (remaining <= 0) throw new PdfCropRefusal("timeout");
          const launched = spawn("/bin/sh", ["-c", 'printf "%s\\n" "$$" > "$1/cgroup.procs" || exit 125; shift; exec "$@"',
            "vera-pdf", directory!, "/usr/bin/timeout", "--signal=KILL", `${remaining / 1000}s`,
            this.options.bubblewrapPath, ...args], { env: {}, stdio: "pipe", detached: true });
          child = launched;
          const collect = (index: number, chunk: Buffer) => {
            sizes[index] = sizes[index]! + chunk.length;
            if (sizes[index] > limits[index]!) stop("resource_limit");
            else buffers[index]!.push(chunk);
          };
          launched.stdout.on("data", (chunk: Buffer) => collect(0, chunk));
          launched.stderr.on("data", (chunk: Buffer) => collect(1, chunk));
          launched.stdin.on("error", () => { /* A refusing parser may close stdin. */ });
          const exit = await new Promise<number | null>((resolveExit, rejectExit) => {
            const hardDeadline = setTimeout(() => {
              stop("timeout");
              rejectExit(new PdfCropRefusal("sandbox_cleanup_failed"));
            }, remaining + 2000);
            launched.once("error", () => stop("sandbox_unavailable"));
            launched.once("close", code => { clearTimeout(hardDeadline); resolveExit(code); });
            launched.stdin.end(command.input);
          });
          child = undefined;
          // Bubblewrap can report its child's exit just before its namespace's
          // init is gone, and the kernel then ends every process left in that
          // namespace. Give only that teardown a moment; survivors still refuse.
          const drained = performance.now() + TREE_EXIT_MS;
          while (populated() !== 0 && performance.now() < drained) await delay(1);
          enforce();
          throwIfRefused();
          if (populated() !== 0) { stop("sandbox_tree_not_empty"); throw new PdfCropRefusal("sandbox_tree_not_empty"); }
          if (exit !== 0) throw new PdfCropRefusal("renderer_failed");
          return { stdout: Buffer.concat(buffers[0]!), stderr: Buffer.concat(buffers[1]!) };
        },
      };
      const result = await operation(session);
      enforce();
      throwIfRefused();
      const usage = { wallMs: performance.now() - start, cpuMs: cpuMs(), peakBytes: peakBytes() };
      checkCropUsage(usage);
      outcome = { result, usage };
    } catch (error) {
      failure = refusal ?? (error instanceof PdfCropRefusal ? error : new PdfCropRefusal("sandbox_unavailable"));
    } finally {
      if (timer) clearInterval(timer);
      signal?.removeEventListener("abort", cancel);
      try {
        if (directory) {
          if (ready) {
            child?.kill("SIGKILL");
            write("cgroup.kill", "1");
            const deadline = performance.now() + 2000;
            const launcherAlive = () => child !== undefined && child.exitCode === null && child.signalCode === null;
            while ((populated() !== 0 || launcherAlive()) && performance.now() < deadline) await delay(25);
            if (populated() !== 0 || launcherAlive()) {
              this.disabled = true;
              failure = new PdfCropRefusal("sandbox_cleanup_failed");
            }
          }
          await rmdir(directory);
        }
      } catch {
        this.disabled = true;
        failure = new PdfCropRefusal("sandbox_cleanup_failed");
      } finally { this.active = false; }
    }
    if (failure) throw failure;
    if (!outcome) throw new PdfCropRefusal("sandbox_unavailable");
    // Include successful teardown in the recorded wall time. An incomplete
    // teardown throws above and can never yield a publication receipt.
    const usage = { ...outcome.usage, wallMs: performance.now() - start };
    checkCropUsage(usage);
    checkCropCancellation(signal);
    return { result: outcome.result, usage };
  }
}
