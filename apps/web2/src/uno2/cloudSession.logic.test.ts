import { describe, expect, it, vi } from "vitest";

import {
  CLOUD_SESSION_PATH,
  CLOUD_SESSION_PROBLEM_TEXT,
  CLOUD_SESSION_SIGN_IN_PATH,
  type CloudSessionRequest,
  cloudSessionLabel,
  cloudSessionPathFrom,
  cloudSessionProblem,
  cloudSessionStateLine,
  consoleRefusal,
  ensureCloudSession,
  isCloudSessionSource,
  probeCloudSessionPath,
  requestCloudSessionSignInLink,
} from "./cloudSession.logic";

/** What `accountRequest` throws: `AccountHttpError` with `.status` and `.body`. */
function refusal(status: number, body: unknown): Error {
  return Object.assign(new Error(`${status}`), { status, body });
}

const SESSION = {
  state: "ready",
  clean_ip: true,
  included_in_plan: true,
  plan: "Plus",
  label:
    "Personal cloud session with clean IP (included in Plus) — auth only, your code never runs here",
};

describe("the one switch: old way or the personal cloud session", () => {
  it("takes the new way on 200 with a cloud session", () => {
    expect(cloudSessionPathFrom({ ok: true, body: { cloud_session: SESSION } })).toEqual({
      kind: "session",
      session: { state: "ready", cleanIp: true, includedInPlan: true, plan: "Plus" },
    });
  });

  it("takes the new way on 404 NOT_FOUND: on, nothing made yet", () => {
    const error = refusal(404, { error: "NOT_FOUND", detail: "no personal cloud session yet" });
    expect(cloudSessionPathFrom({ ok: false, error })).toEqual({ kind: "session", session: null });
  });

  it.each([
    ["not on for the account (404 NOT_ENABLED)", refusal(404, { error: "NOT_ENABLED" })],
    ["an older console: plain 404", refusal(404, "404 page not found\n")],
    ["an older console: 404 without a code", refusal(404, null)],
    ["the Work interface's route list refuses (403)", refusal(403, { error: "FORBIDDEN" })],
    ["no such method (405)", refusal(405, "Method Not Allowed")],
    ["console down (502)", refusal(502, "Bad Gateway")],
    ["signed out (no status)", new Error("Sign in with Uno to see and add your computers.")],
    ["offline", new TypeError("Failed to fetch")],
  ])("stays on the old way: %s", (_label, error) => {
    expect(cloudSessionPathFrom({ ok: false, error })).toEqual({ kind: "legacy" });
  });

  it("stays on the old way when a 200 isn't the contract", () => {
    expect(cloudSessionPathFrom({ ok: true, body: { sources: [] } })).toEqual({ kind: "legacy" });
    expect(cloudSessionPathFrom({ ok: true, body: { cloud_session: { state: "odd" } } })).toEqual({
      kind: "legacy",
    });
    expect(cloudSessionPathFrom({ ok: true, body: "<html>" })).toEqual({ kind: "legacy" });
  });

  it("asks GET …/token-vm and never throws", async () => {
    const ok = vi.fn<CloudSessionRequest>(async () => ({ cloud_session: SESSION }));
    expect((await probeCloudSessionPath(ok)).kind).toBe("session");
    expect(ok).toHaveBeenCalledWith("GET", CLOUD_SESSION_PATH);
    const old = vi.fn<CloudSessionRequest>(async () => {
      throw refusal(403, { error: "FORBIDDEN" });
    });
    expect(await probeCloudSessionPath(old)).toEqual({ kind: "legacy" });
  });
});

describe("refusals in the person's words", () => {
  it.each([
    [403, { error: "TOKEN_VM_NOT_IN_PLAN", detail: "…Mac…Plus" }, "not_in_plan"],
    [402, { error: "SUBSCRIPTION_INACTIVE" }, "plan_paused"],
    [503, { error: "TRY_AGAIN_LATER" }, "busy"],
    [503, { error: "BOXES_UNAVAILABLE" }, "busy"],
    [
      409,
      { error: "WORK_MACHINE_STARTING: the machine is still starting — retry shortly" },
      "starting",
    ],
    [404, { error: "NOT_FOUND" }, "missing"],
    [404, { error: "NOT_ENABLED" }, "not_enabled"],
    [400, { error: "INVALID_REQUEST" }, "failed"],
    [500, { error: "INTERNAL_ERROR" }, "failed"],
  ] as const)("%i %o → %s", (status, body, problem) => {
    expect(cloudSessionProblem(refusal(status, body))).toBe(problem);
  });

  it("reads the code before a colon only", () => {
    expect(consoleRefusal(refusal(409, { error: "WORK_MACHINE_STARTING: …" }))).toEqual({
      status: 409,
      code: "WORK_MACHINE_STARTING",
    });
    expect(consoleRefusal(new Error("x"))).toEqual({ status: null, code: null });
  });

  it("never shows a system word", () => {
    const words = [
      ...Object.values(CLOUD_SESSION_PROBLEM_TEXT),
      cloudSessionLabel(null),
      cloudSessionStateLine("starting"),
      cloudSessionStateLine("error"),
    ].join(" ");
    expect(words).not.toMatch(/\bVM\b|machine|\bbox\b|server|RAM|token|this computer/i);
  });
});

describe("the words", () => {
  it("is the agreed sentence, built from the facts", () => {
    expect(
      cloudSessionLabel({ state: "ready", cleanIp: true, includedInPlan: true, plan: "Plus" }),
    ).toBe(
      "Personal cloud session with clean IP (included in Plus) — auth only, your code never runs here",
    );
    expect(
      cloudSessionLabel({ state: "ready", cleanIp: false, includedInPlan: true, plan: "" }),
    ).toBe("Personal cloud session — auth only, your code never runs here");
  });

  it("is calm while starting and quiet when ready", () => {
    expect(cloudSessionStateLine("starting")).toBe("Starting your cloud session…");
    expect(cloudSessionStateLine("ready")).toBeNull();
  });
});

describe("calls", () => {
  it("makes the session, and binds a plan with no machine id", async () => {
    const request = vi.fn<CloudSessionRequest>(async () => ({
      created: true,
      cloud_session: SESSION,
      source: {
        id: "aisrc_1",
        label: "Claude · Personal",
        kind: "harness_host",
        host_kind: "token_vm",
        host_state: "ready",
        harness_host_box_id: null,
      },
    }));
    const body = {
      provider: "anthropic" as const,
      label: "Claude · Personal",
      account_tag: "personal",
      roles: ["coder" as const],
      default_model: "claude-opus-5.5",
    };
    const result = await ensureCloudSession(request, body);
    expect(request).toHaveBeenCalledWith("POST", CLOUD_SESSION_PATH, body);
    expect(result.created).toBe(true);
    expect(result.session?.state).toBe("ready");
    expect(result.source?.id).toBe("aisrc_1");
    expect(JSON.stringify(request.mock.calls)).not.toContain("harness_host_box_id");

    const bare = vi.fn<CloudSessionRequest>(async () => ({
      created: false,
      cloud_session: SESSION,
      source: null,
    }));
    expect((await ensureCloudSession(bare)).source).toBeNull();
    expect(bare).toHaveBeenCalledWith("POST", CLOUD_SESSION_PATH, {});
  });

  it("passes 403 TOKEN_VM_NOT_IN_PLAN through for the two ways out", async () => {
    const request = vi.fn<CloudSessionRequest>(async () => {
      throw refusal(403, { error: "TOKEN_VM_NOT_IN_PLAN" });
    });
    await expect(ensureCloudSession(request)).rejects.toSatisfy(
      (error) => cloudSessionProblem(error) === "not_in_plan",
    );
  });

  it("waits out 409 WORK_MACHINE_STARTING for the sign-in link", async () => {
    let calls = 0;
    const request = vi.fn<CloudSessionRequest>(async () => {
      calls += 1;
      if (calls < 3) throw refusal(409, { error: "WORK_MACHINE_STARTING: still starting" });
      return { url: "https://x.example/pair#token=secret", expires_at: "2026-12-14T20:00:00Z" };
    });
    const sleep = vi.fn(async () => {});
    await expect(requestCloudSessionSignInLink(request, { sleep })).resolves.toBe(
      "https://x.example/pair#token=secret",
    );
    expect(request).toHaveBeenCalledWith("POST", CLOUD_SESSION_SIGN_IN_PATH, {});
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("gives up after its retries and passes other refusals at once", async () => {
    const starting = vi.fn<CloudSessionRequest>(async () => {
      throw refusal(409, { error: "WORK_MACHINE_STARTING" });
    });
    await expect(
      requestCloudSessionSignInLink(starting, { sleep: async () => {}, maxStartingRetries: 2 }),
    ).rejects.toSatisfy((error) => cloudSessionProblem(error) === "starting");
    expect(starting).toHaveBeenCalledTimes(3);

    const missing = vi.fn<CloudSessionRequest>(async () => {
      throw refusal(404, { error: "NOT_FOUND" });
    });
    await expect(
      requestCloudSessionSignInLink(missing, { sleep: async () => {} }),
    ).rejects.toSatisfy((error) => cloudSessionProblem(error) === "missing");
    expect(missing).toHaveBeenCalledTimes(1);
  });

  it("keeps the link out of any error", async () => {
    const empty = vi.fn<CloudSessionRequest>(async () => ({ url: "" }));
    await expect(requestCloudSessionSignInLink(empty)).rejects.toThrow(
      "No sign-in link came back.",
    );
  });
});

describe("a plan on the session", () => {
  it("is told by host_kind and host_state, never by a machine id or a name", () => {
    expect(
      isCloudSessionSource({
        kind: "harness_host",
        host_kind: "token_vm",
        host_state: "starting",
        harness_host_box_id: null,
      }),
    ).toBe(true);
    // The old way: a computer of the account, matched by its id as before.
    expect(
      isCloudSessionSource({
        kind: "harness_host",
        host_kind: "token_vm",
        harness_host_box_id: 101,
      }),
    ).toBe(false);
    expect(isCloudSessionSource({ kind: "harness_host", harness_host_box_id: null })).toBe(false);
    expect(
      isCloudSessionSource({ kind: "api_key", host_kind: "token_vm", host_state: "ready" }),
    ).toBe(false);
  });
});
