import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { probeAgentCli } from "./agentCliProbe.ts";

let base: string;
beforeEach(() => {
  base = fs.mkdtempSync(nodePath.join(os.tmpdir(), "agent-cli-probe-test-"));
});
afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

/** A CLI that names its version and does `then` when asked for anything else. */
function verdict(kind: "claude" | "codex", then: string) {
  const executable = nodePath.join(base, kind);
  const body = `[ "$1" = "--version" ] && { echo 2.2.0; exit 0; }\n${then}`;
  fs.writeFileSync(executable, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return probeAgentCli({ kind, executable, version: "2.2.0", env: process.env });
}

describe.each(["claude", "codex"] as const)("the check of %s", (kind) => {
  it("has no answer when the computer got in the way", async () => {
    for (const then of [
      "kill -KILL $$",
      "kill -TERM $$",
      "kill -HUP $$",
      "kill -ABRT $$",
      `echo "ENOSPC: no space left on device, write" >&2; exit 1`,
      `echo "Error: Cannot allocate memory (os error 12)" >&2; exit 1`,
    ]) {
      expect((await verdict(kind, then)).kind, then).toBe("unclear");
    }
  });

  it("says no to a build that doesn't work", async () => {
    for (const then of [`echo "error: unknown option '--x'" >&2; exit 1`, "kill -SEGV $$"]) {
      expect((await verdict(kind, then)).kind, then).toBe("bad");
    }
  });
});
