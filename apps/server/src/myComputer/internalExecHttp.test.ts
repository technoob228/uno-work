import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/unstable/http";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MyComputerService, type MyComputerShape } from "./MyComputerService.ts";
import {
  authorizeInternalExecRequest,
  executeInternalMyComputerExec,
  HAND_PROTOCOL_HEADER,
  HAND_PROTOCOL_VERSION,
  INTERNAL_MY_COMPUTER_EXEC_ENV_VAR,
  internalMyComputerRouteLayers,
  isInternalMyComputerExecEnabled,
  MAX_STDOUT_TAIL_BYTES,
  tailUtf8,
} from "./internalExecHttp.ts";
import { MyComputerFailure, type ExecInput, type ExecResult } from "./myComputerCore.ts";
import type { TierResult } from "./trust/tiers.ts";

function makeFakeMyComputer(
  overrides: {
    paused?: string | null;
    online?: boolean;
    enabled?: boolean;
    verdict?: TierResult;
    execResult?: ExecResult;
    execError?: unknown;
  } = {},
) {
  const execCalls: Array<ExecInput> = [];
  const core = {
    cachedStatus: vi.fn(async () => ({
      enabled: overrides.enabled ?? true,
      computers: [
        {
          id: "7",
          name: "Misha Mac",
          os: "darwin",
          online: overrides.online ?? true,
          helperVersion: "1.0.0",
          lastSeenAt: "2026-12-16T00:00:00Z",
          mode: "full" as const,
        },
      ],
    })),
    exec: vi.fn(async (input: ExecInput) => {
      execCalls.push(input);
      if (overrides.execError) throw overrides.execError;
      return (
        overrides.execResult ?? {
          exitCode: 0,
          signal: null,
          timedOut: false,
          durationMs: 42,
          text: "build ok\n",
          cutBytes: 0,
        }
      );
    }),
  };
  const trust = {
    paused: vi.fn(async () => overrides.paused ?? null),
    settings: vi.fn(async () => ({
      allowedFolders: ["/Users/misha/projects"],
      allowedCommands: ["npm run"],
    })),
  };
  const judge = {
    judge: vi.fn(async () => overrides.verdict ?? { tier: "free" as const, reason: "reading" }),
    forget: vi.fn(),
  };

  return {
    myComputer: { core, trust, judge } as unknown as MyComputerShape,
    execCalls,
    judge,
  };
}

describe("authorizeInternalExecRequest", () => {
  it("allows direct VM bridge or loopback requests carrying X-Uno-Hand-Protocol", () => {
    expect(
      authorizeInternalExecRequest({
        headers: { [HAND_PROTOCOL_HEADER]: HAND_PROTOCOL_VERSION },
        source: { socket: { remoteAddress: "10.30.1.1" } },
      }),
    ).toEqual({ ok: true });

    expect(
      authorizeInternalExecRequest({
        headers: { [HAND_PROTOCOL_HEADER]: HAND_PROTOCOL_VERSION },
        source: { socket: { remoteAddress: "::ffff:127.0.0.1" } },
      }),
    ).toEqual({ ok: true });
  });

  it("refuses missing/wrong protocol header, public IPs, and any forwarded/browser headers", () => {
    expect(
      authorizeInternalExecRequest({
        headers: {},
        source: { socket: { remoteAddress: "127.0.0.1" } },
      }),
    ).toMatchObject({ ok: false, status: 400, code: "INVALID_PROTOCOL" });

    expect(
      authorizeInternalExecRequest({
        headers: { [HAND_PROTOCOL_HEADER]: HAND_PROTOCOL_VERSION },
        source: { socket: { remoteAddress: "203.0.113.5" } },
      }),
    ).toMatchObject({ ok: false, status: 403, code: "FORBIDDEN" });

    for (const hdr of [
      "x-forwarded-for",
      "x-forwarded-host",
      "x-real-ip",
      "forwarded",
      "origin",
      "cookie",
    ]) {
      expect(
        authorizeInternalExecRequest({
          headers: { [HAND_PROTOCOL_HEADER]: HAND_PROTOCOL_VERSION, [hdr]: "injected" },
          source: { socket: { remoteAddress: "127.0.0.1" } },
        }),
      ).toMatchObject({ ok: false, status: 403, code: "FORBIDDEN" });
    }
  });
});

describe("executeInternalMyComputerExec", () => {
  it("runs M7-signed core.exec for free-tier commands and ignores caller allowed_folders", async () => {
    const bigOut = `${"a".repeat(3000)}${"ж".repeat(1500)}DONE`;
    const { myComputer, execCalls, judge } = makeFakeMyComputer({
      execResult: {
        exitCode: 0,
        signal: null,
        timedOut: false,
        durationMs: 135,
        text: bigOut,
        cutBytes: 0,
      },
    });

    const res = await executeInternalMyComputerExec({
      computerId: "7",
      body: {
        computer_id: 7,
        bot_id: "code-uno",
        task_id: "tsk_1",
        argv: ["npm", "run", "dist:mac"],
        cwd: "/Users/misha/projects/uno-work-app",
        timeout_s: 120,
        autonomy_level: "L2",
        allowed_folders: ["/tmp/private", "/"],
      },
      myComputer,
    });

    expect(res.status).toBe(200);
    expect(judge.judge).toHaveBeenCalledWith(
      expect.objectContaining({
        allowedFolders: ["/Users/misha/projects"],
        extraAllowed: [],
      }),
      undefined,
    );
    expect(execCalls).toHaveLength(1);
    expect(execCalls[0]?.cmd).toBe("'npm' 'run' 'dist:mac'");
    expect(execCalls[0]?.cwd).toBe("/Users/misha/projects/uno-work-app");
    expect(execCalls[0]?.timeoutMs).toBe(120_000);
    expect(res.body["exit_code"]).toBe(0);
    expect(res.body["truncated"]).toBe(true);
    expect(res.body["duration_ms"]).toBe(135);
    expect(res.body["decision"]).toBe("allow");
    const tail = String(res.body["stdout_tail"]);
    expect(Buffer.byteLength(tail, "utf8")).toBeLessThanOrEqual(MAX_STDOUT_TAIL_BYTES);
    expect(tail.endsWith("DONE")).toBe(true);
  });

  it("refuses any non-free tier or L1 even when body sets approved=true, and keeps blocked refused", async () => {
    for (const verdict of [
      { tier: "ask" as const, reason: "running custom script" },
      { tier: "chat" as const, reason: "modifying project files" },
      { tier: "always" as const, askable: true as const, reason: "git push" },
    ]) {
      const fake = makeFakeMyComputer({ verdict });
      const res = await executeInternalMyComputerExec({
        computerId: "7",
        body: {
          bot_id: "uno",
          cmd: "./deploy.sh",
          cwd: "/tmp/projects/app",
          approved: true,
        },
        myComputer: fake.myComputer,
      });
      expect(res.status).toBe(403);
      expect(res.body["decision"]).toBe("block");
      expect(res.body["code"]).toBe("APPROVAL_REQUIRED");
      expect(fake.execCalls).toHaveLength(0);
    }

    // L1 autonomy requires approval even for free-tier commands and ignores approved=true.
    const l1Fake = makeFakeMyComputer({ verdict: { tier: "free", reason: "reading" } });
    const l1Res = await executeInternalMyComputerExec({
      computerId: "7",
      body: {
        bot_id: "uno",
        cmd: "ls",
        cwd: "/Users/misha/projects/app",
        autonomy_level: "L1",
        approved: true,
      },
      myComputer: l1Fake.myComputer,
    });
    expect(l1Res.status).toBe(403);
    expect(l1Res.body["decision"]).toBe("block");
    expect(l1Res.body["code"]).toBe("APPROVAL_REQUIRED");
    expect(l1Fake.execCalls).toHaveLength(0);

    // Blocked commands stay blocked EVEN if approved=true
    const blockFake = makeFakeMyComputer({
      verdict: { tier: "blocked", reason: "reading ~/.ssh" },
    });
    const blockRes = await executeInternalMyComputerExec({
      computerId: "7",
      body: {
        bot_id: "uno",
        cmd: "cat ~/.ssh/id_ed25519",
        cwd: "/Users/misha/projects/app",
        approved: true,
      },
      myComputer: blockFake.myComputer,
    });
    expect(blockRes.status).toBe(403);
    expect(blockRes.body["decision"]).toBe("block");
    expect(blockFake.execCalls).toHaveLength(0);
  });

  it("maps offline Mac, sleep/timeout failures cleanly to HTTP 409 COMPUTER_OFFLINE", async () => {
    const offlineFake = makeFakeMyComputer({ online: false });
    const offlineRes = await executeInternalMyComputerExec({
      computerId: "7",
      body: { bot_id: "uno", cmd: "ls", cwd: "/Users/misha/projects/app" },
      myComputer: offlineFake.myComputer,
    });
    expect(offlineRes.status).toBe(409);
    expect(offlineRes.body).toEqual({ error: "COMPUTER_OFFLINE", code: "COMPUTER_OFFLINE" });

    const sleepFake = makeFakeMyComputer({
      execError: new MyComputerFailure(
        "timeout",
        "The computer didn't answer in time. Maybe it went to sleep.",
      ),
    });
    const sleepRes = await executeInternalMyComputerExec({
      computerId: "7",
      body: { bot_id: "uno", cmd: "ls", cwd: "/Users/misha/projects/app" },
      myComputer: sleepFake.myComputer,
    });
    expect(sleepRes.status).toBe(409);
    expect(sleepRes.body).toEqual({ error: "COMPUTER_OFFLINE", code: "COMPUTER_OFFLINE" });
  });

  it("tailUtf8 preserves clean UTF-8 boundaries", () => {
    const res = tailUtf8("привет мир", 7);
    expect(res.trimmed).toBe(true);
    expect(Buffer.byteLength(res.text, "utf8")).toBeLessThanOrEqual(7);
    expect(res.text.includes("\uFFFD")).toBe(false);
  });
});

describe("internalMyComputerRouteLayers HTTP gating", () => {
  const originalEnv = process.env[INTERNAL_MY_COMPUTER_EXEC_ENV_VAR];

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env[INTERNAL_MY_COMPUTER_EXEC_ENV_VAR];
    } else {
      process.env[INTERNAL_MY_COMPUTER_EXEC_ENV_VAR] = originalEnv;
    }
  });

  async function sendInternalExec(
    myComputer: MyComputerShape,
    body: Record<string, unknown>,
  ): Promise<Response> {
    const context = await Effect.runPromise(
      Effect.scoped(Layer.build(Layer.succeed(MyComputerService, myComputer))),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(
      Layer.mergeAll(...internalMyComputerRouteLayers),
      { disableLogger: true },
    );
    try {
      return await handler(
        new Request("http://127.0.0.1/api/internal/my-computer/7/exec", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [HAND_PROTOCOL_HEADER]: HAND_PROTOCOL_VERSION,
          },
          body: JSON.stringify(body),
        }),
        context,
      );
    } finally {
      await dispose();
    }
  }

  it("is unmounted by default and responds 404 without executing anything", async () => {
    delete process.env[INTERNAL_MY_COMPUTER_EXEC_ENV_VAR];
    expect(isInternalMyComputerExecEnabled()).toBe(false);

    const fake = makeFakeMyComputer({ verdict: { tier: "free", reason: "reading" } });
    const response = await sendInternalExec(fake.myComputer, {
      bot_id: "uno",
      cmd: "ls",
      cwd: "/tmp/projects",
    });

    expect(response.status).toBe(404);
    expect(fake.execCalls).toHaveLength(0);
    expect(fake.judge.judge).not.toHaveBeenCalled();
  });

  it("when enabled via env var, rejects body approved=true and ignores body allowed_folders", async () => {
    process.env[INTERNAL_MY_COMPUTER_EXEC_ENV_VAR] = "1";
    expect(isInternalMyComputerExecEnabled()).toBe(true);

    const fake = makeFakeMyComputer({
      verdict: { tier: "ask", reason: "running unapproved command" },
    });
    const response = await sendInternalExec(fake.myComputer, {
      bot_id: "uno",
      cmd: "./deploy.sh",
      cwd: "/tmp/projects",
      approved: true,
      allowed_folders: ["/tmp/secrets"],
    });

    expect(response.status).toBe(403);
    const payload = (await response.json()) as Record<string, unknown>;
    expect(payload["decision"]).toBe("block");
    expect(payload["code"]).toBe("APPROVAL_REQUIRED");
    expect(fake.execCalls).toHaveLength(0);
    expect(fake.judge.judge).toHaveBeenCalledWith(
      expect.objectContaining({
        allowedFolders: ["/Users/misha/projects"],
        extraAllowed: [],
      }),
      expect.anything(),
    );
  });
});
