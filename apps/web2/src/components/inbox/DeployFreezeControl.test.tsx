import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../account/unoAccount", () => ({
  AccountHttpError: class extends Error {
    status = 0;
  },
  AccountSignInRequiredError: class extends Error {},
  accountRequest: vi.fn(),
  accountTransport: () => "work-proxy",
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("../../lib/externalLinks", () => ({ openUntrustedLinkExternally: vi.fn(() => true) }));

import { parseDeployApprovals } from "../../deployApprovals/deployApprovals.logic";
import {
  resetDeployApprovalsGate,
  setDeployApprovalsEnabled,
  useDeployApprovalsStore,
} from "../../deployApprovals/deployApprovalsStore";
import { DeployApprovalCards } from "./DeployApprovalCards";
import {
  DEPLOY_FREEZE_CONFIRM_TEXT,
  DEPLOY_FREEZE_LABEL,
  DEPLOY_FROZEN_LABEL,
  DeployFreezeConfirmContent,
  DeployFreezeControl,
} from "./DeployFreezeControl";

const SIDE_STRIPE_RE = /border-l-[2-9]|border-s-[2-9]|border-left|shadow-\[inset/;

const INITIAL_STORE_STATE = { ...useDeployApprovalsStore.getInitialState() };

function setDeployStoreState(
  patch: Partial<ReturnType<typeof useDeployApprovalsStore.getState>>,
) {
  Object.assign(useDeployApprovalsStore.getInitialState(), patch);
  useDeployApprovalsStore.setState(patch);
}

const APPROVER_UNFROZEN = parseDeployApprovals({
  approver: true,
  frozen: false,
  web: true,
  passkeys: 1,
  requests: [
    {
      id: 42,
      machine: "box-100",
      summary: "ship release 0.0.256",
      minutes: 15,
      status: "requested",
      approve_url: "https://gate.uno4.work/r/42",
    },
  ],
});

const APPROVER_FROZEN = parseDeployApprovals({
  approver: true,
  frozen: true,
  web: true,
  passkeys: 1,
  requests: [],
});

const REGULAR_CUSTOMER = parseDeployApprovals({
  approver: false,
  frozen: false,
  requests: [],
});

describe("DeployFreezeControl", () => {
  beforeEach(() => {
    Object.assign(useDeployApprovalsStore.getInitialState(), INITIAL_STORE_STATE);
    setDeployApprovalsEnabled(false);
    resetDeployApprovalsGate();
  });

  afterEach(() => {
    Object.assign(useDeployApprovalsStore.getInitialState(), INITIAL_STORE_STATE);
    setDeployApprovalsEnabled(false);
    resetDeployApprovalsGate();
  });

  it("renders nothing for non-approvers and before gate status arrives (all variants)", () => {
    for (const variant of ["panel", "header", "rail"] as const) {
      expect(renderToStaticMarkup(<DeployFreezeControl variant={variant} />)).toBe("");
    }
    setDeployStoreState({ gate: REGULAR_CUSTOMER, stopped: true });
    for (const variant of ["panel", "header", "rail"] as const) {
      expect(renderToStaticMarkup(<DeployFreezeControl variant={variant} />)).toBe("");
    }
  });

  it("renders quiet «Закрыть выкатки» trigger for approver when unfrozen with zero side stripes", () => {
    setDeployStoreState({ gate: APPROVER_UNFROZEN, stopped: false });

    const panelHtml = renderToStaticMarkup(<DeployFreezeControl variant="panel" />);
    expect(panelHtml).toContain('data-testid="deploy-freeze-control"');
    expect(panelHtml).toContain('data-testid="deploy-freeze-trigger"');
    expect(panelHtml).toContain(DEPLOY_FREEZE_LABEL);
    expect(panelHtml).not.toContain(DEPLOY_FROZEN_LABEL);
    expect(panelHtml).not.toMatch(SIDE_STRIPE_RE);

    const headerHtml = renderToStaticMarkup(<DeployFreezeControl variant="header" />);
    expect(headerHtml).toContain('data-testid="deploy-freeze-header-trigger"');
    expect(headerHtml).toContain(`aria-label="${DEPLOY_FREEZE_LABEL}"`);
    expect(headerHtml).not.toMatch(SIDE_STRIPE_RE);

    const railHtml = renderToStaticMarkup(<DeployFreezeControl variant="rail" />);
    expect(railHtml).toContain('data-testid="deploy-freeze-rail-trigger"');
    expect(railHtml).toContain(`aria-label="${DEPLOY_FREEZE_LABEL}"`);
    expect(railHtml).not.toMatch(SIDE_STRIPE_RE);
  });

  it("renders calm «Выкатки закрыты» pill/status when frozen with zero side stripes", () => {
    setDeployStoreState({ gate: APPROVER_FROZEN, stopped: false });

    const panelHtml = renderToStaticMarkup(<DeployFreezeControl variant="panel" />);
    expect(panelHtml).toContain('data-testid="deploy-freeze-status"');
    expect(panelHtml).toContain(DEPLOY_FROZEN_LABEL);
    expect(panelHtml).not.toContain('data-testid="deploy-freeze-trigger"');
    expect(panelHtml).not.toMatch(SIDE_STRIPE_RE);

    const headerHtml = renderToStaticMarkup(<DeployFreezeControl variant="header" />);
    expect(headerHtml).toContain('data-testid="deploy-freeze-header-status"');
    expect(headerHtml).toContain(`aria-label="${DEPLOY_FROZEN_LABEL}"`);
    expect(headerHtml).not.toMatch(SIDE_STRIPE_RE);

    const railHtml = renderToStaticMarkup(<DeployFreezeControl variant="rail" />);
    expect(railHtml).toContain('data-testid="deploy-freeze-rail-status"');
    expect(railHtml).toContain(`aria-label="${DEPLOY_FROZEN_LABEL}"`);
    expect(railHtml).not.toMatch(SIDE_STRIPE_RE);
  });

  it("disables trigger while freeze request is in flight", () => {
    setDeployStoreState({
      gate: APPROVER_UNFROZEN,
      stopped: false,
      busy: { freeze: true },
    });
    const html = renderToStaticMarkup(<DeployFreezeControl variant="panel" />);
    expect(html).toContain("disabled");
  });

  it("renders compact inline confirm bar with Да / Нет actions and zero side stripes", () => {
    const html = renderToStaticMarkup(
      <DeployFreezeConfirmContent busy={false} onConfirm={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(html).toContain(DEPLOY_FREEZE_CONFIRM_TEXT);
    expect(html).toContain('data-testid="deploy-freeze-confirm-yes"');
    expect(html).toContain('data-testid="deploy-freeze-confirm-no"');
    expect(html).toContain(">Да<");
    expect(html).toContain(">Нет<");
    expect(html).not.toMatch(SIDE_STRIPE_RE);

    const busyHtml = renderToStaticMarkup(
      <DeployFreezeConfirmContent busy onConfirm={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(busyHtml).toContain("disabled");
  });

  it("never renders per-deploy nag cards when deployApprovals Labs flag is off", () => {
    // Even if gate holds a waiting request in state, Labs OFF must render zero cards.
    setDeployStoreState({
      enabled: false,
      gate: APPROVER_UNFROZEN,
      stopped: false,
    });
    expect(renderToStaticMarkup(<DeployApprovalCards />)).toBe("");

    // Turning Labs ON restores cards for approvers only.
    setDeployStoreState({ enabled: true, gate: APPROVER_UNFROZEN });
    expect(renderToStaticMarkup(<DeployApprovalCards />)).toContain('data-testid="deploy-card-42"');

    // Non-approver never sees cards even with Labs ON.
    setDeployStoreState({ enabled: true, gate: REGULAR_CUSTOMER });
    expect(renderToStaticMarkup(<DeployApprovalCards />)).toBe("");
  });
});
