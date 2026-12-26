import { beforeEach, describe, expect, it, vi } from "vitest";

const { accountRequest, FakeAccountHttpError } = vi.hoisted(() => {
  class HoistedAccountHttpError extends Error {
    readonly status: number;
    readonly body: unknown;
    readonly retryAfterMs: number | null;
    constructor(
      status: number,
      message: string,
      body: unknown = null,
      retryAfterMs: number | null = null,
    ) {
      super(message);
      this.status = status;
      this.body = body;
      this.retryAfterMs = retryAfterMs;
    }
  }
  return {
    accountRequest: vi.fn(),
    FakeAccountHttpError: HoistedAccountHttpError,
  };
});

vi.mock("../account/unoAccount", () => ({
  AccountHttpError: FakeAccountHttpError,
  AccountSignInRequiredError: class extends Error {},
  accountRequest: (...args: unknown[]) => accountRequest(...args),
  accountTransport: () => "work-proxy",
}));
vi.mock("../components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("../lib/externalLinks", () => ({ openUntrustedLinkExternally: vi.fn(() => true) }));

import { featureFlagDefault } from "../featureFlags";
import {
  ENROLL_FAST_POLL_WINDOW_MS,
  nextPollDelay,
  refreshDeployApprovals,
  requestEnroll,
  setDeployApprovalsEnabled,
  useDeployApprovalsStore,
} from "./deployApprovalsStore";

const ANSWER = {
  approver: true,
  frozen: false,
  web: true,
  passkeys: 0,
  requests: [
    {
      id: 3,
      machine: "box-142",
      summary: "x",
      minutes: 10,
      status: "requested",
      approve_url: "https://gate.uno4.work/r/3?do=a",
    },
  ],
};

describe("deploy approvals store and Touch ID enrollment", () => {
  beforeEach(() => {
    accountRequest.mockReset().mockResolvedValue(ANSWER);
    setDeployApprovalsEnabled(false);
  });

  it("is enabled by default on both release and stage channels", () => {
    expect(featureFlagDefault("deployApprovals", false)).toBe(true);
    expect(featureFlagDefault("deployApprovals", true)).toBe(true);
  });

  it("off: never asks the console, keeps nothing", async () => {
    expect(await refreshDeployApprovals()).toBeNull();
    expect(await requestEnroll()).toBe(false);
    expect(accountRequest).not.toHaveBeenCalled();
    expect(useDeployApprovalsStore.getState().gate).toBeNull();
  });

  it("on: asks; off again: the cards, enroll state and counts are gone", async () => {
    setDeployApprovalsEnabled(true);
    const gate = await refreshDeployApprovals();
    expect(accountRequest).toHaveBeenCalledWith("GET", "/api/v1/ops-gate/inbox");
    expect(gate?.requests).toHaveLength(1);
    accountRequest.mockResolvedValueOnce({ ok: true });
    expect(await requestEnroll()).toBe(true);
    expect(useDeployApprovalsStore.getState().enrollSent).toBe(true);
    setDeployApprovalsEnabled(false);
    expect(useDeployApprovalsStore.getState().gate).toBeNull();
    expect(useDeployApprovalsStore.getState().enrollSent).toBe(false);
    expect(useDeployApprovalsStore.getState().enrollError).toBeNull();
  });

  it("turned off while asking: the answer is dropped", async () => {
    setDeployApprovalsEnabled(true);
    const pending = refreshDeployApprovals();
    setDeployApprovalsEnabled(false);
    expect(await pending).toBeNull();
    expect(useDeployApprovalsStore.getState().gate).toBeNull();
  });

  it("requestEnroll calls POST /api/v1/ops-gate/inbox/enroll, tracks busy/sent, and clears when passkey lands", async () => {
    setDeployApprovalsEnabled(true);
    await refreshDeployApprovals();

    let resolveEnroll!: (value: unknown) => void;
    accountRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveEnroll = resolve;
        }),
    );

    const pending = requestEnroll();
    expect(useDeployApprovalsStore.getState().enrollBusy).toBe(true);
    expect(accountRequest).toHaveBeenLastCalledWith("POST", "/api/v1/ops-gate/inbox/enroll");
    // Concurrent click while busy is ignored.
    expect(await requestEnroll()).toBe(false);

    resolveEnroll({ ok: true });
    expect(await pending).toBe(true);
    expect(useDeployApprovalsStore.getState().enrollBusy).toBe(false);
    expect(useDeployApprovalsStore.getState().enrollSent).toBe(true);
    expect(useDeployApprovalsStore.getState().enrollError).toBeNull();

    // Fast poll is 3s while enrollSent=true and passkeys=0.
    expect(
      nextPollDelay({ visible: true, nowMs: 1_000, fastUntil: 0, enrollSent: true, passkeys: 0 }),
    ).toBe(3_000);
    expect(
      nextPollDelay({ visible: false, nowMs: 1_000, fastUntil: 0, enrollSent: true, passkeys: 0 }),
    ).toBe(3_000);

    // As soon as passkeys > 0 arrives, enrollSent clears and polling returns to normal cadence.
    accountRequest.mockResolvedValueOnce({ ...ANSWER, passkeys: 1 });
    await refreshDeployApprovals();
    expect(useDeployApprovalsStore.getState().gate?.passkeys).toBe(1);
    expect(useDeployApprovalsStore.getState().enrollSent).toBe(false);
    expect(
      nextPollDelay({ visible: true, nowMs: 1_000, fastUntil: 0, enrollSent: false, passkeys: 1 }),
    ).toBe(15_000);
    expect(
      nextPollDelay({ visible: true, nowMs: 1_000, fastUntil: 0, enrollSent: true, passkeys: 1 }),
    ).toBe(15_000);
  });

  it("requestEnroll stores readable errors on 429 and 503", async () => {
    setDeployApprovalsEnabled(true);
    accountRequest.mockRejectedValueOnce(new FakeAccountHttpError(429, "429", null, 45_000));
    expect(await requestEnroll()).toBe(false);
    expect(useDeployApprovalsStore.getState().enrollBusy).toBe(false);
    expect(useDeployApprovalsStore.getState().enrollSent).toBe(false);
    expect(useDeployApprovalsStore.getState().enrollError).toContain("45 с");

    accountRequest.mockRejectedValueOnce(
      new FakeAccountHttpError(503, "503", { detail: "Telegram недоступен" }),
    );
    expect(await requestEnroll()).toBe(false);
    expect(useDeployApprovalsStore.getState().enrollError).toBe("Telegram недоступен");
  });

  it("clears enrollSent after the 15-min enroll link expires", async () => {
    setDeployApprovalsEnabled(true);
    accountRequest.mockResolvedValueOnce({ ok: true });
    expect(await requestEnroll()).toBe(true);
    useDeployApprovalsStore.setState({
      enrollSentAt: Date.now() - ENROLL_FAST_POLL_WINDOW_MS - 1_000,
    });
    accountRequest.mockResolvedValueOnce({ ...ANSWER, passkeys: 0 });
    await refreshDeployApprovals();
    expect(useDeployApprovalsStore.getState().enrollSent).toBe(false);
  });
});
