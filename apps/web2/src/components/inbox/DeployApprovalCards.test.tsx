import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../deployApprovals/deployApprovalsStore", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../deployApprovals/deployApprovalsStore")>();
  const store = Object.assign(
    <T,>(
      selector?: (state: ReturnType<typeof actual.useDeployApprovalsStore.getState>) => T,
    ) => {
      const state = actual.useDeployApprovalsStore.getState();
      return selector ? selector(state) : state;
    },
    actual.useDeployApprovalsStore,
  );
  return { ...actual, useDeployApprovalsStore: store };
});

import { parseDeployApprovals } from "../../deployApprovals/deployApprovals.logic";
import {
  setDeployApprovalsEnabled,
  useDeployApprovalsStore,
} from "../../deployApprovals/deployApprovalsStore";
import { DeployApprovalCards } from "./DeployApprovalCards";

const WAITING_1 = {
  id: 42,
  machine: "box-395",
  summary: "Uno Work 0.0.256: кнопка выкатки в чате",
  minutes: 30,
  status: "requested",
  kind: "window",
  session: "b53d",
  created_at: "2026-12-26T18:00:00Z",
  status_line: "⏳ ждёт решения",
  approve_url: "https://gate.uno4.work/r/42?do=a",
};

const WAITING_2 = {
  id: 41,
  machine: "box-395",
  summary: "fishcode: ops-gate enroll endpoint",
  minutes: 20,
  status: "requested",
  kind: "critical",
  session: "c91a",
  created_at: "2026-12-26T17:55:00Z",
  status_line: "⏳ ждёт решения",
  approve_url: "https://gate.uno4.work/r/41?do=a",
};

const WAITING_3 = {
  id: 40,
  machine: "box-395",
  summary: "uno-console: deploy banner",
  minutes: 15,
  status: "requested",
  kind: "window",
  session: "a12f",
  created_at: "2026-12-26T17:50:00Z",
  status_line: "⏳ ждёт решения",
  approve_url: "https://gate.uno4.work/r/40?do=a",
};

const DENIED = {
  id: 39,
  machine: "box-395",
  summary: "old denied request",
  minutes: 10,
  status: "denied",
  status_line: "❌ Отказано",
};

function setGate(raw: unknown, extra: Partial<ReturnType<typeof useDeployApprovalsStore.getState>> = {}) {
  useDeployApprovalsStore.setState({
    enabled: true,
    gate: parseDeployApprovals(raw),
    stopped: false,
    busy: {},
    fastUntil: 0,
    enrollBusy: false,
    enrollSent: false,
    enrollSentAt: 0,
    enrollError: null,
    focused: null,
    ...extra,
  });
}

describe("DeployApprovalCards", () => {
  afterEach(() => {
    setDeployApprovalsEnabled(false);
  });

  it("placement=composer renders nothing for non-approvers or when no active requests exist", () => {
    expect(renderToStaticMarkup(<DeployApprovalCards placement="composer" />)).toBe("");

    setGate({ approver: false, requests: [WAITING_1] });
    expect(renderToStaticMarkup(<DeployApprovalCards placement="composer" />)).toBe("");

    setGate({ approver: true, frozen: false, web: true, passkeys: 1, requests: [DENIED] });
    expect(renderToStaticMarkup(<DeployApprovalCards placement="composer" />)).toBe("");
  });

  it("no-passkey shows one-click «Включить Touch ID» instead of a Telegram panel hint", () => {
    setGate({
      approver: true,
      frozen: false,
      web: true,
      passkeys: 0,
      requests: [WAITING_1],
    });
    const html = renderToStaticMarkup(<DeployApprovalCards placement="composer" />);
    expect(html).toContain('data-testid="deploy-approvals-composer"');
    expect(html).toContain('data-testid="deploy-enroll-42"');
    expect(html).toContain("Включить Touch ID");
    expect(html).toContain("Отказать");
    expect(html).not.toContain("пульт в Telegram");
    expect(html).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset|border-left/);
  });

  it("no-passkey with enrollSent=true shows the exact Telegram DM status message", () => {
    setGate(
      { approver: true, frozen: false, web: true, passkeys: 0, requests: [WAITING_1] },
      { enrollSent: true, enrollSentAt: Date.now() },
    );
    const html = renderToStaticMarkup(<DeployApprovalCards placement="composer" />);
    expect(html).toContain('data-testid="deploy-enroll-sent-42"');
    expect(html).toContain(
      "Ссылка отправлена в твой Telegram (живёт 15 мин) — открой её и подтверди отпечатком",
    );
    expect(html).toContain("Отказать");
    expect(html).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset|border-left/);
  });

  it("no-passkey with enrollError displays an alert", () => {
    setGate(
      { approver: true, frozen: false, web: true, passkeys: 0, requests: [WAITING_1] },
      { enrollError: "Ссылка уже отправлена — повторите через 45 с." },
    );
    const html = renderToStaticMarkup(<DeployApprovalCards placement="composer" />);
    expect(html).toContain('data-testid="deploy-enroll-error-42"');
    expect(html).toContain("45 с");
  });

  it("placement=composer shows max 1 active card plus compact «ещё N» expander when multiple exist", () => {
    setGate({
      approver: true,
      frozen: false,
      web: true,
      passkeys: 1,
      requests: [WAITING_1, WAITING_2, WAITING_3, DENIED],
    });
    const html = renderToStaticMarkup(<DeployApprovalCards placement="composer" />);
    expect(html).toContain('data-testid="deploy-card-42"');
    expect(html).toContain('data-testid="deploy-open-42"');
    expect(html).toContain("Открыть на 30 мин");
    expect(html).toContain('data-testid="deploy-composer-more"');
    expect(html).toContain("ещё 2");
    // Extra cards are collapsed until expanded; denied history never shown in composer.
    expect(html).not.toContain('data-testid="deploy-card-41"');
    expect(html).not.toContain('data-testid="deploy-card-40"');
    expect(html).not.toContain('data-testid="deploy-card-39"');
    expect(html).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset|border-left/);
  });

  it("escapes untrusted agent-written summary text as plain text", () => {
    setGate({
      approver: true,
      frozen: false,
      web: true,
      passkeys: 1,
      requests: [{ ...WAITING_1, summary: '<script>alert("xss")</script> deploy' }],
    });
    const html = renderToStaticMarkup(<DeployApprovalCards placement="composer" />);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});
