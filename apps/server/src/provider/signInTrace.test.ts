import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fileTrace, makeClaudeSignInTrace } from "./signInTrace.ts";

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
