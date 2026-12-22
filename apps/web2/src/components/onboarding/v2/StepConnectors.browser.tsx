/**
 * The second Google account: signed in through the system
 * browser, it has to show up without a restart and without "Refresh".
 */
import "../../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

// Spies over the real modules: factories that import their originals wait for
// each other here (these three import one another) and the file never starts.
vi.mock("../../../lib/setupApi", { spy: true });
vi.mock("../../../account/unoAccount", { spy: true });
vi.mock("../../../environments/primary", { spy: true });

import { accountRequest, accountTransport } from "../../../account/unoAccount";
import { usePrimaryEnvironmentId } from "../../../environments/primary";
import { openAuthWindow, startConnector } from "../../../lib/setupApi";
import { useWorkConnectors } from "../../../uno2/useUno2Data";
import { useWorkConnectorSignInWatch } from "../../../uno2/useConnectorSignInWatch";
import { StepConnectors } from "./StepConnectors";

const api = { startConnector: vi.mocked(startConnector), openAuthWindow: vi.mocked(openAuthWindow) };
const account = { accountRequest: vi.mocked(accountRequest) };

const google = (id: number, email: string) => ({
  id,
  provider: "gmail",
  name: "Gmail & Calendar",
  available: true,
  connected: true,
  account: email,
  connected_at: `2026-12-22T01:0${id}:00Z`,
});

function Accounts() {
  const { connectors } = useWorkConnectors();
  const { watch } = useWorkConnectorSignInWatch();
  return (
    <div>
      <button type="button" onClick={() => watch("gmail")}>
        Add account
      </button>
      <p data-testid="accounts">{connectors.map((row) => row.account).join(", ") || "none"}</p>
    </div>
  );
}

let queryClient: QueryClient;
const show = (node: React.ReactNode) =>
  render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);

beforeEach(() => {
  for (const fn of [...Object.values(api), ...Object.values(account)]) fn.mockReset();
  vi.mocked(accountTransport).mockReturnValue("desktop");
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue("env-test" as never);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.startConnector.mockResolvedValue({ authorizeUrl: "https://accounts.google.com/o/oauth2" } as never);
  // The desktop app: no window of ours, "closed" right away.
  api.openAuthWindow.mockResolvedValue({ ok: false, closed: true, external: true } as never);
});
afterEach(() => queryClient.clear());

describe("connecting an app in the setup", () => {
  it("the row flips by itself when the sign-in ends after the old 8 seconds", async () => {
    let list: unknown[] = [];
    account.accountRequest.mockImplementation(async () => ({ connectors: list }));
    show(<StepConnectors />);
    await page.getByRole("button", { name: "Connect" }).first().click();
    await expect.poll(() => api.openAuthWindow.mock.calls.length).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 9_000));
    await expect.element(page.getByText("work@example.com")).not.toBeInTheDocument();
    list = [google(1, "work@example.com")];
    await expect.element(page.getByText("work@example.com"), { timeout: 5_000 }).toBeVisible();
  });

  it("a second account shows at once on window focus; a failed read keeps the list", async () => {
    let list: unknown[] = [google(1, "me@example.com")];
    let offline = false;
    account.accountRequest.mockImplementation(async () => {
      if (offline) throw new Error("offline");
      return { connectors: list };
    });
    show(<Accounts />);
    const accounts = page.getByTestId("accounts");
    await expect.element(accounts).toHaveTextContent("me@example.com");
    await page.getByRole("button", { name: "Add account" }).click();
    await expect.poll(() => account.accountRequest.mock.calls.length).toBeGreaterThanOrEqual(2);

    offline = true;
    const calls = account.accountRequest.mock.calls.length;
    window.dispatchEvent(new Event("focus"));
    await expect.poll(() => account.accountRequest.mock.calls.length).toBeGreaterThan(calls);
    await expect.element(accounts).toHaveTextContent("me@example.com");

    offline = false;
    list = [...list, google(2, "work@example.com")];
    window.dispatchEvent(new Event("focus"));
    await expect
      .element(accounts, { timeout: 1_500 })
      .toHaveTextContent("me@example.com, work@example.com");
  });
});
