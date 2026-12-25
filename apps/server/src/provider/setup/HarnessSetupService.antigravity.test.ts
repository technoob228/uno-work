import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  ANTIGRAVITY_PROFILE_DIR_ENV,
  type AntigravityAuthState,
} from "../acp/AntigravityAcpSupport.ts";
import { makeHarnessSetupRunner } from "./HarnessSetupService.ts";
import type { HarnessProcessSpawnInput } from "./harnessProcess.ts";

const LOGIN_URL =
  "https://accounts.google.com/o/oauth2/auth?access_type=offline&code_challenge_method=S256&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=login-state";

/** `agy acp --login` 1.5.16 as it printed on a cloud computer (24.11.2026). */
const LOGIN_OUTPUT = `Open this link in a browser to log in with Google:\n\n  ${LOGIN_URL}\n\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\n`;

interface FakeProcess {
  readonly input: HarnessProcessSpawnInput;
  readonly stdin: string[];
}

interface AntigravitySlotState {
  auth: AntigravityAuthState;
  storedKey: string | undefined;
  file: boolean;
}

function makeAntigravity(
  initial: {
    auth?: AntigravityAuthState;
    storedKey?: string;
    file?: boolean;
    slots?: Record<string, Partial<AntigravitySlotState>>;
  } = {},
) {
  const slots = new Map<string, AntigravitySlotState>();
  const defaultSlot: AntigravitySlotState = {
    auth: initial.auth ?? ({ status: "unauthenticated" } as AntigravityAuthState),
    storedKey: initial.storedKey,
    file: initial.file ?? false,
  };
  slots.set("antigravity", defaultSlot);
  for (const [id, slot] of Object.entries(initial.slots ?? {})) {
    slots.set(id, {
      auth: slot.auth ?? ({ status: "unauthenticated" } as AntigravityAuthState),
      storedKey: slot.storedKey,
      file: slot.file ?? false,
    });
  }
  const slotOf = (instanceId?: ProviderInstanceId): AntigravitySlotState => {
    const key = instanceId ?? "antigravity";
    let existing = slots.get(key);
    if (!existing) {
      existing = { auth: { status: "unauthenticated" }, storedKey: undefined, file: false };
      slots.set(key, existing);
    }
    return existing;
  };
  const state = {
    get auth() {
      return defaultSlot.auth;
    },
    set auth(value: AntigravityAuthState) {
      defaultSlot.auth = value;
    },
    get storedKey() {
      return defaultSlot.storedKey;
    },
    set storedKey(value: string | undefined) {
      defaultSlot.storedKey = value;
    },
    get file() {
      return defaultSlot.file;
    },
    set file(value: boolean) {
      defaultSlot.file = value;
    },
    slots,
    installs: 0,
    signedInAnew: 0,
  };
  const processes: FakeProcess[] = [];
  const refreshed: string[] = [];
  let counter = 0;
  const runner = makeHarnessSetupRunner({
    spawn: (input) => {
      const fake: FakeProcess = { input, stdin: [] };
      processes.push(fake);
      return {
        write: (data) => fake.stdin.push(data),
        endInput: () => {},
        kill: () => input.onExit({ code: null, signal: "SIGTERM" }),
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
    resolveCliEnvironment: async (_driver, instanceId) => ({
      binaryPath: "/home/unowork/.local/share/uno-work/antigravity/versions/1.5.16/antigravity",
      env: {
        SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
        AGY_ACP_FORCE_FILE_STORAGE: "1",
        ...(instanceId
          ? { [ANTIGRAVITY_PROFILE_DIR_ENV]: `/home/unowork/.uno-accounts/${instanceId}` }
          : {}),
      },
    }),
    storeClaudeApiKey: async () => {},
    removeClaudeApiKey: async () => false,
    refreshProvider: async (driver, instanceId) => {
      refreshed.push(instanceId ?? driver);
    },
    makeJobId: () => `job-${(counter += 1)}`,
    antigravity: {
      install: async (log) => {
        state.installs += 1;
        log("Checksum verified.");
        return { version: "1.5.16" };
      },
      auth: async (instanceId) => slotOf(instanceId).auth,
      signedInAnew: async () => {
        state.signedInAnew += 1;
      },
      storeApiKey: async (apiKey, instanceId) => {
        slotOf(instanceId).storedKey = apiKey;
      },
      removeApiKey: async (instanceId) => {
        const slot = slotOf(instanceId);
        const had = slot.storedKey !== undefined;
        slot.storedKey = undefined;
        return had;
      },
      clearFileSignIn: async (instanceId) => {
        const slot = slotOf(instanceId);
        const had = slot.file;
        slot.file = false;
        if (slot.auth.type === "google-file") slot.auth = { status: "unauthenticated" };
        return had;
      },
    },
  });
  const latest = () => {
    const last = processes.at(-1);
    if (!last) throw new Error("no process was spawned");
    return last;
  };
  return { runner, state, processes, refreshed, latest };
}

const tick = async (times = 8) => {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
};

describe("Antigravity setup", () => {
  it("installs Google's CLI without npm or a shell", async () => {
    const h = makeAntigravity();
    const { jobId } = h.runner.installStart({ driver: ProviderDriverKind.make("antigravity") });
    await h.runner.drain();
    const status = h.runner.installStatus({ jobId });
    expect(status.state).toBe("succeeded");
    expect(status.log).toContain("Checksum verified.");
    expect(h.processes).toHaveLength(0);
    expect(h.state.installs).toBe(1);
    expect(h.refreshed).toEqual(["antigravity"]);
  });

  it("passes the resolved per-driver proxy environment into Antigravity install and cleans it up", async () => {
    const seenEnvs: Array<NodeJS.ProcessEnv | undefined> = [];
    let cleanedUp = 0;
    const runner = makeHarnessSetupRunner({
      spawn: () => {
        throw new Error("should not spawn");
      },
      platform: "linux",
      homeDir: "/home/unowork",
      baseEnv: () => ({ PATH: "/usr/bin" }),
      locateNpm: async () => null,
      probeUvAvailable: async () => false,
      resolveInstallEnvironment: async () => ({
        env: { HTTPS_PROXY: "http://uno:agy@127.0.0.1:33333" },
        cleanup: async () => {
          cleanedUp += 1;
        },
      }),
      resolveCliEnvironment: async () => ({ binaryPath: "agy", env: {} }),
      storeClaudeApiKey: async () => {},
      removeClaudeApiKey: async () => false,
      antigravity: {
        install: async (_log, env) => {
          seenEnvs.push(env);
          return { version: "1.5.16" };
        },
        auth: async () => ({ status: "unauthenticated" }),
        storeApiKey: async () => {},
        removeApiKey: async () => false,
        clearFileSignIn: async () => false,
      },
      refreshProvider: async () => {},
    });

    const { jobId } = runner.installStart({ driver: ProviderDriverKind.make("antigravity") });
    await runner.drain();
    expect(runner.installStatus({ jobId }).state).toBe("succeeded");
    expect(seenEnvs).toHaveLength(1);
    expect(seenEnvs[0]?.HTTPS_PROXY).toBe("http://uno:agy@127.0.0.1:33333");
    expect(cleanedUp).toBe(1);
  });

  it("stores a Gemini API key without running anything, and never logs it", async () => {
    const h = makeAntigravity();
    const { jobId } = h.runner.authStart({
      driver: "antigravity",
      method: "apiKey",
      apiKey: "AIza-TEST-KEY-123",
    });
    await h.runner.drain();
    const status = h.runner.authStatus({ jobId });
    expect(status.state).toBe("succeeded");
    expect(status.log).toContain("ANTIGRAVITY_GEMINI_API_KEY");
    expect(status.log).not.toContain("AIza-TEST-KEY-123");
    expect(h.state.storedKey).toBe("AIza-TEST-KEY-123");
    expect(h.processes).toHaveLength(0);
  });

  it("signs in anew over a sign-in that Google has ended", async () => {
    const h = makeAntigravity({
      auth: { status: "unauthenticated", type: "google-file", refused: true },
      file: true,
    });
    const { jobId } = h.runner.authStart({ driver: "antigravity", method: "oauth" });
    await tick();
    expect(h.latest().input.args).toEqual(["acp", "--login"]);
    expect(h.state.signedInAnew).toBe(0);
    h.latest().input.onExit({ code: 0, signal: null });
    await h.runner.drain();
    expect(h.runner.authStatus({ jobId }).state).toBe("succeeded");
    expect(h.state.signedInAnew).toBe(1);
  });

  it("runs `agy acp --login`: the Google link shows, then the pasted code goes in", async () => {
    const h = makeAntigravity();
    const { jobId } = h.runner.authStart({ driver: "antigravity", method: "oauth" });
    await tick();
    const child = h.latest();
    expect(child.input.args).toEqual(["acp", "--login"]);
    expect(child.input.env.SSH_CONNECTION).toBe("127.0.0.1 0 127.0.0.1 0");
    child.input.onOutput(LOGIN_OUTPUT);
    const waiting = h.runner.authStatus({ jobId });
    expect(waiting.verificationUrl).toBe(LOGIN_URL);
    expect(waiting.needsCodeInput).toBe(true);

    expect(() => h.runner.authSubmitCode({ jobId, code: "https://evil.example/?code=x" })).toThrow(
      /not the code/,
    );
    expect(child.stdin).toEqual([]);
    h.runner.authSubmitCode({ jobId, code: "4/0Ab-code_1" });
    expect(child.stdin).toEqual(["4/0Ab-code_1\n"]);

    child.input.onExit({ code: 0, signal: null });
    await h.runner.drain();
    expect(h.runner.authStatus({ jobId }).state).toBe("succeeded");
    expect(h.refreshed).toEqual(["antigravity"]);
  });

  it("is done at once when this computer's Antigravity is already signed in", async () => {
    const h = makeAntigravity({
      auth: { status: "authenticated", type: "google-keyring", label: "Google account" },
    });
    const { jobId } = h.runner.authStart({ driver: "antigravity", method: "oauth" });
    await h.runner.drain();
    const status = h.runner.authStatus({ jobId });
    expect(status.state).toBe("succeeded");
    expect(status.log).toContain("already signed in");
    expect(h.processes).toHaveLength(0);
  });

  it("starts no login when the sign-in is cancelled before it began", async () => {
    const h = makeAntigravity();
    const { jobId } = h.runner.authStart({ driver: "antigravity", method: "oauth" });
    h.runner.authCancel({ driver: "antigravity" });
    await h.runner.drain();
    expect(h.runner.authStatus({ jobId }).state).toBe("failed");
    expect(h.processes).toHaveLength(0);
  });

  it("signs in, stores API keys, and signs out a second Antigravity account in its own --gemini-dir", async () => {
    const workId = "antigravity_account_work1234" as ProviderInstanceId;
    const h = makeAntigravity({
      auth: { status: "authenticated", type: "google-keyring", label: "Google account" },
      slots: {
        [workId]: { auth: { status: "unauthenticated" }, file: false },
      },
    });
    const { jobId } = h.runner.authStart({
      driver: "antigravity",
      method: "oauth",
      instanceId: workId,
    });
    await tick();
    const child = h.latest();
    expect(child.input.args).toEqual([
      "acp",
      "--gemini-dir",
      `/home/unowork/.uno-accounts/${workId}`,
      "--login",
    ]);
    child.input.onOutput(LOGIN_OUTPUT);
    h.runner.authSubmitCode({ jobId, code: "4/0Ab-work_2" });
    expect(child.stdin).toEqual(["4/0Ab-work_2\n"]);
    child.input.onExit({ code: 0, signal: null });
    await h.runner.drain();
    expect(h.runner.authStatus({ jobId }).state).toBe("succeeded");
    expect(h.refreshed).toEqual([workId]);

    // API key on the second account leaves the default slot untouched.
    const keyJob = h.runner.authStart({
      driver: "antigravity",
      method: "apiKey",
      apiKey: "AIza-WORK-KEY",
      instanceId: workId,
    });
    await h.runner.drain();
    expect(h.runner.authStatus({ jobId: keyJob.jobId }).state).toBe("succeeded");
    expect(h.state.slots.get(workId)?.storedKey).toBe("AIza-WORK-KEY");
    expect(h.state.storedKey).toBeUndefined();

    // Signing out the second account clears only its own credentials and never trips the app keyring error.
    h.state.slots.get(workId)!.auth = { status: "authenticated", type: "google-file" };
    h.state.slots.get(workId)!.file = true;
    await expect(
      h.runner.authSignOut({ driver: "antigravity", instanceId: workId }),
    ).resolves.toEqual({ driver: "antigravity", signedOut: true });
    expect(h.state.slots.get(workId)?.file).toBe(false);
    expect(h.state.slots.get(workId)?.storedKey).toBeUndefined();
    expect(h.state.auth.type).toBe("google-keyring");
  });

  it("signs out of Uno Work's own sign-in and key", async () => {
    const h = makeAntigravity({
      auth: { status: "authenticated", type: "google-file" },
      file: true,
      storedKey: "AIza-TEST",
    });
    await expect(h.runner.authSignOut({ driver: "antigravity" })).resolves.toEqual({
      driver: "antigravity",
      signedOut: true,
    });
    expect(h.state.file).toBe(false);
    expect(h.state.storedKey).toBeUndefined();
    expect(h.processes).toHaveLength(0);
  });

  it("leaves the Antigravity app's own sign-in to the app", async () => {
    const h = makeAntigravity({ auth: { status: "authenticated", type: "google-keyring" } });
    const result = await h.runner.authSignOut({ driver: "antigravity" });
    expect(result.signedOut).toBe(false);
    expect(result.error).toMatch(/Antigravity app/);
  });
});
