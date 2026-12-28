import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  accountRequest,
  accountTransport,
  toastAdd,
  MockAccountHttpError,
  MockAccountSignInRequiredError,
} = vi.hoisted(() => {
  class HoistedAccountHttpError extends Error {
    readonly status: number;
    readonly body: unknown;
    constructor(status: number, message = `HTTP ${status}`, body: unknown = null) {
      super(message);
      this.status = status;
      this.body = body;
    }
  }
  class HoistedAccountSignInRequiredError extends Error {}
  return {
    accountRequest: vi.fn(),
    accountTransport: vi.fn<() => "work-proxy" | "desktop" | "none">(() => "work-proxy"),
    toastAdd: vi.fn(),
    MockAccountHttpError: HoistedAccountHttpError,
    MockAccountSignInRequiredError: HoistedAccountSignInRequiredError,
  };
});

vi.mock("../account/unoAccount", () => ({
  AccountHttpError: MockAccountHttpError,
  AccountSignInRequiredError: MockAccountSignInRequiredError,
  accountRequest: (...args: unknown[]) => accountRequest(...args),
  accountTransport: () => accountTransport(),
}));
vi.mock("../components/ui/toast", () => ({
  toastManager: { add: (...args: unknown[]) => toastAdd(...args) },
}));
vi.mock("../lib/externalLinks", () => ({ openUntrustedLinkExternally: vi.fn(() => true) }));

import { featureFlagDefault } from "../featureFlags";
import { parseDeployApprovals } from "./deployApprovals.logic";
import {
  focusDeployRequest,
  freezeDeploys,
  nextPollDelay,
  refreshDeployApprovals,
  resetDeployApprovalsGate,
  setDeployApprovalsEnabled,
  useDeployApprovalsStore,
} from "./deployApprovalsStore";

const ANSWER = {
  approver: true,
  frozen: false,
  web: false,
  passkeys: 0,
  requests: [{ id: 3, machine: "box-142", summary: "x", minutes: 10, status: "requested" }],
};

describe("deployApprovalsStore (single global freeze button + Labs cards flag)", () => {
  beforeEach(() => {
    accountRequest.mockReset().mockResolvedValue(ANSWER);
    accountTransport.mockReset().mockReturnValue("work-proxy");
    toastAdd.mockReset();
    setDeployApprovalsEnabled(false);
    resetDeployApprovalsGate();
  });

  it("keeps deployApprovals Labs flag off by default on prod and stage channels", () => {
    expect(featureFlagDefault("deployApprovals", false)).toBe(false);
    expect(featureFlagDefault("deployApprovals", true)).toBe(false);
  });

  it("Labs off: silently checks approver + frozen status and strips all per-deploy requests", async () => {
    const gate = await refreshDeployApprovals();
    expect(accountRequest).toHaveBeenCalledTimes(1);
    expect(accountRequest).toHaveBeenCalledWith("GET", "/api/v1/ops-gate/inbox");
    expect(gate?.approver).toBe(true);
    expect(gate?.frozen).toBe(false);
    expect(gate?.requests).toEqual([]);
    const state = useDeployApprovalsStore.getState();
    expect(state.enabled).toBe(false);
    expect(state.stopped).toBe(false);
    expect(state.gate?.requests).toEqual([]);
  });

  it("Labs off: ignores focusDeployRequest so no dialog ever opens", () => {
    const parsed = parseDeployApprovals(ANSWER);
    focusDeployRequest(parsed.requests[0]!);
    expect(useDeployApprovalsStore.getState().focused).toBeNull();
    expect(accountRequest).not.toHaveBeenCalled();
  });

  it("stops immediately with zero requests when accountTransport is none", async () => {
    accountTransport.mockReturnValue("none");
    expect(await refreshDeployApprovals()).toBeNull();
    expect(accountRequest).not.toHaveBeenCalled();
    expect(useDeployApprovalsStore.getState().stopped).toBe(true);
    expect(useDeployApprovalsStore.getState().gate?.approver).toBe(false);
  });

  it("non-approver (approver: false) stops immediately after 1 request with zero UI", async () => {
    accountRequest.mockResolvedValueOnce({ approver: false, frozen: false, requests: [] });
    const gate = await refreshDeployApprovals();
    expect(accountRequest).toHaveBeenCalledTimes(1);
    expect(gate?.approver).toBe(false);
    expect(useDeployApprovalsStore.getState().stopped).toBe(true);
    expect(useDeployApprovalsStore.getState().needsSignIn).toBe(false);
  });

  it("stops immediately after 1 request on 401, 403, 404, or sign-in required", async () => {
    const cases = [
      { err: new MockAccountSignInRequiredError(), expectSignIn: true },
      { err: new MockAccountHttpError(401), expectSignIn: true },
      { err: new MockAccountHttpError(403), expectSignIn: false },
      { err: new MockAccountHttpError(404), expectSignIn: false },
    ];
    for (const { err, expectSignIn } of cases) {
      resetDeployApprovalsGate();
      accountRequest.mockRejectedValueOnce(err);
      expect(await refreshDeployApprovals()).toBeNull();
      const state = useDeployApprovalsStore.getState();
      expect(state.stopped).toBe(true);
      expect(state.gate?.approver).toBe(false);
      expect(state.needsSignIn).toBe(expectSignIn);
    }
  });

  it("keeps previous approver gate and does not permanently stop on transient 500", async () => {
    await refreshDeployApprovals();
    accountRequest.mockRejectedValueOnce(new MockAccountHttpError(500));
    expect(await refreshDeployApprovals()).toBeNull();
    const state = useDeployApprovalsStore.getState();
    expect(state.stopped).toBe(false);
    expect(state.gate?.approver).toBe(true);
  });

  it("Labs on: keeps waiting requests; Labs off again: drops requests while keeping approver status", async () => {
    setDeployApprovalsEnabled(true);
    const gate = await refreshDeployApprovals();
    expect(gate?.requests).toHaveLength(1);
    setDeployApprovalsEnabled(false);
    const state = useDeployApprovalsStore.getState();
    expect(state.gate?.approver).toBe(true);
    expect(state.gate?.requests).toEqual([]);
    expect(state.focused).toBeNull();
  });

  it("Labs turned off while asking: drops requests from the in-flight response", async () => {
    setDeployApprovalsEnabled(true);
    const pending = refreshDeployApprovals();
    setDeployApprovalsEnabled(false);
    const gate = await pending;
    expect(gate?.approver).toBe(true);
    expect(gate?.requests).toEqual([]);
    expect(useDeployApprovalsStore.getState().gate?.requests).toEqual([]);
  });

  it("polls lightly (60s visible, paused hidden) when Labs is off, and fast/15s/60s when Labs is on", () => {
    const now = 10_000;
    // Freeze-only mode (Labs off): 60s when visible, paused (null) when hidden, ignores fastUntil.
    expect(nextPollDelay({ visible: true, nowMs: now, fastUntil: now + 60_000, cardsEnabled: false })).toBe(
      60_000,
    );
    expect(nextPollDelay({ visible: false, nowMs: now, fastUntil: now + 60_000, cardsEnabled: false })).toBeNull();
    // Full Labs cards mode: 3s fast, 15s visible, 60s hidden.
    expect(nextPollDelay({ visible: true, nowMs: now, fastUntil: now + 5_000, cardsEnabled: true })).toBe(3_000);
    expect(nextPollDelay({ visible: true, nowMs: now, fastUntil: 0, cardsEnabled: true })).toBe(15_000);
    expect(nextPollDelay({ visible: false, nowMs: now, fastUntil: 0, cardsEnabled: true })).toBe(60_000);
  });

  it("freezeDeploys calls POST /api/v1/ops-gate/inbox/freeze, toasts, flips frozen, and refreshes", async () => {
    await refreshDeployApprovals();
    accountRequest
      .mockResolvedValueOnce({ ok: true, message: "🧊 Выкатки заморожены" })
      .mockResolvedValueOnce({ ...ANSWER, frozen: true });

    await freezeDeploys();

    expect(accountRequest).toHaveBeenNthCalledWith(2, "POST", "/api/v1/ops-gate/inbox/freeze");
    expect(accountRequest).toHaveBeenNthCalledWith(3, "GET", "/api/v1/ops-gate/inbox");
    expect(toastAdd).toHaveBeenCalledWith({ type: "success", title: "🧊 Выкатки заморожены" });
    expect(useDeployApprovalsStore.getState().gate?.frozen).toBe(true);
    expect(useDeployApprovalsStore.getState().busy.freeze).toBeUndefined();
  });

  it("freezeDeploys refuses to POST for non-approvers, uninitialized state, or already-frozen gate", async () => {
    // Uninitialized (gate === null): outsider / before check.
    await freezeDeploys();
    expect(accountRequest).not.toHaveBeenCalled();

    // Non-approver: must never fire POST.
    accountRequest.mockResolvedValueOnce({ approver: false, frozen: false, requests: [] });
    await refreshDeployApprovals();
    accountRequest.mockClear();
    await freezeDeploys();
    expect(accountRequest).not.toHaveBeenCalled();

    // Already frozen: idempotent no-op.
    resetDeployApprovalsGate();
    accountRequest.mockResolvedValueOnce({ ...ANSWER, frozen: true });
    await refreshDeployApprovals();
    accountRequest.mockClear();
    await freezeDeploys();
    expect(accountRequest).not.toHaveBeenCalled();
  });

  it("freezeDeploys surfaces error toast when freeze POST fails and refreshes gate state", async () => {
    await refreshDeployApprovals();
    accountRequest
      .mockRejectedValueOnce(new MockAccountHttpError(500, "gate unavailable"))
      .mockResolvedValueOnce(ANSWER);

    await freezeDeploys();

    expect(toastAdd).toHaveBeenCalledWith({
      type: "error",
      title: "Не получилось закрыть выкатки",
      description: "gate unavailable",
    });
    expect(useDeployApprovalsStore.getState().gate?.frozen).toBe(false);
    expect(useDeployApprovalsStore.getState().busy.freeze).toBeUndefined();
  });
});
