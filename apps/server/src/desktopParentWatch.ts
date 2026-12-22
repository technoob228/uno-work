/**
 * The desktop's server must not outlive the desktop (22.12.2026).
 *
 * On quit the desktop sends SIGTERM and would send SIGKILL 2 s later, but it
 * is usually gone before that timer fires. A server whose graceful stop hangs
 * then stays behind: it keeps the same database open, takes the Telegram
 * connector away from the live server and receives answers of its old chats
 * that the person never sees. Until 21.12 such a server died by accident on
 * its first write to the closed stdout; the network guard made it survive that
 * too, logging every EPIPE into the same closed stream in an endless loop
 * (one core at 95 % all night on a real Mac).
 *
 * - {@link ignoreClosedOutput}: a closed stdout/stderr is not an error.
 * - {@link watchDesktopParent}: when the desktop is gone, stop — gracefully
 *   first, by force after {@link FORCE_EXIT_MS}.
 */
const POLL_MS = 1_000;
const FORCE_EXIT_MS = 5_000;

type OutputStream = Pick<NodeJS.WriteStream, "on">;

/** Nobody reads our output any more: drop it instead of throwing. */
export function ignoreClosedOutput(
  streams: ReadonlyArray<OutputStream> = [process.stdout, process.stderr],
): void {
  for (const stream of streams) stream.on("error", () => undefined);
}

/** Only the server the desktop spawned: not a headless, SSH or dev server. */
export function isDesktopChild(
  argv: ReadonlyArray<string> = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.ELECTRON_RUN_AS_NODE === "1" && argv.includes("--bootstrap-fd");
}

/**
 * macOS and Linux hand an orphan to another parent, so the parent id changes.
 * Windows keeps the old id: ask whether that process still exists.
 */
export function isParentGone(
  parentPid: number,
  currentPpid: () => number = () => process.ppid,
  signal: (pid: number, signal: 0) => unknown = (pid, zero) => process.kill(pid, zero),
): boolean {
  // Parent 1: the desktop was gone before this server had even started.
  if (parentPid === 1 || currentPpid() !== parentPid) return true;
  try {
    signal(parentPid, 0);
    return false;
  } catch (error) {
    // EPERM: it exists, we just may not signal it.
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

export interface DesktopParentWatchOptions {
  readonly pollMs?: number;
  readonly forceExitMs?: number;
}

/** Returns the uninstaller; does nothing for a server the desktop did not start. */
export function watchDesktopParent(options: DesktopParentWatchOptions = {}): () => void {
  if (!isDesktopChild()) return () => undefined;
  const parentPid = process.ppid;
  const timer = setInterval(() => {
    if (!isParentGone(parentPid)) return;
    clearInterval(timer);
    // Not unref'ed: it has to fire even when the graceful stop hangs.
    setTimeout(() => process.exit(0), options.forceExitMs ?? FORCE_EXIT_MS);
    process.kill(process.pid, "SIGTERM");
  }, options.pollMs ?? POLL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
