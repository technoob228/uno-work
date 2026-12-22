/**
 * Signing in to a plan is enough: it is saved and
 * listed by itself, with no "Add plan" to miss.
 */
import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

const signIn = vi.hoisted(() => {
  let state = "signin";
  const heard = new Set<() => void>();
  return {
    get: () => state,
    set: (next: string) => {
      state = next;
      for (const tell of heard) tell();
    },
    listen: (tell: () => void) => {
      heard.add(tell);
      return () => heard.delete(tell);
    },
  };
});
const cloud = vi.hoisted(() => ({ request: vi.fn() }));
const place = vi.hoisted(() => ({ desktop: false }));
const client = vi.hoisted(() => ({ getSnapshot: vi.fn(), createSource: vi.fn() }));

vi.mock("../../computersLifecycle/desktop", () => ({
  useComputersLifecycleDesktop: () => place.desktop,
}));
vi.mock("../../environments/primary", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usePrimaryEnvironmentId: () => "env-mac",
}));
vi.mock("../settings/AiProvidersSignIn", () => ({
  useAgentRows: (environmentId: string | null) => {
    const state = useSyncExternalStore(signIn.listen, signIn.get);
    return environmentId === null
      ? []
      : ["claudeAgent", "antigravity"].map((driver) => ({
          agent: { driver, label: driver },
          entry: { driverKind: driver, enabled: true },
          row:
            state === "connected"
              ? { state, paneKind: null, detail: "me@example.com" }
              : { state: "setup", paneKind: state, detail: null },
        }));
  },
  useRecheckWhileSigningIn: () => {},
  useTurnOnAgent: () => ({ turnOn: vi.fn(), turningOn: null, ready: true }),
}));
vi.mock("../harness/useHarnessSetup", () => ({
  useHarnessSetup: () => ({ authJobs: {}, startAuth: vi.fn(async () => {}) }),
}));
vi.mock("../chat/ProviderSetupPane", () => ({ ProviderSetupPane: () => <p>Signing in…</p> }));
vi.mock("../../uno2/useCloudSession", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  accountCloudSessionRequest: cloud.request,
  useCloudSessionPath: () => ({
    path: {
      kind: "session",
      session: { state: "ready", cleanIp: true, includedInPlan: true, plan: "" },
    },
    refresh: vi.fn(async () => {}),
  }),
  openCloudSessionSignIn: async () => "env-session",
  closeCloudSessionSignIn: async () => {},
  closeLeftoverCloudSessionSignIns: async () => {},
}));
vi.mock("../../uno2/useUno2Data", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useConnectedComputers: () => [],
}));
vi.mock("../../uno2/aiSourcesClient", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getSharedAISourcesClient: () => ({ ...client, getMode: () => "live" }),
}));

import { useAISources } from "../../uno2/useUno2Data";
import { AddAISourceBody } from "./AddAISourceDialog";

let saved: Record<string, unknown>[] = [];
const onClose = vi.fn();

function Screen() {
  const { sources } = useAISources();
  return (
    <div>
      <p data-testid="plans">{sources.map((source) => source.label).join(", ") || "none"}</p>
      <AddAISourceBody initialChoice="gemini" onClose={onClose} />
    </div>
  );
}

let queryClient: QueryClient;
beforeEach(() => {
  saved = [];
  signIn.set("signin");
  place.desktop = false;
  onClose.mockReset();
  client.getSnapshot.mockReset().mockImplementation(async () => ({ sources: [...saved] }));
  client.createSource.mockReset().mockImplementation(async (input: Record<string, unknown>) => {
    saved.push({ ...input, id: "mac" });
    return input;
  });
  cloud.request
    .mockReset()
    .mockImplementation(async (_method: string, _path: string, body: Record<string, unknown>) => {
      const source = {
        ...body,
        id: "cloud",
        kind: "harness_host",
        host_kind: "token_vm",
        host_state: "ready",
        harness_host_box_id: null,
      };
      saved = [source];
      return { created: false, source };
    });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <Screen />
    </QueryClientProvider>,
  );
});
afterEach(() => queryClient.clear());

const plans = () => page.getByTestId("plans");

describe("Add AI plan: Antigravity", () => {
  it("is saved and listed as soon as its sign-in is done", async () => {
    await page.getByTestId("cloud-session-open-sign-in").click();
    await expect.element(page.getByText("Signing in…")).toBeVisible();
    await expect.element(plans()).toHaveTextContent("none");
    signIn.set("connected");
    await expect.element(plans()).toHaveTextContent("Antigravity");
    expect(cloud.request).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("is saved when it was signed in there before and never added", async () => {
    signIn.set("connected");
    await page.getByTestId("cloud-session-open-sign-in").click();
    await expect.element(plans()).toHaveTextContent("Antigravity");
  });

  it("another tab that is signed in already isn't added by looking at it", async () => {
    cloud.request.mockRejectedValue(new Error("down"));
    await page.getByTestId("cloud-session-open-sign-in").click();
    signIn.set("connected");
    await expect.poll(() => cloud.request.mock.calls.length).toBe(1);
    await page.getByText("Claude", { exact: true }).click();
    await expect.element(page.getByTestId("ai-source-signin-connected")).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(cloud.request).toHaveBeenCalledTimes(1);
  });

  it("a failed save says so, doesn't loop, and Add plan tries again", async () => {
    const save = cloud.request.getMockImplementation()!;
    cloud.request.mockRejectedValueOnce(new Error("down"));
    await page.getByTestId("cloud-session-open-sign-in").click();
    signIn.set("connected");
    const add = page.getByTestId("add-ai-source-submit");
    await expect.element(add).toBeEnabled();
    expect(cloud.request).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    cloud.request.mockImplementation(save);
    await add.click();
    await expect.element(plans()).toHaveTextContent("Antigravity");
  });
});

describe("Add AI plan: Antigravity kept on the Mac", () => {
  it("is saved without a model of its own", async () => {
    place.desktop = true;
    queryClient.clear();
    render(
      <QueryClientProvider client={queryClient}>
        <Screen />
      </QueryClientProvider>,
    );
    await page.getByTestId("add-source-keep-on-mac").first().click();
    signIn.set("connected");
    await expect.poll(() => client.createSource.mock.calls.length).toBe(1);
    expect(client.createSource.mock.calls[0]?.[0]).toMatchObject({
      provider: "gemini",
      default_model: "",
      computer_id: "env-mac",
    });
  });
});
