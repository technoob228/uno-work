import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { antigravityTokenFile } from "./acp/AntigravityAcpSupport.ts";
import { fileTrace, makeAntigravitySignInTrace, makeClaudeSignInTrace } from "./signInTrace.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sign-in-trace-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("What a sign-in leaves on the disk", () => {
  it("is the file's time and size, never its text", async () => {
    const file = join(dir, "auth.json");
    expect(await fileTrace(file)).toBe("-");
    await writeFile(file, "made-up-secret");
    const seen = await fileTrace(file);
    expect(seen).toMatch(/^[\d.]+:14$/);
    expect(seen).not.toContain("secret");
  });

  it("Claude: an account named in its state file is a sign-in, a rewrite of the file is not", async () => {
    const stateFile = join(dir, ".claude.json");
    const trace = makeClaudeSignInTrace({ credentialsFile: join(dir, "none.json"), stateFile });
    expect(await trace()).toBe("-|-");
    await writeFile(stateFile, JSON.stringify({ numStartups: 1 }));
    expect(await trace()).toBe("-|-");
    await writeFile(stateFile, JSON.stringify({ numStartups: 2, oauthAccount: { a: 1 } }));
    expect(await trace()).toBe("-|account");
    await utimes(stateFile, new Date(1), new Date(1));
    expect(await trace()).toBe("-|account");
  });
});

describe("What an Antigravity sign-in leaves behind", () => {
  const MINUTE = 60_000;
  /** A Mac with nobody signed in to Antigravity; the keyring look is counted, never run. */
  const onMac = async (executable: string | null) => {
    const home = dir;
    const state = { executable, inKeyring: false, looks: 0, at: 1_000_000 };
    const trace = makeAntigravitySignInTrace({
      executable: async () => state.executable,
      environment: { HOME: home },
      platform: "darwin",
      home,
      keyringLook: async () => {
        state.looks += 1;
        return state.inKeyring;
      },
      now: () => state.at,
    });
    /** One look every 5 seconds, as SignInWatch takes them. */
    const watchFor = async (ms: number) => {
      let last = "";
      for (let passed = 0; passed < ms; passed += 5_000) {
        last = await trace();
        state.at += 5_000;
      }
      return last;
    };
    return { home, state, trace, watchFor };
  };

  it("never asks the keyring on a computer without Antigravity", async () => {
    const mac = await onMac(null);
    const before = await mac.watchFor(10 * MINUTE);
    expect(mac.state.looks).toBe(0);
    // Installed a moment ago: looked at right away, and the change is seen.
    mac.state.executable = "/opt/homebrew/bin/agy";
    expect(await mac.trace()).not.toBe(before);
    expect(mac.state.looks).toBe(1);
  });

  it("asks it once a minute while nobody is signed in, and sees the sign-in then", async () => {
    const mac = await onMac("/opt/homebrew/bin/agy");
    const signedOut = await mac.watchFor(10 * MINUTE);
    expect(mac.state.looks).toBe(10);
    mac.state.inKeyring = true;
    expect(await mac.watchFor(MINUTE + 5_000)).not.toBe(signedOut);
  });

  it("a sign-in kept in a file is seen at the next look, the keyring's minute doesn't hold it", async () => {
    const mac = await onMac("/opt/homebrew/bin/agy");
    const signedOut = await mac.trace();
    const file = antigravityTokenFile({ HOME: mac.home }, mac.home);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ token: { refresh_token: "test" } }));
    mac.state.at += 5_000;
    expect(await mac.trace()).not.toBe(signedOut);
    expect(mac.state.looks).toBe(1);
  });
});
