import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { ClaudeSettings, CodexSettings, ThreadId } from "@t3tools/contracts";
import { Effect, Layer, Schema, Stream } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ServerConfig } from "../config.ts";
import { makeClaudeAdapter } from "../provider/Layers/ClaudeAdapter.ts";
import { makeCodexAdapter } from "../provider/Layers/CodexAdapter.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  buildFault,
  isComputerFault,
  noteAgentCliLaunch,
  resetAgentCliLaunchesForTest,
} from "./agentCliFaults.ts";
import {
  activeOwnCli,
  agentCliDir,
  type AgentCliKind,
  agentCliVersionDir,
  readAgentCliState,
  resetInstalledCliCacheForTest,
  writeAgentCliState,
} from "./agentCliStore.ts";

const sdk = (stderr: string) => `Claude Code process exited with code 1. stderr: ${stderr}`;

describe("buildFault", () => {
  it("blames the build for an argument it doesn't know, a file that can't run, a crash", () => {
    for (const text of [
      sdk("error: unknown option '--permission-prompt-tool'"),
      "Codex App Server exited with code 2.\nerror: unexpected argument '--config' found",
      "spawn ENOEXEC",
      sdk("/x/claude: error while loading shared libraries: libfoo.so.1"),
      "Claude Code process terminated by signal SIGSEGV",
      "Process interrupted due to receipt of signal: 'SIGILL'",
    ]) {
      expect(buildFault(text), text).not.toBeNull();
    }
  });

  it("blames nobody for a limit, a sign-in, a cancel, a model's error, memory or disk", () => {
    for (const text of [
      sdk("You've hit your limit · resets 3am"),
      sdk("Not logged in · Please run /login"),
      sdk("API Error: 529 overloaded_error"),
      sdk("No conversation found with session ID: 1"),
      "Claude Code process aborted by user",
      "Claude Code process terminated by signal SIGKILL",
      "Claude Code process terminated by signal SIGTERM",
      "Claude Code process terminated by signal SIGABRT",
      "spawn ENOMEM",
      sdk("error: unknown option '--x'\nENOSPC: no space left on device, write"),
      "spawn /gone/claude ENOENT",
    ]) {
      expect(buildFault(text), text).toBeNull();
    }
  });

  it("doesn't count an argument the person added in Settings", () => {
    expect(buildFault(sdk("error: unknown option '--my-flag=1'"), ["my-flag"])).toBeNull();
  });

  it("knows the computer's own trouble", () => {
    expect(isComputerFault("Error: Cannot allocate memory (os error 12)")).toBe(true);
    expect(isComputerFault("terminated by signal SIGHUP")).toBe(true);
    expect(isComputerFault("terminated by signal SIGSEGV")).toBe(false);
    expect(isComputerFault("it lists no models")).toBe(false);
  });
});

describe("after a switch", () => {
  let base: string;
  let root: string;
  const saved = { data: process.env.XDG_DATA_HOME, path: process.env.PATH };

  beforeEach(() => {
    resetAgentCliLaunchesForTest();
    resetInstalledCliCacheForTest();
    base = fs.mkdtempSync(nodePath.join(os.tmpdir(), "agent-cli-faults-"));
    root = nodePath.join(base, "uno-work", "agent-cli");
    process.env.XDG_DATA_HOME = base;
    const bin = nodePath.join(base, "bin");
    fs.mkdirSync(bin);
    for (const name of ["claude", "codex"]) {
      fs.writeFileSync(nodePath.join(bin, name), "#!/bin/sh\necho 1.0.0\n", { mode: 0o755 });
    }
    process.env.PATH = `${bin}:/usr/bin:/bin`;
  });

  afterEach(() => {
    if (saved.data === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = saved.data;
    process.env.PATH = saved.path;
    fs.rmSync(base, { recursive: true, force: true });
  });

  /** Our copies 1.1.0 (previous) and 1.2.0 (active), which does this when a chat starts it. */
  function ownCopies(kind: AgentCliKind, onStart: string): string {
    const dir = agentCliDir(kind, root);
    const record = (version: string, body: string) => {
      const inside = kind === "claude" ? "claude" : "vendor/any/bin/codex";
      const file = nodePath.join(agentCliVersionDir(dir, version), inside);
      fs.mkdirSync(nodePath.dirname(file), { recursive: true });
      fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      return { version, size: fs.statSync(file).size };
    };
    writeAgentCliState(dir, {
      previous: record("1.1.0", "exit 0"),
      active: record("1.2.0", onStart),
    });
    return dir;
  }

  it("goes back after two failed starts in a row, and only then", () => {
    const dir = ownCopies("claude", "exit 1");
    const { path } = activeOwnCli("claude", dir)!;
    expect(noteAgentCliLaunch("claude", path, "unknown option", { root })).toBeNull();
    expect(activeOwnCli("claude", dir)?.version).toBe("1.2.0");
    expect(noteAgentCliLaunch("claude", path, "unknown option", { root })).toBe("1.2.0");
    // The good one is the active one now, so the next update keeps it as the previous.
    expect(readAgentCliState(dir)).toMatchObject({
      active: { version: "1.1.0" },
      bad: { "1.2.0": expect.stringContaining("unknown option") },
    });
    expect(readAgentCliState(dir).previous).toBeUndefined();
  });

  it("throws nothing at the chat when going back can't be saved, and tries again", () => {
    const dir = ownCopies("claude", "exit 1");
    const { path } = activeOwnCli("claude", dir)!;
    noteAgentCliLaunch("claude", path, "unknown option", { root });
    // A file where the folder was: works for root too, unlike taking rights away.
    fs.renameSync(dir, `${dir}.away`);
    fs.writeFileSync(dir, "");
    expect(noteAgentCliLaunch("claude", path, "unknown option", { root })).toBeNull();
    fs.rmSync(dir);
    fs.renameSync(`${dir}.away`, dir);
    expect(noteAgentCliLaunch("claude", path, "unknown option", { root })).toBe("1.2.0");
  });

  it("leaves a version alone once it has started, and the person's CLI always", () => {
    const dir = ownCopies("claude", "exit 1");
    const { path } = activeOwnCli("claude", dir)!;
    noteAgentCliLaunch("claude", path, "unknown option", { root });
    noteAgentCliLaunch("claude", path, null, { root });
    for (let i = 0; i < 3; i += 1) {
      expect(noteAgentCliLaunch("claude", path, "unknown option", { root })).toBeNull();
      expect(noteAgentCliLaunch("claude", "claude", "unknown option", { root })).toBeNull();
    }
    expect(readAgentCliState(dir).bad).toBeUndefined();
  });

  it("counts new chats apart from continued ones", () => {
    const dir = ownCopies("claude", "exit 1");
    const { path } = activeOwnCli("claude", dir)!;
    noteAgentCliLaunch("claude", path, "unknown option", { root, mode: "new" });
    noteAgentCliLaunch("claude", path, null, { root, mode: "resume" });
    expect(noteAgentCliLaunch("claude", path, "unknown option", { root, mode: "new" })).toBe(
      "1.2.0",
    );
  });

  const layer = () =>
    ServerConfig.layerTest(base, base).pipe(
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(NodeServices.layer),
    );

  const start = (kind: AgentCliKind, id: string) =>
    Effect.gen(function* () {
      const input = {
        threadId: ThreadId.make(id),
        cwd: base,
        runtimeMode: "full-access" as const,
      };
      if (kind === "codex") {
        const adapter = yield* makeCodexAdapter(Schema.decodeSync(CodexSettings)({}), {
          environment: process.env,
        });
        yield* adapter.startSession(input).pipe(Effect.ignore);
        return;
      }
      const adapter = yield* makeClaudeAdapter(Schema.decodeSync(ClaudeSettings)({}), {
        environment: process.env,
      });
      yield* adapter.startSession(input);
      yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "session.exited"),
        Stream.runDrain,
      );
    }).pipe(Effect.scoped, Effect.provide(layer()), Effect.runPromise);

  const failing = {
    claude: `echo "error: unknown option '--setting-sources'" >&2; exit 1`,
    codex: `echo "error: unexpected argument '-c' found" >&2; exit 2`,
  } as const;

  it.each(["claude", "codex"] as const)("does so in real %s sessions", async (kind) => {
    const dir = ownCopies(kind, failing[kind]);
    await start(kind, "one");
    expect(activeOwnCli(kind, dir)?.version).toBe("1.2.0");
    await start(kind, "two");
    expect(activeOwnCli(kind, dir)?.version).toBe("1.1.0");
    expect(readAgentCliState(dir).bad).toHaveProperty(["1.2.0"]);
  });

  it("an answer that is only an error doesn't clear a version", async () => {
    const error = JSON.stringify({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: ["No conversation found with session ID: 1"],
      session_id: "1",
    });
    const turn = nodePath.join(base, "turn");
    const dir = ownCopies(
      "claude",
      `[ -f ${turn} ] && { rm ${turn}; echo '${error}'; exit 1; }\n${failing.claude}`,
    );
    await start("claude", "one");
    fs.writeFileSync(turn, "");
    await start("claude", "two");
    expect(activeOwnCli("claude", dir)?.version).toBe("1.2.0");
    await start("claude", "three");
    expect(activeOwnCli("claude", dir)?.version).toBe("1.1.0");
  });

  it.each(["claude", "codex"] as const)(
    "not for a %s that ends for another reason",
    async (kind) => {
      const dir = ownCopies(kind, `echo "Not logged in" >&2; exit 1`);
      for (const id of ["one", "two", "three"]) await start(kind, id);
      const killed = ownCopies(kind, "kill -KILL $$");
      for (const id of ["four", "five", "six"]) await start(kind, id);
      expect(killed).toBe(dir);
      expect(activeOwnCli(kind, dir)?.version).toBe("1.2.0");
    },
  );
});
