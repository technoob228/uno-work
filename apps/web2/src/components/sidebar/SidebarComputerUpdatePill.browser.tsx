import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import type { SelfUpdateStatus } from "../../selfUpdate/selfUpdate";

/**
 * The quiet "Update available" in the 2.0 sidebar. One click must never cut
 * agents at work: what the page knows about them is up to half an hour old
 * (23.12), so the computer decides, and no second click changes that.
 */

const computer = vi.hoisted(() => ({
  status: null as unknown,
  /** What the page asked the computer for, in order. */
  asked: [] as Array<{ path: string; when: unknown }>,
  offline: false,
}));

vi.mock("../../environments/http/target", async (original) => ({
  ...(await original<object>()),
  environmentFetchResponse: async () =>
    new Response(JSON.stringify(computer.status), {
      headers: { "content-type": "application/json" },
    }),
  environmentFetchJson: async (input: { pathname: string; body: Record<string, unknown> }) => {
    if (computer.offline) throw new Error("The computer doesn't answer.");
    if (input.pathname.endsWith("/cancel")) {
      computer.status = { ...(computer.status as SelfUpdateStatus), waiting: null };
      return computer.status;
    }
    computer.asked.push({ path: input.pathname, when: input.body["when"] ?? "now" });
    const status = computer.status as SelfUpdateStatus;
    // The computer counts its agents itself when it is asked to wait for them.
    const waits = input.body["when"] === "after-agents" && (status.workingAgents ?? 0) > 0;
    computer.status = waits
      ? { ...status, waiting: { requestedAt: "2026-12-23T04:00:00Z", deadlineAt: DEADLINE } }
      : { ...status, waiting: null, state: "updating", step: "Downloading" };
    return computer.status;
  },
}));
vi.mock("../../environments/primary", async (original) => ({
  ...(await original<object>()),
  usePrimaryEnvironmentDescriptor: () => ({ environmentId: "env-1" }),
}));
vi.mock("../../rpc/serverState", async (original) => ({
  ...(await original<object>()),
  useServerConfig: () => null,
}));
vi.mock("../../hooks/useFeatureFlags", async (original) => ({
  ...(await original<object>()),
  useFeatureFlag: () => true,
}));
vi.mock("../../updateEverything/UpdateEverythingDialog", () => ({
  UpdateEverythingDialog: () => null,
}));

const DEADLINE = "2026-12-23T04:30:00Z";

const { SidebarComputerUpdatePill } = await import("./SidebarComputerUpdatePill");

const available = (workingAgents: number): SelfUpdateStatus => ({
  supported: true,
  canUpdate: true,
  currentVersion: "0.0.225",
  latestVersion: "0.0.226",
  available: true,
  state: "idle",
  step: null,
  error: null,
  fromVersion: null,
  toVersion: null,
  rolledBack: false,
  startedAt: null,
  finishedAt: null,
  workingAgents,
  waiting: null,
});

const mountPill = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <div style={{ width: 256, marginTop: 300 }}>
        <SidebarComputerUpdatePill />
      </div>
    </QueryClientProvider>,
  );

const pill = () => page.getByTestId("computer-update-pill");

beforeEach(() => {
  computer.asked.length = 0;
  computer.offline = false;
  localStorage.clear();
});

describe("Update available", () => {
  it("lets agents finish that started after the page last asked", async () => {
    computer.status = available(0);
    await mountPill();
    await expect.element(page.getByText("Update available")).toBeVisible();

    // Three agents are at work now; the page asks again only in half an hour.
    computer.status = available(3);
    await page.getByText("Update available").click();

    await expect.element(page.getByText("Updates after the agents")).toBeVisible();
    expect(computer.asked).toEqual([{ path: "/api/self-update/start", when: "after-agents" }]);
  });

  it("a second click doesn't cut the agents it waits for", async () => {
    computer.status = available(3);
    await mountPill();
    await page.getByText("Update available").click();
    await expect.element(page.getByText("Updates after the agents")).toBeVisible();

    // Resting on it says whom it waits for and until when.
    await page.getByText("Updates after the agents").unhover();
    await page.getByText("Updates after the agents").hover();
    await expect.element(page.getByText(/3 agents are still working/)).toBeVisible();

    await page.getByText("Updates after the agents").click();
    await page.getByText("Updates after the agents").click();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(computer.asked).toEqual([{ path: "/api/self-update/start", when: "after-agents" }]);
  });

  it("can be called off, and says so when that didn't work", async () => {
    computer.status = available(3);
    await mountPill();
    await page.getByText("Update available").click();
    computer.offline = true;
    await page.getByRole("button", { name: "Don't update" }).click();
    await expect.element(page.getByText("Didn't cancel. Try again")).toBeVisible();
    computer.offline = false;
    await page.getByRole("button", { name: "Don't update" }).click();
    await expect.element(page.getByText("Update available")).toBeVisible();
  });

  it("updates right away when nobody works", async () => {
    computer.status = available(0);
    await mountPill();
    await page.getByText("Update available").click();
    await expect.element(page.getByText("Updating…")).toBeVisible();
    expect(computer.asked).toHaveLength(1);
  });
});
