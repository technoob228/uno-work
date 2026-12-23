import {
  ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderSetupJobId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  makeHarnessSetupRunner,
  type HarnessSetupRunner,
  type HarnessSetupRunnerDeps,
} from "./HarnessSetupService.ts";
import type { HarnessProcessSpawnInput } from "./harnessProcess.ts";
import { ManagedNodeError } from "./npmRuntime.ts";

interface FakeProcess {
  readonly input: HarnessProcessSpawnInput;
  readonly stdin: string[];
  killed: boolean;
}

interface Harness {
  readonly runner: HarnessSetupRunner;
  readonly processes: FakeProcess[];
  readonly refreshed: string[];
  readonly storedKeys: string[];
  readonly latest: () => FakeProcess;
}

function makeHarness(overrides: Partial<HarnessSetupRunnerDeps> = {}): Harness {
  const processes: FakeProcess[] = [];
  const refreshed: string[] = [];
  const storedKeys: string[] = [];
  let counter = 0;

  const runner = makeHarnessSetupRunner({
    spawn: (input) => {
      const fake: FakeProcess = { input, stdin: [], killed: false };
      processes.push(fake);
      return {
        write: (data) => fake.stdin.push(data),
        endInput: () => {},
        kill: () => {
          fake.killed = true;
          input.onExit({ code: null, signal: "SIGTERM" });
        },
      };
    },
    platform: "linux",
    homeDir: "/home/unowork",
    baseEnv: { PATH: "/usr/bin" },
    locateNpm: async () => ({
      npm: "npm",
      binDir: undefined,
      globalWritable: false,
      managed: false,
    }),
    probeUvAvailable: async () => true,
    resolveCliEnvironment: async (driver) => ({
      binaryPath: driver === "codex" ? "codex" : "claude",
      env: { CODEX_HOME: "/home/unowork/.codex" },
    }),
    storeClaudeApiKey: async (apiKey) => {
      storedKeys.push(apiKey);
    },
    removeClaudeApiKey: async () => false,
    refreshProvider: async (driver) => {
      refreshed.push(driver);
    },
    makeJobId: () => `job-${(counter += 1)}`,
    ...overrides,
  });

  return {
    runner,
    processes,
    refreshed,
    storedKeys,
    latest: () => {
      const last = processes.at(-1);
      if (!last) throw new Error("no process was spawned");
      return last;
    },
  };
}

/** Let the runner's queued microtasks (and the fake spawn) run. */
const tick = async (times = 4) => {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
};

const jobId = (value: string) => value as ProviderSetupJobId;

describe("install jobs", () => {
  it("runs the installer, captures output and refreshes the provider on success", async () => {
    const harness = makeHarness();
    const { jobId: id } = harness.runner.installStart({ driver: ProviderDriverKind.make("codex") });
    await tick();

    const process = harness.latest();
    expect(process.input.command).toBe("npm");
    expect(process.input.args).toEqual(["install", "-g", "@openai/codex@latest"]);
    // Global prefix is not writable in this harness, so the user prefix is used.
    expect(process.input.env.npm_config_prefix).toBe("/home/unowork/.local");
    expect(process.input.env.PATH).toContain("/home/unowork/.local/bin");

    expect(harness.runner.installStatus({ jobId: id }).state).toBe("running");
    process.input.onOutput("added 1 package\n");
    process.input.onExit({ code: 0, signal: null });
    await harness.runner.drain();

    const status = harness.runner.installStatus({ jobId: id });
    expect(status.state).toBe("succeeded");
    expect(status.log).toContain("added 1 package");
    expect(status.command).toContain("npm install -g @openai/codex");
    expect(harness.refreshed).toEqual(["codex"]);
  });

  it("fails with the log tail when the installer exits non-zero", async () => {
    const harness = makeHarness();
    const { jobId: id } = harness.runner.installStart({
      driver: ProviderDriverKind.make("opencode"),
    });
    await tick();
    harness.latest().input.onOutput("npm ERR! EACCES permission denied\n");
    harness.latest().input.onExit({ code: 1, signal: null });
    await harness.runner.drain();

    const status = harness.runner.installStatus({ jobId: id });
    expect(status.state).toBe("failed");
    expect(status.error).toContain("code 1");
    expect(status.error).toContain("npm ERR! EACCES permission denied");
    expect(harness.refreshed).toEqual([]);
  });

  it("reports a missing binary rather than a bare exit code", async () => {
    const harness = makeHarness();
    const { jobId: id } = harness.runner.installStart({ driver: ProviderDriverKind.make("codex") });
    await tick();
    const error = Object.assign(new Error("spawn npm ENOENT"), { code: "ENOENT" });
    harness.latest().input.onExit({ code: null, signal: null, error });
    await harness.runner.drain();
    expect(harness.runner.installStatus({ jobId: id }).error).toBe(
      'Uno Work could not find "npm" on this computer.',
    );
  });

  it("runs the npm it found, with its folder first on PATH", async () => {
    const harness = makeHarness({
      locateNpm: async () => ({
        npm: "/opt/homebrew/bin/npm",
        binDir: "/opt/homebrew/bin",
        globalWritable: true,
        managed: false,
      }),
    });
    harness.runner.installStart({ driver: ProviderDriverKind.make("gemini") });
    await tick();
    const process = harness.latest();
    expect(process.input.command).toBe("/opt/homebrew/bin/npm");
    expect(process.input.args).toEqual(["install", "-g", "@google/gemini-cli@latest"]);
    expect(process.input.env.PATH?.split(":")[0]).toBe("/opt/homebrew/bin");
    expect(process.input.env.npm_config_prefix).toBeUndefined();
  });

  it("brings Node.js when the machine has none, then installs with it (T64)", async () => {
    let nodeReady = false;
    const harness = makeHarness({
      locateNpm: async () =>
        nodeReady
          ? {
              npm: "/home/unowork/.uno/node/bin/npm",
              binDir: "/home/unowork/.uno/node/bin",
              globalWritable: true,
              managed: true,
            }
          : null,
      installManagedNode: async (log) => {
        log("Node.js v24.22.3 is ready\n");
        nodeReady = true;
      },
    });
    const { jobId: id } = harness.runner.installStart({ driver: ProviderDriverKind.make("grok") });
    await tick(12);
    const process = harness.latest();
    expect(process.input.command).toBe("/home/unowork/.uno/node/bin/npm");
    expect(process.input.env.npm_config_allow_scripts).toBe("@xai-official/grok");
    process.input.onExit({ code: 0, signal: null });
    await harness.runner.drain();
    const status = harness.runner.installStatus({ jobId: id });
    expect(status.state).toBe("succeeded");
    expect(status.log).toContain("Node.js v24.22.3 is ready");
    expect(status.help).toBeUndefined();
  });

  it("ends with a card to fix it by hand when Node.js cannot be brought (T64)", async () => {
    const harness = makeHarness({
      platform: "darwin",
      locateNpm: async () => null,
      installManagedNode: async () => {
        throw new ManagedNodeError("Could not reach nodejs.org (fetch failed).", "download");
      },
      brewAvailable: async () => true,
    });
    const { jobId: id } = harness.runner.installStart({
      driver: ProviderDriverKind.make("gemini"),
    });
    await harness.runner.drain();
    expect(harness.processes).toHaveLength(0);
    const status = harness.runner.installStatus({ jobId: id });
    expect(status.state).toBe("failed");
    expect(status.error).toBe("Gemini CLI needs Node.js, and this Mac doesn't have it yet.");
    expect(status.error).not.toContain("PATH");
    expect(status.help?.command).toBe("brew install gemini-cli");
    expect(status.help?.detail).toContain("could not reach nodejs.org");
    expect(status.help?.docsUrl).toContain("geminicli.com");
    expect(status.log).toContain("Could not reach nodejs.org");
  });

  it("without a way to bring Node.js, says what to install", async () => {
    const harness = makeHarness({ platform: "win32", locateNpm: async () => null });
    const { jobId: id } = harness.runner.installStart({ driver: ProviderDriverKind.make("codex") });
    await harness.runner.drain();
    const status = harness.runner.installStatus({ jobId: id });
    expect(status.state).toBe("failed");
    expect(status.help?.command).toBe("npm install -g @openai/codex");
    expect(status.help?.nodeUrl).toBe("https://nodejs.org/en/download");
  });

  it("rejects a second install for the same driver while one runs", async () => {
    const harness = makeHarness();
    harness.runner.installStart({ driver: ProviderDriverKind.make("codex") });
    await tick();
    expect(() => harness.runner.installStart({ driver: ProviderDriverKind.make("codex") })).toThrow(
      /already running/,
    );
    // A different driver is unaffected.
    expect(() =>
      harness.runner.installStart({ driver: ProviderDriverKind.make("hermes") }),
    ).not.toThrow();
  });

  it("rejects the bundled uno driver up front", () => {
    const harness = makeHarness();
    expect(() => harness.runner.installStart({ driver: ProviderDriverKind.make("uno") })).toThrow(
      /cannot be installed/,
    );
    expect(harness.processes).toHaveLength(0);
  });

  it("installs uv first when it is missing for hermes", async () => {
    const harness = makeHarness({ probeUvAvailable: async () => false });
    harness.runner.installStart({ driver: ProviderDriverKind.make("hermes") });
    await tick();
    expect(harness.processes).toHaveLength(1);
    expect(harness.latest().input.command).toBe("sh");
    expect(harness.latest().input.args.join(" ")).toContain("astral.sh/uv/install.sh");
    harness.latest().input.onExit({ code: 0, signal: null });
    await harness.runner.drain();
  });

  it("kills the child and fails when the install exceeds its timeout", async () => {
    const harness = makeHarness({ installTimeoutMs: 1 });
    const { jobId: id } = harness.runner.installStart({ driver: ProviderDriverKind.make("codex") });
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await harness.runner.drain();
    expect(harness.latest().killed).toBe(true);
    expect(harness.runner.installStatus({ jobId: id }).error).toContain("Timed out");
  });

  it("reports unknown job ids", () => {
    const harness = makeHarness();
    expect(() => harness.runner.installStatus({ jobId: jobId("nope") })).toThrow(/Unknown/);
  });
});

describe("a second account's sign-in", () => {
  const instanceId = "claudeAgent_account_ab12cd34" as ProviderInstanceId;
  const folderEnv = { CLAUDE_CONFIG_DIR: "/home/unowork/.uno-accounts/x" };

  const harnessForAccount = () => {
    const asked: Array<ProviderInstanceId | undefined> = [];
    const refreshed: Array<ProviderInstanceId | undefined> = [];
    const harness = makeHarness({
      resolveCliEnvironment: async (_driver, instance) => {
        asked.push(instance);
        return { binaryPath: "claude", env: instance ? folderEnv : {} };
      },
      refreshProvider: async (_driver, instance) => {
        refreshed.push(instance);
      },
    });
    return { harness, asked, refreshed };
  };

  it("runs the CLI in that account's folder and refreshes that account", async () => {
    const { harness, asked, refreshed } = harnessForAccount();
    harness.runner.authStart({ driver: "claudeAgent", method: "oauth", instanceId });
    await tick();
    expect(asked).toEqual([instanceId]);
    expect(harness.latest().input.env.CLAUDE_CONFIG_DIR).toBe(folderEnv.CLAUDE_CONFIG_DIR);
    harness.latest().input.onExit({ code: 0, signal: null });
    await harness.runner.drain();
    expect(refreshed).toEqual([instanceId]);
  });

  it("waits next to the main sign-in, not instead of it", async () => {
    const { harness } = harnessForAccount();
    const main = harness.runner.authStart({ driver: "claudeAgent", method: "oauth" });
    await tick();
    const second = harness.runner.authStart({ driver: "claudeAgent", method: "oauth", instanceId });
    await tick();
    expect(second.jobId).not.toBe(main.jobId);
    expect(harness.processes).toHaveLength(2);
    expect(harness.runner.authStatus({ jobId: main.jobId }).state).toBe("running");
    expect(harness.runner.authStatus({ jobId: second.jobId }).driver).toBe("claudeAgent");

    expect(harness.runner.authCancel({ driver: "claudeAgent", instanceId }).cancelled).toBe(true);
    expect(harness.runner.authStatus({ jobId: main.jobId }).state).toBe("running");
  });

  it("hands the same sign-in back when the page asks again", async () => {
    const { harness } = harnessForAccount();
    const first = harness.runner.authStart({ driver: "claudeAgent", method: "oauth", instanceId });
    await tick();
    const again = harness.runner.authStart({ driver: "claudeAgent", method: "oauth", instanceId });
    expect(again).toEqual({ jobId: first.jobId, resumed: true });
  });

  it("stores an API key on the target connection instance without touching the main one", async () => {
    const stored: Array<{
      readonly key: string;
      readonly instanceId: ProviderInstanceId | undefined;
    }> = [];
    const refreshedInstances: Array<ProviderInstanceId | undefined> = [];
    const harness = makeHarness({
      storeClaudeApiKey: async (key, target) => {
        stored.push({ key, instanceId: target });
      },
      refreshProvider: async (_driver, target) => {
        refreshedInstances.push(target);
      },
    });
    const { jobId } = harness.runner.authStart({
      driver: "claudeAgent",
      method: "apiKey",
      apiKey: "sk-ant-secondary",
      instanceId,
    });
    await harness.runner.drain();
    expect(harness.runner.authStatus({ jobId }).state).toBe("succeeded");
    expect(stored).toEqual([{ key: "sk-ant-secondary", instanceId }]);
    expect(refreshedInstances).toEqual([instanceId]);
  });

  it("signs out of that folder and passes instanceId so the main stored key stays untouched", async () => {
    const removedFor: Array<ProviderInstanceId | undefined> = [];
    const harness = makeHarness({
      resolveCliEnvironment: async (_driver, instance) => ({
        binaryPath: "claude",
        env: instance ? folderEnv : {},
      }),
      removeClaudeApiKey: async (target) => {
        removedFor.push(target);
        return false;
      },
    });
    const signOut = harness.runner.authSignOut({ driver: "claudeAgent", instanceId });
    await tick(8);
    expect(harness.latest().input.args).toEqual(["auth", "logout"]);
    expect(harness.latest().input.env.CLAUDE_CONFIG_DIR).toBe(folderEnv.CLAUDE_CONFIG_DIR);
    harness.latest().input.onExit({ code: 0, signal: null });
    await expect(signOut).resolves.toEqual({ driver: "claudeAgent", signedOut: true });
    expect(removedFor).toEqual([instanceId]);
  });
});

describe("auth jobs", () => {
  it("pipes the codex api key on stdin and never puts it in the log", async () => {
    const harness = makeHarness();
    const { jobId: id } = harness.runner.authStart({
      driver: "codex",
      method: "apiKey",
      apiKey: "sk-secret-value",
    });
    await tick();

    const process = harness.latest();
    expect(process.input.command).toBe("codex");
    expect(process.input.args).toEqual(["login", "--with-api-key"]);
    expect(process.stdin).toEqual(["sk-secret-value\n"]);
    process.input.onOutput("saved key sk-secret-value\n");
    process.input.onExit({ code: 0, signal: null });
    await harness.runner.drain();

    const status = harness.runner.authStatus({ jobId: id });
    expect(status.state).toBe("succeeded");
    expect(status.log).not.toContain("sk-secret-value");
    expect(status.log).toContain("[redacted]");
    expect(harness.refreshed).toEqual(["codex"]);
  });

  it("exposes the codex device URL and one-time code as they are printed", async () => {
    const harness = makeHarness();
    const { jobId: id } = harness.runner.authStart({ driver: "codex", method: "oauth" });
    await tick();
    expect(harness.latest().input.args).toEqual(["login", "--device-auth"]);

    harness
      .latest()
      .input.onOutput(
        "1. Open this link in your browser and sign in to your account\n   https://auth.openai.com/codex/device\n",
      );
    harness.latest().input.onOutput("2. Enter this one-time code\n   41IV-83JI8\n");

    const waiting = harness.runner.authStatus({ jobId: id });
    expect(waiting.state).toBe("running");
    expect(waiting.verificationUrl).toBe("https://auth.openai.com/codex/device");
    expect(waiting.userCode).toBe("41IV-83JI8");

    harness.latest().input.onExit({ code: 0, signal: null });
    await harness.runner.drain();
    expect(harness.runner.authStatus({ jobId: id }).state).toBe("succeeded");
  });

  it("stores the anthropic key in the instance environment without running a command", async () => {
    const harness = makeHarness();
    const { jobId: id } = harness.runner.authStart({
      driver: "claudeAgent",
      method: "apiKey",
      apiKey: "sk-ant-secret",
    });
    await harness.runner.drain();

    expect(harness.processes).toHaveLength(0);
    expect(harness.storedKeys).toEqual(["sk-ant-secret"]);
    const status = harness.runner.authStatus({ jobId: id });
    expect(status.state).toBe("succeeded");
    expect(status.log).toContain("ANTHROPIC_API_KEY");
    expect(status.log).not.toContain("sk-ant-secret");
    expect(harness.refreshed).toEqual(["claudeAgent"]);
  });

  it("surfaces the claude paste-code prompt and forwards the submitted code", async () => {
    const harness = makeHarness();
    const { jobId: id } = harness.runner.authStart({ driver: "claudeAgent", method: "oauth" });
    await tick();
    expect(harness.latest().input.command).toBe("claude");
    expect(harness.latest().input.args).toEqual(["auth", "login"]);

    harness
      .latest()
      .input.onOutput(
        "If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&state=abc\nPaste code here if prompted > ",
      );
    const waiting = harness.runner.authStatus({ jobId: id });
    expect(waiting.needsCodeInput).toBe(true);
    expect(waiting.verificationUrl).toContain("claude.com/cai/oauth/authorize");

    const afterSubmit = harness.runner.authSubmitCode({ jobId: id, code: " code-123 " });
    expect(afterSubmit.needsCodeInput).toBe(false);
    expect(harness.latest().stdin).toEqual(["code-123\n"]);

    harness.latest().input.onExit({ code: 0, signal: null });
    await harness.runner.drain();
    expect(harness.runner.authStatus({ jobId: id }).state).toBe("succeeded");
  });

  it("keeps the code box down while the pasted code is checked (P4, 28.10)", async () => {
    const harness = makeHarness();
    const { jobId: id } = harness.runner.authStart({ driver: "claudeAgent", method: "oauth" });
    await tick();
    harness
      .latest()
      .input.onOutput(
        "visit: https://claude.com/cai/oauth/authorize?code=true&state=abc\nPaste code here if prompted > ",
      );
    expect(harness.runner.authStatus({ jobId: id }).codeCheck).toBeUndefined();

    const afterSubmit = harness.runner.authSubmitCode({ jobId: id, code: "code-123" });
    expect(afterSubmit.codeCheck).toBe("checking");
    expect(afterSubmit.needsCodeInput).toBe(false);

    // Claude Code echoes and works on the code: the old prompt is still in
    // the log, and used to bring the code box back on every new line.
    harness.latest().input.onOutput("\n");
    harness.latest().input.onOutput("Logging in…\n");
    const checking = harness.runner.authStatus({ jobId: id });
    expect(checking.needsCodeInput).toBe(false);
    expect(checking.codeCheck).toBe("checking");

    harness.latest().input.onOutput("Login successful.\n");
    harness.latest().input.onExit({ code: 0, signal: null });
    await harness.runner.drain();
    expect(harness.runner.authStatus({ jobId: id }).state).toBe("succeeded");
  });

  it("asks for the code again when the CLI didn't take it", async () => {
    const harness = makeHarness();
    const { jobId: id } = harness.runner.authStart({ driver: "claudeAgent", method: "oauth" });
    await tick();
    harness
      .latest()
      .input.onOutput(
        "visit: https://claude.com/cai/oauth/authorize?code=true&state=abc\nPaste code here if prompted > ",
      );
    harness.runner.authSubmitCode({ jobId: id, code: "stale-code" });
    harness
      .latest()
      .input.onOutput(
        "OAuth error: Invalid code. Please try again.\nPaste code here if prompted > ",
      );
    const rejected = harness.runner.authStatus({ jobId: id });
    expect(rejected.state).toBe("running");
    expect(rejected.needsCodeInput).toBe(true);
    expect(rejected.codeCheck).toBe("rejected");

    // The next code is checked like the first one.
    const again = harness.runner.authSubmitCode({ jobId: id, code: "fresh-code" });
    expect(again.codeCheck).toBe("checking");
    expect(again.needsCodeInput).toBe(false);
    expect(harness.latest().stdin).toEqual(["stale-code\n", "fresh-code\n"]);
    harness.latest().input.onOutput("Login successful.\n");
    expect(harness.runner.authStatus({ jobId: id }).needsCodeInput).toBe(false);
  });

  it("rejects an empty api key before starting a job", () => {
    const harness = makeHarness();
    expect(() =>
      harness.runner.authStart({ driver: "codex", method: "apiKey", apiKey: "   " }),
    ).toThrow(/API key/);
  });

  it("rejects a code submitted to a settled job", async () => {
    const harness = makeHarness();
    const { jobId: id } = harness.runner.authStart({ driver: "codex", method: "oauth" });
    await tick();
    harness.latest().input.onExit({ code: 1, signal: null });
    await harness.runner.drain();
    expect(() => harness.runner.authSubmitCode({ jobId: id, code: "x" })).toThrow(/not waiting/);
  });

  it("rejects an empty code", async () => {
    const harness = makeHarness();
    const { jobId: id } = harness.runner.authStart({ driver: "codex", method: "oauth" });
    await tick();
    expect(() => harness.runner.authSubmitCode({ jobId: id, code: "  " })).toThrow(
      /Paste the code/,
    );
  });

  it("hands the waiting browser sign-in back instead of refusing a second one", async () => {
    const harness = makeHarness();
    const first = harness.runner.authStart({ driver: "codex", method: "oauth" });
    await tick();
    // The page was closed and opened again: same job, same link and code.
    const again = harness.runner.authStart({ driver: "codex", method: "oauth" });
    expect(again).toEqual({ jobId: first.jobId, resumed: true });
    expect(harness.processes).toHaveLength(1);
    expect(() =>
      harness.runner.authStart({ driver: "claudeAgent", method: "oauth" }),
    ).not.toThrow();
  });

  it("starts over when asked to, stopping the sign-in that was waiting", async () => {
    const harness = makeHarness();
    const first = harness.runner.authStart({ driver: "codex", method: "oauth" });
    await tick();
    const fresh = harness.runner.authStart({ driver: "codex", method: "oauth", restart: true });
    await tick();
    expect(fresh.jobId).not.toBe(first.jobId);
    expect(fresh.resumed).toBeUndefined();
    expect(harness.processes[0]?.killed).toBe(true);
    expect(harness.runner.authStatus({ jobId: first.jobId }).state).toBe("failed");
    expect(harness.runner.authStatus({ jobId: fresh.jobId }).state).toBe("running");
  });

  it("an API key replaces a waiting browser sign-in", async () => {
    const harness = makeHarness();
    const first = harness.runner.authStart({ driver: "codex", method: "oauth" });
    await tick();
    const keyed = harness.runner.authStart({ driver: "codex", method: "apiKey", apiKey: "sk-1" });
    await tick();
    expect(keyed.jobId).not.toBe(first.jobId);
    expect(harness.processes[0]?.killed).toBe(true);
  });

  it("cancels a waiting sign-in", async () => {
    const harness = makeHarness();
    const { jobId: id } = harness.runner.authStart({ driver: "codex", method: "oauth" });
    await tick();
    expect(harness.runner.authCancel({ driver: "codex" })).toEqual({
      driver: "codex",
      cancelled: true,
    });
    await harness.runner.drain();
    const status = harness.runner.authStatus({ jobId: id });
    expect(status.state).toBe("failed");
    expect(status.error).toBe("Sign-in cancelled.");
    expect(harness.latest().killed).toBe(true);
    // Nothing waits any more: a new sign-in is a new job.
    expect(harness.runner.authCancel({ driver: "codex" }).cancelled).toBe(false);
    expect(harness.runner.authStart({ driver: "codex", method: "oauth" }).jobId).not.toBe(id);
  });

  it("a login done in a terminal ends the waiting sign-in as succeeded", async () => {
    let signedIn = false;
    const harness = makeHarness({
      authWatchIntervalMs: 2,
      probeAuth: async () => ({
        authenticated: signedIn,
        signature: signedIn ? "authenticated|chatgpt|Plus|me@example.com" : "unauthenticated|||",
      }),
    });
    const { jobId: id } = harness.runner.authStart({ driver: "codex", method: "oauth" });
    await tick(8);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(harness.runner.authStatus({ jobId: id }).state).toBe("running");
    signedIn = true;
    await new Promise((resolve) => setTimeout(resolve, 15));
    await harness.runner.drain();
    const status = harness.runner.authStatus({ jobId: id });
    expect(status.state).toBe("succeeded");
    expect(status.log).toContain("signed in outside this window");
    expect(harness.latest().killed).toBe(true);
  });

  it("Antigravity: after Sign in is pressed the full check runs every few seconds, not once a minute", async () => {
    const looks: boolean[] = [];
    let signedIn = false;
    const harness = makeHarness({
      authWatchIntervalMs: 2,
      resolveCliEnvironment: async () => ({ binaryPath: "agy", env: {} }),
      probeAuth: async (_driver, options) => {
        looks.push(options.refresh);
        return {
          authenticated: signedIn,
          signature: signedIn ? "authenticated|google-keyring||" : "unauthenticated|||",
        };
      },
      antigravity: {
        install: async () => {
          throw new Error("not in this test");
        },
        auth: async () => ({ status: "unauthenticated" }),
        storeApiKey: async () => {},
        removeApiKey: async () => false,
        clearFileSignIn: async () => false,
      },
    });
    const { jobId: id } = harness.runner.authStart({ driver: "antigravity", method: "oauth" });
    await tick(8);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(looks.filter((refresh) => refresh).length).toBeGreaterThan(1);
    signedIn = true;
    await new Promise((resolve) => setTimeout(resolve, 15));
    await harness.runner.drain();
    expect(harness.runner.authStatus({ jobId: id }).state).toBe("succeeded");
  });

  it("does not take a sign-in that was already there for a new one", async () => {
    // Claude Code on Uno AI reads as signed in before the person's own login.
    const harness = makeHarness({
      authWatchIntervalMs: 2,
      probeAuth: async () => ({ authenticated: true, signature: "authenticated|unoAi||" }),
    });
    const { jobId: id } = harness.runner.authStart({ driver: "claudeAgent", method: "oauth" });
    await tick(8);
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(harness.runner.authStatus({ jobId: id }).state).toBe("running");
    harness.runner.shutdown();
    await harness.runner.drain();
  });

  it("kills a stalled oauth login after the timeout", async () => {
    const harness = makeHarness({ authTimeoutMs: 1 });
    const { jobId: id } = harness.runner.authStart({ driver: "codex", method: "oauth" });
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await harness.runner.drain();
    const status = harness.runner.authStatus({ jobId: id });
    expect(status.state).toBe("failed");
    expect(status.needsCodeInput).toBe(false);
    expect(status.error).toContain("Timed out");
  });

  it("shutdown kills every running child", async () => {
    const harness = makeHarness();
    harness.runner.installStart({ driver: ProviderDriverKind.make("codex") });
    harness.runner.authStart({ driver: "claudeAgent", method: "oauth" });
    await tick();
    harness.runner.shutdown();
    await harness.runner.drain();
    expect(harness.processes.every((process) => process.killed)).toBe(true);
  });
});

describe("sign out", () => {
  it("runs `claude auth logout` and refreshes Claude", async () => {
    const harness = makeHarness();
    const done = harness.runner.authSignOut({ driver: "claudeAgent" });
    await tick(8);
    const process = harness.latest();
    expect(process.input.command).toBe("claude");
    expect(process.input.args).toEqual(["auth", "logout"]);
    process.input.onExit({ code: 0, signal: null });
    await expect(done).resolves.toEqual({ driver: "claudeAgent", signedOut: true });
    expect(harness.refreshed).toEqual(["claudeAgent"]);
  });

  it("runs `codex logout`", async () => {
    const harness = makeHarness();
    const done = harness.runner.authSignOut({ driver: "codex" });
    await tick(8);
    expect(harness.latest().input.args).toEqual(["logout"]);
    harness.latest().input.onExit({ code: 0, signal: null });
    await expect(done).resolves.toEqual({ driver: "codex", signedOut: true });
  });

  it("an API key stored for Claude is dropped, and that counts as signed out", async () => {
    let removed = 0;
    const harness = makeHarness({
      removeClaudeApiKey: async () => {
        removed += 1;
        return true;
      },
    });
    const done = harness.runner.authSignOut({ driver: "claudeAgent" });
    await tick(8);
    harness.latest().input.onOutput("Not logged in\n");
    harness.latest().input.onExit({ code: 1, signal: null });
    await expect(done).resolves.toEqual({ driver: "claudeAgent", signedOut: true });
    expect(removed).toBe(1);
  });

  it("reports the CLI's refusal", async () => {
    const harness = makeHarness();
    const done = harness.runner.authSignOut({ driver: "codex" });
    await tick(8);
    harness.latest().input.onOutput("error: config is read-only\n");
    harness.latest().input.onExit({ code: 2, signal: null });
    const result = await done;
    expect(result.signedOut).toBe(false);
    expect(result.error).toContain("read-only");
  });

  it("stops a sign-in that was still waiting, then signs out", async () => {
    const harness = makeHarness();
    const { jobId: id } = harness.runner.authStart({ driver: "codex", method: "oauth" });
    await tick();
    const done = harness.runner.authSignOut({ driver: "codex" });
    await tick(8);
    expect(harness.processes[0]?.killed).toBe(true);
    expect(harness.runner.authStatus({ jobId: id }).state).toBe("failed");
    expect(harness.latest().input.args).toEqual(["logout"]);
    harness.latest().input.onExit({ code: 0, signal: null });
    await expect(done).resolves.toEqual({ driver: "codex", signedOut: true });
    await harness.runner.drain();
  });
});

describe("Gemini CLI sign-in", () => {
  const GOOGLE_URL =
    "https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=https%3A%2F%2Fcodeassist.google.com%2Fauthcode&access_type=offline&scope=openid&code_challenge=AB12-CD34xyz&state=one";
  const RETRY_URL = GOOGLE_URL.replace("state=one", "state=two");

  function makeGemini(initial: { account?: string; selected?: string } = {}) {
    const state = {
      account: initial.account,
      selected: initial.selected,
      storedKey: undefined as string | undefined,
      selections: [] as Array<string | undefined>,
      cleared: 0,
    };
    let signedIn = false;
    const harness = makeHarness({
      authWatchIntervalMs: 2,
      resolveCliEnvironment: async () => ({
        binaryPath: "gemini",
        env: { NO_BROWSER: "true", GEMINI_CLI_NO_RELAUNCH: "true" },
      }),
      probeAuth: async () => ({
        authenticated: signedIn,
        signature: signedIn ? "authenticated|oauth-personal|Google account|me@example.com" : "",
      }),
      gemini: {
        googleAccount: async () => state.account,
        selectedAuthType: async () => state.selected,
        selectAuthType: async (type) => {
          state.selected = type;
          state.selections.push(type);
        },
        storeApiKey: async (apiKey) => {
          state.storedKey = apiKey;
        },
        removeApiKey: async () => {
          const had = state.storedKey !== undefined;
          state.storedKey = undefined;
          return had;
        },
        clearGoogleSignIn: async () => {
          state.cleared += 1;
          const had = state.account !== undefined;
          state.account = undefined;
          return had;
        },
      },
    });
    return { harness, state, signIn: () => (signedIn = true) };
  }

  it("stores a Gemini API key and makes the CLI use it, without running anything", async () => {
    const { harness, state } = makeGemini({ selected: "oauth-personal" });
    const { jobId: id } = harness.runner.authStart({
      driver: "gemini",
      method: "apiKey",
      apiKey: "AIzaSyTEST-KEY-123",
    });
    await harness.runner.drain();
    const status = harness.runner.authStatus({ jobId: id });
    expect(status.state).toBe("succeeded");
    expect(status.log).toContain("GEMINI_API_KEY");
    expect(status.log).not.toContain("AIzaSyTEST-KEY-123");
    expect(state.storedKey).toBe("AIzaSyTEST-KEY-123");
    expect(state.selected).toBe("gemini-api-key");
    expect(harness.processes).toHaveLength(0);
    expect(harness.refreshed).toEqual(["gemini"]);
  });

  it("runs the Google sign-in through `gemini --acp`: link, code, a retry's new link, done", async () => {
    const { harness, state, signIn } = makeGemini({ selected: "gemini-api-key" });
    const { jobId: id } = harness.runner.authStart({ driver: "gemini", method: "oauth" });
    await tick(8);
    const child = harness.latest();
    expect(child.input.command).toBe("gemini");
    expect(child.input.args).toEqual(["--acp"]);
    expect(child.input.env.NO_BROWSER).toBe("true");
    // Selected before the start: that is what makes the CLI ask.
    expect(state.selections).toEqual(["oauth-personal"]);
    // Nothing goes to stdin before the code: the CLI would take it for one.
    expect(child.stdin).toEqual([]);

    child.input.onOutput(
      `Please visit the following URL to authorize the application:\n\n${GOOGLE_URL}\n\nEnter the authorization code: `,
    );
    const asking = harness.runner.authStatus({ jobId: id });
    expect(asking.verificationUrl).toBe(GOOGLE_URL);
    expect(asking.needsCodeInput).toBe(true);
    expect(asking.userCode).toBeUndefined();

    harness.runner.authSubmitCode({ jobId: id, code: "4/0bad" });
    child.input.onOutput(
      `Failed to authenticate with authorization code: invalid_grant\nRetrying...\nPlease visit the following URL to authorize the application:\n\n${RETRY_URL}\n\nEnter the authorization code: `,
    );
    const rejected = harness.runner.authStatus({ jobId: id });
    expect(rejected.codeCheck).toBe("rejected");
    expect(rejected.needsCodeInput).toBe(true);
    expect(rejected.verificationUrl).toBe(RETRY_URL);

    harness.runner.authSubmitCode({ jobId: id, code: "4/0good" });
    expect(child.stdin).toEqual(["4/0bad\n", "4/0good\n"]);
    // The CLI saves the tokens and waits for ACP; the watch sees the account.
    signIn();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await harness.runner.drain();
    expect(harness.runner.authStatus({ jobId: id }).state).toBe("succeeded");
    expect(child.killed).toBe(true);
    expect(state.selected).toBe("oauth-personal");
  });

  it("gives the previous choice back when the Google sign-in fails", async () => {
    const { harness, state } = makeGemini({ selected: "gemini-api-key" });
    const { jobId: id } = harness.runner.authStart({ driver: "gemini", method: "oauth" });
    await tick(8);
    harness.latest().input.onOutput("Manual authorization is required.\n");
    harness.latest().input.onExit({ code: 41, signal: null });
    await harness.runner.drain();
    expect(harness.runner.authStatus({ jobId: id }).state).toBe("failed");
    expect(state.selections).toEqual(["oauth-personal", "gemini-api-key"]);
    expect(state.selected).toBe("gemini-api-key");
  });

  it("is done at once when Gemini CLI is already signed in to Google", async () => {
    const { harness, state } = makeGemini({ account: "me@example.com" });
    const { jobId: id } = harness.runner.authStart({ driver: "gemini", method: "oauth" });
    await harness.runner.drain();
    const status = harness.runner.authStatus({ jobId: id });
    expect(status.state).toBe("succeeded");
    expect(status.log).toContain("already signed in to me@example.com");
    expect(harness.processes).toHaveLength(0);
    expect(state.selected).toBe("oauth-personal");
  });

  it("supports additional connection instances", async () => {
    const { harness, state } = makeGemini();
    const secondary = "gemini_account_1" as ProviderInstanceId;
    const { jobId } = harness.runner.authStart({
      driver: "gemini",
      method: "apiKey",
      apiKey: "AIza-secondary",
      instanceId: secondary,
    });
    await harness.runner.drain();
    expect(harness.runner.authStatus({ jobId }).state).toBe("succeeded");
    expect(state.storedKey).toBe("AIza-secondary");
    expect(harness.refreshed).toEqual(["gemini"]);
  });

  it("signs out: the stored key, the Google tokens and the choice go", async () => {
    const { harness, state } = makeGemini({
      account: "me@example.com",
      selected: "oauth-personal",
    });
    state.storedKey = "AIzaSyTEST";
    await expect(harness.runner.authSignOut({ driver: "gemini" })).resolves.toEqual({
      driver: "gemini",
      signedOut: true,
    });
    expect(state.storedKey).toBeUndefined();
    expect(state.cleared).toBe(1);
    expect(state.selected).toBeUndefined();
    expect(harness.processes).toHaveLength(0);
    expect(harness.refreshed).toEqual(["gemini"]);
  });

  it("refuses without the sign-in store", () => {
    const harness = makeHarness();
    const { jobId: id } = harness.runner.authStart({ driver: "gemini", method: "oauth" });
    return harness.runner.drain().then(() => {
      expect(harness.runner.authStatus({ jobId: id }).error).toMatch(/not available/);
    });
  });
});

describe("Grok sign-in", () => {
  function makeGrok(initial: { signedIn?: boolean; storedKey?: string } = {}) {
    const state = { signedIn: initial.signedIn ?? false, storedKey: initial.storedKey };
    const harness = makeHarness({
      authWatchIntervalMs: 2,
      resolveCliEnvironment: async () => ({
        binaryPath: "grok",
        env: { GROK_DISABLE_AUTOUPDATER: "1" },
      }),
      probeAuth: async () => ({
        authenticated: state.signedIn,
        signature: state.signedIn ? "authenticated|xai-account|xAI account|" : "",
      }),
      grok: {
        signedIn: async () => state.signedIn,
        storeApiKey: async (apiKey) => {
          state.storedKey = apiKey;
        },
        removeApiKey: async () => {
          const had = state.storedKey !== undefined;
          state.storedKey = undefined;
          return had;
        },
      },
    });
    return { harness, state };
  }

  it("stores an xAI API key without running anything, and never logs it", async () => {
    const { harness, state } = makeGrok();
    const { jobId: id } = harness.runner.authStart({
      driver: "grok",
      method: "apiKey",
      apiKey: "xai-TEST-KEY-123",
    });
    await harness.runner.drain();
    const status = harness.runner.authStatus({ jobId: id });
    expect(status.state).toBe("succeeded");
    expect(status.log).toContain("XAI_API_KEY");
    expect(status.log).not.toContain("xai-TEST-KEY-123");
    expect(state.storedKey).toBe("xai-TEST-KEY-123");
    expect(harness.processes).toHaveLength(0);
    expect(harness.refreshed).toEqual(["grok"]);
  });

  it("runs `grok login --device-auth`: the link and the code show, nothing to paste", async () => {
    const { harness } = makeGrok();
    const { jobId: id } = harness.runner.authStart({ driver: "grok", method: "oauth" });
    await tick(8);
    const child = harness.latest();
    expect(child.input.command).toBe("grok");
    expect(child.input.args).toEqual(["login", "--device-auth"]);
    expect(child.input.env.GROK_DISABLE_AUTOUPDATER).toBe("1");
    child.input.onOutput(
      "\nTo sign in, open this URL in your browser:\n\n  https://accounts.x.ai/oauth2/device?user_code=ABCD-EFGH\n\nConfirm this code in your browser:\n\n  ABCD-EFGH\n\nWaiting for authorization...\n",
    );
    const waiting = harness.runner.authStatus({ jobId: id });
    expect(waiting.verificationUrl).toBe("https://accounts.x.ai/oauth2/device?user_code=ABCD-EFGH");
    expect(waiting.userCode).toBe("ABCD-EFGH");
    expect(waiting.needsCodeInput).toBe(false);
    child.input.onExit({ code: 0, signal: null });
    await harness.runner.drain();
    expect(harness.runner.authStatus({ jobId: id }).state).toBe("succeeded");
    expect(harness.refreshed).toEqual(["grok"]);
  });

  it("is done at once when Grok is already signed in to xAI", async () => {
    const { harness } = makeGrok({ signedIn: true });
    const { jobId: id } = harness.runner.authStart({ driver: "grok", method: "oauth" });
    await harness.runner.drain();
    const status = harness.runner.authStatus({ jobId: id });
    expect(status.state).toBe("succeeded");
    expect(status.log).toContain("already signed in");
    expect(harness.processes).toHaveLength(0);
  });

  it("supports additional connection instances", async () => {
    const { harness, state } = makeGrok();
    const secondary = "grok_account_1" as ProviderInstanceId;
    const { jobId } = harness.runner.authStart({
      driver: "grok",
      method: "apiKey",
      apiKey: "xai-secondary",
      instanceId: secondary,
    });
    await harness.runner.drain();
    expect(harness.runner.authStatus({ jobId }).state).toBe("succeeded");
    expect(state.storedKey).toBe("xai-secondary");
    expect(harness.refreshed).toEqual(["grok"]);
  });

  it("signs out: the stored key goes and `grok logout` clears the xAI sign-in", async () => {
    const { harness, state } = makeGrok({ signedIn: true, storedKey: "xai-TEST" });
    const out = harness.runner.authSignOut({ driver: "grok" });
    await tick(8);
    expect(harness.latest().input.args).toEqual(["logout"]);
    harness.latest().input.onExit({ code: 0, signal: null });
    await expect(out).resolves.toEqual({ driver: "grok", signedOut: true });
    expect(state.storedKey).toBeUndefined();
    expect(harness.refreshed).toEqual(["grok"]);
  });

  it("signs out of a key alone without running the CLI", async () => {
    const { harness, state } = makeGrok({ storedKey: "xai-TEST" });
    await expect(harness.runner.authSignOut({ driver: "grok" })).resolves.toEqual({
      driver: "grok",
      signedOut: true,
    });
    expect(state.storedKey).toBeUndefined();
    expect(harness.processes).toHaveLength(0);
  });

  it("installs with npm, letting the package fetch its binary", async () => {
    const { harness } = makeGrok();
    harness.runner.installStart({ driver: ProviderDriverKind.make("grok") });
    await tick(8);
    expect(harness.latest().input.command).toBe("npm");
    expect(harness.latest().input.args).toEqual(["install", "-g", "@xai-official/grok@latest"]);
    expect(harness.latest().input.env.npm_config_allow_scripts).toBe("@xai-official/grok");
  });
});

describe("install network proxy environment", () => {
  it("reads baseEnv dynamically so proxy vars enabled after startup reach npm install and managed Node", async () => {
    const liveEnv: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
    const nodeEnvs: Array<NodeJS.ProcessEnv | undefined> = [];
    let hasNpm = false;
    const harness = makeHarness({
      baseEnv: () => ({ ...liveEnv }),
      locateNpm: async () =>
        hasNpm ? { npm: "npm", binDir: undefined, globalWritable: false, managed: true } : null,
      installManagedNode: async (_log, env) => {
        nodeEnvs.push(env);
        hasNpm = true;
      },
    });

    // Network turned on AFTER the runner was constructed.
    liveEnv.HTTP_PROXY = "http://uno:tok@127.0.0.1:41234";
    liveEnv.HTTPS_PROXY = "http://uno:tok@127.0.0.1:41234";
    liveEnv.NODE_USE_ENV_PROXY = "1";

    harness.runner.installStart({ driver: ProviderDriverKind.make("claudeAgent") });
    await tick(8);

    expect(nodeEnvs).toHaveLength(1);
    expect(nodeEnvs[0]?.HTTPS_PROXY).toBe("http://uno:tok@127.0.0.1:41234");
    expect(harness.latest().input.env.HTTPS_PROXY).toBe("http://uno:tok@127.0.0.1:41234");
    expect(harness.latest().input.env.NODE_USE_ENV_PROXY).toBe("1");
  });

  it("applies per-driver resolveInstallEnvironment (including unsetEnv) and cleans up on exit", async () => {
    let cleanedUp = 0;
    const harness = makeHarness({
      baseEnv: () => ({
        PATH: "/usr/bin",
        HTTP_PROXY: "http://uno:global@127.0.0.1:11111",
        HTTPS_PROXY: "http://uno:global@127.0.0.1:11111",
      }),
      resolveInstallEnvironment: async (driver) => ({
        env:
          driver === "codex"
            ? {
                HTTP_PROXY: "http://uno:codex@127.0.0.1:22222",
                HTTPS_PROXY: "http://uno:codex@127.0.0.1:22222",
                NODE_USE_ENV_PROXY: "1",
              }
            : {},
        ...(driver === "claudeAgent" ? { unsetEnv: ["HTTP_PROXY", "HTTPS_PROXY"] } : {}),
        cleanup: async () => {
          cleanedUp += 1;
        },
      }),
    });

    harness.runner.installStart({ driver: ProviderDriverKind.make("codex") });
    await tick(8);
    expect(harness.latest().input.env.HTTPS_PROXY).toBe("http://uno:codex@127.0.0.1:22222");
    expect(cleanedUp).toBe(0);
    harness.latest().input.onExit({ code: 1, signal: null });
    await harness.runner.drain();
    expect(cleanedUp).toBe(1);

    harness.runner.installStart({ driver: ProviderDriverKind.make("claudeAgent") });
    await tick(8);
    expect(harness.latest().input.env.HTTPS_PROXY).toBeUndefined();
    expect(harness.latest().input.env.HTTP_PROXY).toBeUndefined();
    harness.latest().input.onExit({ code: 0, signal: null });
    await harness.runner.drain();
    expect(cleanedUp).toBe(2);
  });
});
