/**
 * File transfers (`--get` and `--put`) for a bot's task on the person's
 * computer, alongside `botHands.ts`:
 * - same access gate as commands (open to bots, live pass, fresh signed
 *   helper, not stopped, host switch on, periodic re-check mid-transfer);
 * - closed paths (`closed-to-bots.json` plus shell startup, git config, hooks,
 *   and launch agents) are refused in both directions on both the named path
 *   and the resolved real path;
 * - the real path must stay inside the task's open folders (`rootsHere`);
 * - only regular files (never folders, devices, or sockets), up to
 *   `MAX_FILE_BYTES` (50 MiB), streamed via temp files;
 * - binary files pass byte-for-byte; UTF-8 text files pass through the same
 *   secret redactor as `look read`;
 * - every transfer (and refusal) is recorded in the journal here and on the
 *   person's computer.
 *
 * @module myComputer/botHandsFiles
 */
import { randomBytes } from "node:crypto";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";

import { commandLine, macSideRefusal, MAC_SIDE_REFUSALS } from "../chatRequests/macSide.ts";
import { createSecretRedactor, redactOnboardingText } from "../onboarding/secretRedactor.ts";
import { inspectArchiveForBot } from "./botHandsArchive.ts";
import type { BotHandsDeps } from "./botHands.ts";
import { rootsHere } from "./botLook.ts";
import type { BotPass } from "./botPass.ts";
import { closedToBots } from "./closedToBots.ts";
import { MAX_FILE_BYTES, MyComputerFailure } from "./myComputerCore.ts";
import { STOPPED_MESSAGE } from "./trust/decide.ts";
import {
  displayPath,
  expandHome,
  isInside,
  normalizePosix,
  sensitivePath,
} from "./trust/pathPolicy.ts";
import { parseResolverOutput, resolverCommand } from "./trust/resolver.ts";
import { shQuote } from "./workspaceTools.ts";

const PER_TASK = 4;
const IN_ALL = 12;
const ACCESS_CHECK_MS = 10_000;
const RESOLVER_TIMEOUT_MS = 15_000;
const RESOLVER_OUTPUT_BYTES = 1024 * 1024;
const REMOTE_OP_TIMEOUT_MS = 15_000;
const REMOTE_CLEANUP_TIMEOUT_MS = 5_000;
const MAX_PATH_CHARS = 4_096;
/** Whole-file redaction threshold; larger UTF-8 files are redacted in line-aligned batches. */
const WHOLE_TEXT_REDACT_BYTES = 4 * 1024 * 1024;
const TEXT_BATCH_BYTES = 2 * 1024 * 1024;

/** Marker in commit/cleanup shell commands so helper test fixtures can recognize them. */
export const BOT_PUT_COMMIT_MARKER = "__uno_bot_put_commit__";
export const BOT_PUT_CLEANUP_MARKER = "__uno_bot_put_rm__";

const COMMIT_NO_OVERWRITE_SCRIPT = String.raw`
tmp=$1; dst=$2
if [ -L "$dst" ]; then exit 22; fi
if [ -e "$dst" ]; then
  if [ ! -f "$dst" ]; then exit 23; fi
  exit 20
fi
if ln -- "$tmp" "$dst" 2>/dev/null; then
  rm -f -- "$tmp"
  exit 0
fi
if [ -L "$dst" ]; then exit 22; fi
if [ -e "$dst" ]; then
  if [ ! -f "$dst" ]; then exit 23; fi
  exit 20
fi
mv -n -- "$tmp" "$dst" 2>/dev/null || exit 21
if [ -e "$tmp" ]; then exit 20; fi
`.trim();

const COMMIT_FORCE_SCRIPT = String.raw`
tmp=$1; dst=$2
if [ -L "$dst" ]; then exit 22; fi
if [ -e "$dst" ]; then
  if [ ! -f "$dst" ]; then exit 23; fi
  mode=$(stat -c '%a' -- "$dst" 2>/dev/null || true)
  case "$mode" in
    [0-7][0-7][0-7]|[0-7][0-7][0-7][0-7]) ;;
    *) mode=$(stat -f '%Lp' -- "$dst" 2>/dev/null || true) ;;
  esac
  case "$mode" in
    [0-7][0-7][0-7]|[0-7][0-7][0-7][0-7]) chmod "$mode" "$tmp" || exit 24 ;;
  esac
fi
mv -f -- "$tmp" "$dst"
`.trim();

/** Extra startup, hook, and autostart locations closed to bot file transfers. */
const AUTO_RUN_HOME: ReadonlyArray<string> = [
  ".zlogout",
  ".bash_login",
  ".bash_logout",
  ".kshrc",
  ".cshrc",
  ".tcshrc",
  ".login",
  ".logout",
  ".xinitrc",
  ".xsession",
  ".xprofile",
  ".inputrc",
  ".vimrc",
  ".exrc",
  ".config/autostart",
  ".config/systemd",
  ".config/direnv",
];

const AUTO_RUN_ANYWHERE: ReadonlyArray<string> = [".husky", ".direnv", ".vscode/tasks.json"];

const AUTO_RUN_ABSOLUTE: ReadonlyArray<string> = [
  "/library/launchagents",
  "/library/launchdaemons",
  "/system/library/launchagents",
  "/system/library/launchdaemons",
  "/etc/cron.d",
  "/etc/crontab",
  "/var/spool/cron",
  "/private/etc/cron.d",
  "/private/etc/crontab",
];

export type BotFileGetResult =
  | {
      readonly state: "done";
      readonly path: string;
      readonly tempFile: string;
      readonly bytes: number;
      readonly redacted: boolean;
      readonly cleanup: () => Promise<void>;
    }
  | { readonly state: "refused"; readonly status: number; readonly message: string };

export type BotFilePutResult =
  | { readonly state: "done"; readonly path: string; readonly bytes: number }
  | { readonly state: "refused"; readonly status: number; readonly message: string };

export interface BotHandsFiles {
  readonly get: (pass: BotPass, input: { readonly path: string }) => Promise<BotFileGetResult>;
  readonly put: (
    pass: BotPass,
    input: {
      readonly path: string;
      readonly localFile: string;
      readonly size: number;
      readonly force: boolean;
    },
  ) => Promise<BotFilePutResult>;
}

class FileRefusal extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const foldName = (value: string) =>
  normalizePosix(value).normalize("NFC").toLowerCase().replaceAll("ſ", "s");

const samePath = (a: string, b: string, caseInsensitive: boolean): boolean => {
  const na = normalizePosix(a).normalize("NFC");
  const nb = normalizePosix(b).normalize("NFC");
  return caseInsensitive ? na.toLowerCase() === nb.toLowerCase() : na === nb;
};

/**
 * What closes `absPath` to bot file get/put, or null when open.
 * Covers secrets (`closed-to-bots.json`), sensitive write targets (`pathPolicy.ts`),
 * and additional startup, hook, and autostart locations in both directions.
 */
export function closedBotFilePath(absPath: string, home: string): string | null {
  const norm = normalizePosix(absPath).normalize("NFC");
  const normHome = normalizePosix(home).normalize("NFC");
  const closed = closedToBots(norm, normHome);
  if (closed !== null) return closed;

  const sensitive = sensitivePath(norm, "write", {
    home: normHome,
    allowed: [],
    caseInsensitive: true,
  });
  if (sensitive !== null) return sensitive;

  const full = foldName(norm);
  const root = foldName(normHome);
  const absHit = AUTO_RUN_ABSOLUTE.find((entry) => isInside(full, entry));
  if (absHit !== undefined) return absHit;

  let rest = full;
  if (root !== "/" && isInside(full, root)) {
    rest = full.slice(root.length);
    const homeHit = AUTO_RUN_HOME.find((entry) => isInside(rest, `/${entry}`));
    if (homeHit !== undefined) return `~/${homeHit}`;
  }
  const anywhereHit = AUTO_RUN_ANYWHERE.find((entry) => `${rest}/`.includes(`/${entry}/`));
  return anywhereHit ?? null;
}

const newTempPath = (prefix: string) =>
  path.join(os.tmpdir(), `${prefix}-${process.pid}-${randomBytes(8).toString("hex")}.tmp`);

async function redactTextTempFile(
  tempFile: string,
  size: number,
): Promise<{ readonly bytes: number; readonly redacted: boolean }> {
  if (size === 0) return { bytes: 0, redacted: false };
  if (size <= WHOLE_TEXT_REDACT_BYTES) {
    const rawText = await fsp.readFile(tempFile, "utf8");
    const result = redactOnboardingText(rawText);
    if (result.redactedCount === 0) return { bytes: size, redacted: false };
    const next = Buffer.from(result.text, "utf8");
    await fsp.writeFile(tempFile, next, { mode: 0o600 });
    return { bytes: next.length, redacted: true };
  }

  // Large UTF-8 files: process in line-aligned batches so memory stays bounded.
  const outTemp = newTempPath("uno-bot-redact");
  const reader = await fsp.open(tempFile, "r");
  const writer = await fsp.open(outTemp, "wx", 0o600);
  let outBytes = 0;
  let redacted = false;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const buf = Buffer.allocUnsafe(256 * 1024);
    let pending = "";
    const flush = async (text: string) => {
      if (!text) return;
      const res = redactOnboardingText(text);
      if (res.redactedCount > 0) redacted = true;
      const chunk = Buffer.from(res.text, "utf8");
      await writer.write(chunk);
      outBytes += chunk.length;
    };
    for (;;) {
      const { bytesRead } = await reader.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      pending += decoder.decode(buf.subarray(0, bytesRead), { stream: true });
      if (Buffer.byteLength(pending, "utf8") >= TEXT_BATCH_BYTES) {
        const lastNl = pending.lastIndexOf("\n");
        if (lastNl >= 0) {
          await flush(pending.slice(0, lastNl + 1));
          pending = pending.slice(lastNl + 1);
        } else {
          await flush(pending);
          pending = "";
        }
      }
    }
    pending += decoder.decode();
    await flush(pending);
  } catch (cause) {
    await writer.close().catch(() => undefined);
    await reader.close().catch(() => undefined);
    await fsp.unlink(outTemp).catch(() => undefined);
    throw cause;
  }
  await writer.close();
  await reader.close();
  if (!redacted) {
    await fsp.unlink(outTemp).catch(() => undefined);
    return { bytes: size, redacted: false };
  }
  await fsp.rename(outTemp, tempFile);
  return { bytes: outBytes, redacted: true };
}

export function makeBotHandsFiles(deps: BotHandsDeps): BotHandsFiles {
  const { core, trust } = deps.api;
  const now = deps.now ?? Date.now;
  let activeAll = 0;
  const activeByPass = new Map<string, number>();

  const acquireSlot = (passId: string): boolean => {
    const mine = activeByPass.get(passId) ?? 0;
    if (activeAll >= IN_ALL || mine >= PER_TASK) return false;
    activeAll += 1;
    activeByPass.set(passId, mine + 1);
    return true;
  };

  const releaseSlot = (passId: string) => {
    activeAll = Math.max(0, activeAll - 1);
    const mine = (activeByPass.get(passId) ?? 1) - 1;
    if (mine <= 0) activeByPass.delete(passId);
    else activeByPass.set(passId, mine);
  };

  const access = async (pass: BotPass, options?: { readonly home?: string | undefined }) => {
    if ((await trust.paused())?.reason === "stopped") throw new FileRefusal(403, STOPPED_MESSAGE);
    if (pass.expiresAt <= now()) {
      throw new FileRefusal(
        403,
        "This task's time on the computer is over. Don't look for another way: say so in one sentence.",
      );
    }
    const status = await core.status();
    const computer = status.enabled
      ? status.computers.find((one) => one.id === pass.computerId)
      : undefined;
    const meta = core.meta()?.computers.get(pass.computerId);
    const bots = meta?.bots;
    if (computer === undefined || bots === undefined || !bots.on || bots.folders.length === 0) {
      throw new FileRefusal(
        403,
        "The person closed this computer to bots. Nothing runs there. Say so in one sentence; don't try another way.",
      );
    }
    if (meta?.signedFrames !== true) {
      throw new FileRefusal(
        403,
        "The Uno helper on this computer is too old for this. It updates by itself while the computer is on.",
      );
    }
    if (meta.trustsThisBox === false) {
      throw new FileRefusal(403, "This computer does not trust this cloud computer.");
    }
    if (options?.home !== undefined) {
      const caseInsensitive = computer.os !== "linux";
      const roots = rootsHere(pass.folders, bots.folders, options.home, caseInsensitive);
      if (roots.length === 0) {
        throw new FileRefusal(
          403,
          "The person closed these folders to bots. Nothing runs there. Say so in one sentence; don't try another way.",
        );
      }
      return { computer, roots };
    }
    return { computer, roots: null };
  };

  const resolveOnComputer = async (
    computerId: string,
    paths: ReadonlyArray<string>,
    signal: AbortSignal,
  ) => {
    const request = { paths, probes: [] as ReadonlyArray<string> };
    for (let attempt = 0; attempt < 2 && !signal.aborted; attempt += 1) {
      const out = await core
        .exec(
          {
            computerId,
            cmd: resolverCommand(request),
            quiet: true,
            timeoutMs: RESOLVER_TIMEOUT_MS,
            maxOutputBytes: RESOLVER_OUTPUT_BYTES,
          },
          signal,
        )
        .then((res) => (res.exitCode === 0 && res.cutBytes === 0 ? res.text : null))
        .catch(() => null);
      if (out !== null) {
        const facts = parseResolverOutput(out, request);
        if (facts !== null) return facts;
      }
    }
    return null;
  };

  const prepareTransfer = async (
    pass: BotPass,
    rawPath: string,
    kind: "read" | "write",
    sizeNote: number | null,
    signal: AbortSignal,
    onHome: (home: string) => void,
  ) => {
    const trimmed = rawPath.trim();
    if (
      trimmed.length === 0 ||
      trimmed.length > MAX_PATH_CHARS ||
      // oxlint-disable-next-line no-control-regex -- resolver reads one path per line
      /[\u0000-\u001f]/.test(trimmed)
    ) {
      throw new FileRefusal(400, "Give a valid file path on the computer.");
    }
    if (trimmed.endsWith("/")) {
      throw new FileRefusal(400, "Give a file path, not a folder.");
    }

    const { computer } = await access(pass);
    const who = `Bot “${pass.botName}”`;
    const threadId = `bot:${pass.botId}`;
    const redactor = createSecretRedactor();
    const initialSummary = redactor.redact(
      sizeNote === null ? trimmed : `${trimmed} (${sizeNote} bytes)`,
    );

    const macState = await deps.macSide.state(computer.id).catch(() => null);
    if (macState === null) throw new FileRefusal(403, MAC_SIDE_REFUSALS.unchecked(computer.name));
    const off = macSideRefusal(macState, computer.name);
    if (off !== null) throw new FileRefusal(403, off);

    const logThere = async (
      summary: string,
      outcome: "ran" | "refused",
      tier: string,
      reason?: string,
    ) => {
      if (macState.kind !== "present") return;
      await deps.macSide.log(
        computer.id,
        commandLine({
          kind,
          summary,
          outcome,
          tier,
          reason,
          threadTitle: who,
          threadId,
          at: new Date(now()),
        }),
      );
    };

    const refuse = async (
      status: number,
      tier: "blocked" | "free" | "chat" | "ask" | "always",
      reason: string,
      message: string,
      summary = initialSummary,
    ): Promise<never> => {
      await logThere(summary, "refused", tier, reason).catch(() => undefined);
      await core.refused({
        computerId: computer.id,
        kind,
        summary,
        threadId,
        threadTitle: who,
        tier,
        reason,
      });
      throw new FileRefusal(status, message);
    };

    const info = await core.info(computer.id, signal);
    const home = typeof info["home"] === "string" ? info["home"] : "";
    if (!home.startsWith("/") || home === "/") {
      throw new FileRefusal(403, "Bot file transfers work on macOS and Linux.");
    }
    onHome(home);
    const checked = await access(pass, { home });
    const roots = checked.roots!;
    const caseInsensitive = computer.os !== "linux";

    const expanded = expandHome(trimmed, home);
    if (expanded === null || !expanded.startsWith("/")) {
      return refuse(
        400,
        "blocked",
        "path is not absolute or under ~/",
        "Give an absolute or ~/ file path on the computer.",
      );
    }

    const named = normalizePosix(expanded);
    const namedClosed = closedBotFilePath(named, home);
    if (namedClosed !== null) {
      return refuse(
        403,
        "blocked",
        `closed to bots (${namedClosed})`,
        `This path is closed to bots: ${namedClosed}. Don't try another way.`,
      );
    }

    const facts = await resolveOnComputer(computer.id, [...roots, expanded], signal);
    if (facts === null) {
      return refuse(
        403,
        "blocked",
        "could not verify file path",
        "Couldn't verify the file path on this computer, so nothing ran. Try again in a moment.",
      );
    }
    const realHome = facts.home;
    const realTarget = facts.real.get(expanded) ?? null;
    const realRoots = roots
      .map((root) => facts.real.get(root) ?? null)
      .filter((root): root is string => root !== null);
    if (realTarget === null || realRoots.length === 0) {
      return refuse(
        403,
        "blocked",
        "could not resolve file path",
        "Couldn't resolve the file path on this computer, so nothing ran.",
      );
    }

    const realClosed = closedBotFilePath(realTarget, realHome);
    if (realClosed !== null) {
      return refuse(
        403,
        "blocked",
        `closed to bots (${realClosed})`,
        `This path is closed to bots: ${realClosed}. Don't try another way.`,
      );
    }

    if (!realRoots.some((root) => isInside(realTarget, root, caseInsensitive))) {
      return refuse(
        403,
        "blocked",
        "outside open folders",
        "This file is outside the folders open to bots on this computer.",
      );
    }
    if (realRoots.some((root) => samePath(realTarget, root, caseInsensitive))) {
      return refuse(403, "blocked", "target is a folder", "This is a folder, not a file.");
    }

    const shown = redactor.redact(displayPath(realTarget, realHome));
    const finalSummary = sizeNote === null ? shown : `${shown} (${sizeNote} bytes)`;
    return {
      computer,
      home,
      realHome,
      expanded,
      roots,
      caseInsensitive,
      realTarget,
      shown,
      summary: finalSummary,
      who,
      threadId,
      logThere: (outcome: "ran" | "refused", tier: string, reason?: string) =>
        logThere(finalSummary, outcome, tier, reason),
      refuse: (
        status: number,
        tier: "blocked" | "free" | "chat" | "ask" | "always",
        reason: string,
        message: string,
      ) => refuse(status, tier, reason, message, finalSummary),
    };
  };

  /**
   * Re-resolves the target path and open roots after reading (or right before
   * committing a write) so any change to the target path during the transfer
   * causes a refusal rather than releasing or replacing the wrong file.
   */
  const verifyResolvedPath = async (
    ctx: Awaited<ReturnType<typeof prepareTransfer>>,
    signal: AbortSignal,
    mode: "read" | "write",
  ) => {
    const toCheck =
      ctx.realTarget === ctx.expanded
        ? [...ctx.roots, ctx.expanded]
        : [...ctx.roots, ctx.expanded, ctx.realTarget];
    const facts = await resolveOnComputer(ctx.computer.id, toCheck, signal);
    if (facts === null) {
      return ctx.refuse(
        403,
        "blocked",
        "could not verify file path",
        "Couldn't verify the file path on this computer, so nothing was completed.",
      );
    }
    const realHome = facts.home;
    const afterExpanded = facts.real.get(ctx.expanded) ?? null;
    const afterTarget = facts.real.get(ctx.realTarget) ?? null;
    const realRoots = ctx.roots
      .map((root) => facts.real.get(root) ?? null)
      .filter((root): root is string => root !== null);
    const matchesPrev =
      afterExpanded !== null &&
      afterTarget !== null &&
      samePath(afterExpanded, ctx.realTarget, ctx.caseInsensitive) &&
      samePath(afterTarget, ctx.realTarget, ctx.caseInsensitive);
    const closed = afterTarget === null ? "unresolvable" : closedBotFilePath(afterTarget, realHome);
    const inside =
      afterTarget !== null &&
      realRoots.some((root) => isInside(afterTarget, root, ctx.caseInsensitive)) &&
      !realRoots.some((root) => samePath(afterTarget, root, ctx.caseInsensitive));
    if (!matchesPrev || closed !== null || !inside) {
      return ctx.refuse(
        403,
        "blocked",
        "path changed during transfer",
        mode === "read"
          ? "The file path changed during the transfer, so nothing was released."
          : "The destination path changed before the file could be saved.",
      );
    }
  };

  const withWatcher = async <T>(
    pass: BotPass,
    runBody: (signal: AbortSignal, onHome: (home: string) => void) => Promise<T>,
  ): Promise<T> => {
    const abort = new AbortController();
    let knownHome: string | undefined;
    const watch = setInterval(() => {
      void (async () => {
        const checked = await access(
          pass,
          knownHome === undefined ? undefined : { home: knownHome },
        );
        const macState = await deps.macSide.state(checked.computer.id).catch(() => null);
        if (macState !== null) {
          const off = macSideRefusal(macState, checked.computer.name);
          if (off !== null) throw new FileRefusal(403, off);
        }
      })().catch((cause: unknown) => {
        if (cause instanceof FileRefusal) abort.abort(cause);
      });
    }, deps.accessCheckMs ?? ACCESS_CHECK_MS);
    try {
      return await runBody(abort.signal, (home) => {
        knownHome = home;
      });
    } catch (cause) {
      if (abort.signal.aborted && !(cause instanceof FileRefusal)) {
        if (abort.signal.reason instanceof FileRefusal) throw abort.signal.reason;
      }
      throw cause;
    } finally {
      clearInterval(watch);
    }
  };

  const mapError = async (
    cause: unknown,
  ): Promise<{ readonly state: "refused"; readonly status: number; readonly message: string }> => {
    if (cause instanceof FileRefusal) {
      return { state: "refused", status: cause.status, message: cause.message };
    }
    if (cause instanceof MyComputerFailure) {
      if (cause.kind === "too-large") {
        return { state: "refused", status: 413, message: cause.message };
      }
      if (cause.kind === "cancelled") {
        const stopped = (await trust.paused().catch(() => null))?.reason === "stopped";
        if (stopped) return { state: "refused", status: 403, message: STOPPED_MESSAGE };
      }
      if (cause.code === "not_found") {
        return { state: "refused", status: 404, message: cause.message };
      }
      return { state: "refused", status: 403, message: cause.message };
    }
    return {
      state: "refused",
      status: 500,
      message: cause instanceof Error ? cause.message : String(cause),
    };
  };

  return {
    get: async (pass, input) => {
      if (!acquireSlot(pass.id)) {
        return {
          state: "refused",
          status: 429,
          message: "Too many file transfers of this task run already. Wait for one to finish.",
        };
      }
      let tempFile: string | null = null;
      const cleanupTemp = async () => {
        if (tempFile === null) return;
        const target = tempFile;
        tempFile = null;
        await fsp.unlink(target).catch(() => undefined);
      };
      try {
        return await withWatcher(pass, async (signal, onHome) => {
          const checkAborted = () => {
            if (!signal.aborted) return;
            if (signal.reason instanceof FileRefusal) throw signal.reason;
            throw new FileRefusal(403, "Stopped before it finished.");
          };
          const ctx = await prepareTransfer(pass, input.path, "read", null, signal, onHome);
          checkAborted();

          const stat = await core.stat(
            { computerId: ctx.computer.id, path: ctx.realTarget },
            signal,
          );
          if (stat["exists"] !== true) {
            return ctx.refuse(404, "free", "file not found", "No such file on this computer.");
          }
          if (stat["kind"] !== "file") {
            const msg =
              stat["kind"] === "dir"
                ? "This is a folder, not a file."
                : "Only regular files can be copied (not a folder, device, or socket).";
            return ctx.refuse(403, "blocked", "not a regular file", msg);
          }
          const statSize = typeof stat["size"] === "number" ? stat["size"] : null;
          if (statSize !== null && statSize > MAX_FILE_BYTES) {
            return ctx.refuse(
              413,
              "free",
              "file exceeds 50 MiB limit",
              `This file is ${statSize} bytes; up to ${MAX_FILE_BYTES} bytes (50 MiB) can be copied at once.`,
            );
          }

          checkAborted();
          const logged = await ctx.logThere("ran", "free").then(
            () => true,
            () => false,
          );
          if (!logged) {
            return ctx.refuse(
              403,
              "free",
              "the log there couldn't be written",
              MAC_SIDE_REFUSALS.unlogged(ctx.computer.name),
            );
          }

          tempFile = newTempPath("uno-bot-get");
          const fh = await fsp.open(tempFile, "wx", 0o600);
          let totalBytes = 0;
          let isText = true;
          const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
          try {
            await core.read(
              {
                computerId: ctx.computer.id,
                path: ctx.realTarget,
                maxBytes: MAX_FILE_BYTES + 1,
                threadId: ctx.threadId,
                trust: { tier: "free", threadTitle: ctx.who },
                summary: ctx.summary,
                onChunk: async (chunk) => {
                  checkAborted();
                  if (totalBytes + chunk.length > MAX_FILE_BYTES) {
                    throw new FileRefusal(
                      413,
                      `This file is over ${MAX_FILE_BYTES} bytes (50 MiB).`,
                    );
                  }
                  if (isText) {
                    if (chunk.includes(0)) {
                      isText = false;
                    } else {
                      try {
                        decoder.decode(chunk, { stream: true });
                      } catch {
                        isText = false;
                      }
                    }
                  }
                  await fh.write(chunk);
                  totalBytes += chunk.length;
                },
              },
              signal,
            );
            if (isText) {
              try {
                decoder.decode();
              } catch {
                isText = false;
              }
            }
          } finally {
            await fh.close().catch(() => undefined);
          }

          checkAborted();
          // Final access and resolved-path checks before releasing bytes.
          await access(pass, { home: ctx.home });
          const macAfter = await deps.macSide.state(ctx.computer.id).catch(() => null);
          if (macAfter !== null) {
            const offAfter = macSideRefusal(macAfter, ctx.computer.name);
            if (offAfter !== null) throw new FileRefusal(403, offAfter);
          }
          await verifyResolvedPath(ctx, signal, "read");

          const archiveRefusal = await inspectArchiveForBot(
            tempFile,
            totalBytes,
            ctx.realHome,
            closedBotFilePath,
          );
          if (archiveRefusal !== null) {
            return ctx.refuse(403, "blocked", archiveRefusal.reason, archiveRefusal.message);
          }

          let finalBytes = totalBytes;
          let redacted = false;
          if (isText && totalBytes > 0) {
            const cleaned = await redactTextTempFile(tempFile, totalBytes);
            finalBytes = cleaned.bytes;
            redacted = cleaned.redacted;
          }

          const readyFile = tempFile;
          // Caller owns cleanup once we hand over the temp file.
          tempFile = null;
          let cleanedUp = false;
          return {
            state: "done" as const,
            path: ctx.shown,
            tempFile: readyFile,
            bytes: finalBytes,
            redacted,
            cleanup: async () => {
              if (cleanedUp) return;
              cleanedUp = true;
              await fsp.unlink(readyFile).catch(() => undefined);
            },
          };
        });
      } catch (cause) {
        await cleanupTemp();
        return mapError(cause);
      } finally {
        releaseSlot(pass.id);
      }
    },

    put: async (pass, input) => {
      if (input.size < 0 || input.size > MAX_FILE_BYTES) {
        return {
          state: "refused",
          status: 413,
          message: `This file is ${input.size} bytes; up to ${MAX_FILE_BYTES} bytes (50 MiB) can be copied at once.`,
        };
      }
      if (!acquireSlot(pass.id)) {
        return {
          state: "refused",
          status: 429,
          message: "Too many file transfers of this task run already. Wait for one to finish.",
        };
      }
      try {
        return await withWatcher(pass, async (signal, onHome) => {
          const checkAborted = () => {
            if (!signal.aborted) return;
            if (signal.reason instanceof FileRefusal) throw signal.reason;
            throw new FileRefusal(403, "Stopped before it finished.");
          };
          const ctx = await prepareTransfer(pass, input.path, "write", input.size, signal, onHome);
          checkAborted();

          const stat = await core.stat(
            { computerId: ctx.computer.id, path: ctx.realTarget },
            signal,
          );
          if (stat["exists"] === true) {
            if (stat["kind"] !== "file") {
              const msg =
                stat["kind"] === "dir"
                  ? "Target path is a folder, not a file."
                  : "Target path is not a regular file.";
              return ctx.refuse(403, "blocked", "target is not a regular file", msg);
            }
            if (!input.force) {
              return ctx.refuse(
                409,
                "chat",
                "file already exists",
                `${ctx.shown} already exists on this computer (pass --force to overwrite).`,
              );
            }
          }

          checkAborted();
          const logged = await ctx.logThere("ran", "chat").then(
            () => true,
            () => false,
          );
          if (!logged) {
            return ctx.refuse(
              403,
              "chat",
              "the log there couldn't be written",
              MAC_SIDE_REFUSALS.unlogged(ctx.computer.name),
            );
          }

          const targetDir = path.posix.dirname(ctx.realTarget);
          const tmpName = `.uno-put-${randomBytes(8).toString("hex")}.tmp`;
          const remoteTmp = targetDir === "/" ? `/${tmpName}` : `${targetDir}/${tmpName}`;
          let staged = false;
          const cleanupRemoteTmp = async () => {
            if (!staged) return;
            staged = false;
            const rmCmd = [
              "/bin/sh",
              "-c",
              shQuote('rm -f -- "$1"'),
              BOT_PUT_CLEANUP_MARKER,
              shQuote(remoteTmp),
            ].join(" ");
            await core
              .exec({
                computerId: ctx.computer.id,
                cmd: rmCmd,
                quiet: true,
                timeoutMs: REMOTE_CLEANUP_TIMEOUT_MS,
                maxOutputBytes: 4_096,
              })
              .catch(() => undefined);
          };

          const fh = await fsp.open(input.localFile, "r");
          try {
            staged = true;
            await core.write(
              {
                computerId: ctx.computer.id,
                path: remoteTmp,
                data: Buffer.alloc(0),
                totalBytes: input.size,
                nextChunk: async (offset, length) => {
                  checkAborted();
                  if (length <= 0) return Buffer.alloc(0);
                  const buf = Buffer.allocUnsafe(length);
                  const { bytesRead } = await fh.read(buf, 0, length, offset);
                  return bytesRead === length ? buf : buf.subarray(0, bytesRead);
                },
                mkdirs: true,
                threadId: ctx.threadId,
                trust: { tier: "chat", threadTitle: ctx.who },
                summary: ctx.summary,
              },
              signal,
            );

            checkAborted();
            await access(pass, { home: ctx.home });
            const macAfter = await deps.macSide.state(ctx.computer.id).catch(() => null);
            if (macAfter !== null) {
              const offAfter = macSideRefusal(macAfter, ctx.computer.name);
              if (offAfter !== null) throw new FileRefusal(403, offAfter);
            }
            await verifyResolvedPath(ctx, signal, "write");

            const commitCmd = [
              "/bin/sh",
              "-c",
              shQuote(input.force ? COMMIT_FORCE_SCRIPT : COMMIT_NO_OVERWRITE_SCRIPT),
              BOT_PUT_COMMIT_MARKER,
              shQuote(remoteTmp),
              shQuote(ctx.realTarget),
            ].join(" ");
            const committed = await core.exec(
              {
                computerId: ctx.computer.id,
                cmd: commitCmd,
                quiet: true,
                timeoutMs: REMOTE_OP_TIMEOUT_MS,
                maxOutputBytes: 4_096,
              },
              signal,
            );
            if (committed.exitCode === 0) {
              staged = false;
            } else if (committed.exitCode === 20) {
              await cleanupRemoteTmp();
              return ctx.refuse(
                409,
                "chat",
                "file already exists",
                `${ctx.shown} already exists on this computer (pass --force to overwrite).`,
              );
            } else if (committed.exitCode === 22) {
              await cleanupRemoteTmp();
              return ctx.refuse(
                403,
                "blocked",
                "path changed during transfer",
                "The destination path changed before the file could be saved.",
              );
            } else if (committed.exitCode === 23) {
              await cleanupRemoteTmp();
              return ctx.refuse(
                403,
                "blocked",
                "target is not a regular file",
                "Target path is not a regular file.",
              );
            } else {
              await cleanupRemoteTmp();
              return ctx.refuse(
                500,
                "chat",
                "atomic save failed",
                "Couldn't finalize the file on this computer.",
              );
            }
          } catch (cause) {
            await cleanupRemoteTmp();
            throw cause;
          } finally {
            await fh.close().catch(() => undefined);
          }

          return { state: "done" as const, path: ctx.shown, bytes: input.size };
        });
      } catch (cause) {
        return mapError(cause);
      } finally {
        releaseSlot(pass.id);
      }
    },
  };
}
