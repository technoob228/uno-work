import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { holdReload } from "../../reloadHold";
import type { SelfUpdateStatus } from "../../selfUpdate/selfUpdate";

/**
 * The update notice while the computer waits for its agents, and the page after
 * the update (23.12): nothing but the button that says "Update now" cuts the
 * agents, and the page never loads again by itself over something unsent.
 */

const computer = vi.hoisted(() => ({ status: null as unknown, asked: [] as unknown[] }));
const reloads = vi.hoisted(() => ({ count: 0 }));

vi.mock("../../reloadPage", () => ({ reloadPage: () => void (reloads.count += 1) }));
vi.mock("../../environments/http/target", async (original) => ({
  ...(await original<object>()),
  environmentFetchResponse: async () =>
    new Response(JSON.stringify(computer.status), {
      headers: { "content-type": "application/json" },
    }),
  environmentFetchJson: async (input: { body: Record<string, unknown> }) => {
    computer.asked.push(input.body["when"] ?? "now");
    computer.status = {
      ...(computer.status as SelfUpdateStatus),
      waiting: null,
      state: "updating",
      step: "Downloading",
    };
    return computer.status;
  },
}));
vi.mock("../../updateEverything/UpdateEverythingDialog", () => ({
  UpdateEverythingDialog: () => null,
}));

const { SelfUpdateCard } = await import("../../selfUpdate/SelfUpdateNotice");

const waiting: SelfUpdateStatus = {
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
  workingAgents: 3,
  waiting: { requestedAt: "2026-12-23T04:00:00Z", deadlineAt: "2026-12-23T04:30:00Z" },
};

const mountCard = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SelfUpdateCard environmentId={"env-1" as never} />
    </QueryClientProvider>,
  );

const updateNow = async () => {
  await mountCard();
  await page.getByRole("button", { name: "Update now" }).click();
  await expect.element(page.getByText(/^Updating Uno Work/)).toBeVisible();
  computer.status = {
    ...waiting,
    waiting: null,
    available: false,
    currentVersion: "0.0.226",
    state: "done",
    toVersion: "0.0.226",
    finishedAt: new Date().toISOString(),
  };
};

beforeEach(() => {
  computer.status = waiting;
  computer.asked.length = 0;
  reloads.count = 0;
  localStorage.clear();
});

describe("the update notice", () => {
  it("cuts the agents only by the button that says so", async () => {
    await mountCard();
    await page.getByText(/updates to 0.0.226 when the agents finish/).click();
    await page.getByText(/3 agents are still working/).click();
    expect(computer.asked).toEqual([]);
    await page.getByRole("button", { name: "Update now" }).click();
    await expect.poll(() => computer.asked).toEqual(["now"]);
  });

  it("the page comes back in the new version by itself when nothing would be lost", async () => {
    await updateNow();
    await expect.poll(() => reloads.count, { timeout: 8_000 }).toBe(1);
  });

  it("the page stays in the middle of a recording or with an unsent file, and says why", async () => {
    const sent = holdReload();
    await updateNow();
    await expect.element(page.getByText(/haven't sent yet/), { timeout: 8_000 }).toBeVisible();
    expect(reloads.count).toBe(0);
    await page.getByRole("button", { name: "Reload" }).click();
    expect(reloads.count).toBe(1);
    sent();
  });
});
