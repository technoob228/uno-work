/**
 * The account's requests in this window: asked only when the account has the
 * feature, gone from the list once answered elsewhere, one notification per
 * new request.
 */
import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

vi.mock("@tanstack/react-router", { spy: true });
vi.mock("../../account/unoAccount", { spy: true });
vi.mock("../../inbox/systemNotifications", { spy: true });
vi.mock("../../uno2/useUno2Data", { spy: true });

import { useNavigate } from "@tanstack/react-router";
import { AccountHttpError, accountRequest, accountTransport } from "../../account/unoAccount";
import { showSystemNotification } from "../../inbox/systemNotifications";
import { PersonAsksListener } from "../../personAsks/PersonAsksListener";
import { usePersonAsksStore } from "../../personAsks/personAsksStore";
import { useBotInbox } from "../../uno2/useUno2Data";

const ask = (id: string, title: string) => ({
  id,
  kind: "approval",
  title,
  detail: "",
  status: "pending",
  computer: { id: 7, name: "Cloud 1", kind: "cloud" },
  thread: { id: `thread-${id}`, title: "Landing page" },
  parent: null,
  open_url: null,
  console_url: `https://console.example/asks/${id}`,
  created_at: new Date().toISOString(),
  expires_at: null,
});

let features: string[];
let asks: Array<ReturnType<typeof ask>>;
let refusal: Error | null;

const calls = () => vi.mocked(accountRequest).mock.calls.map(([, path]) => path);
const titles = () => usePersonAsksStore.getState().asks.map((one) => one.title);

function mount() {
  const client = new QueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: ["account", "person-asks"] });
  return render(
    <QueryClientProvider client={client}>
      <PersonAsksListener />
    </QueryClientProvider>,
  ).then(() => refresh);
}

beforeEach(() => {
  features = ["person_asks"];
  asks = [ask("1", "Publish the site")];
  refusal = null;
  usePersonAsksStore.setState({ asks: [] });
  vi.mocked(useNavigate).mockReturnValue(vi.fn() as never);
  vi.mocked(useBotInbox).mockReturnValue({ inbox: { items: [] }, isError: false } as never);
  vi.mocked(accountTransport).mockReturnValue("work-proxy");
  vi.mocked(showSystemNotification).mockClear().mockImplementation(() => undefined as never);
  vi.mocked(accountRequest)
    .mockClear()
    .mockImplementation(async (_method, path) => {
      if (path === "/auth/me") return { id: 1, features };
      if (refusal !== null) throw refusal;
      return { asks, count: asks.length };
    });
});

it("an account without the feature is asked nothing more", async () => {
  features = [];
  await mount();
  await vi.waitFor(() => expect(calls()).toEqual(["/auth/me"]));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(calls()).toEqual(["/auth/me"]);
  expect(titles()).toEqual([]);
});

it("lists what waits, tells once about a new one, drops what was answered elsewhere", async () => {
  const refresh = await mount();
  await vi.waitFor(() => expect(titles()).toEqual(["Publish the site"]));
  expect(calls()).toContain("/api/v1/work/asks?status=pending");
  // What waited before the app opened is no news.
  expect(showSystemNotification).not.toHaveBeenCalled();

  asks = [...asks, ask("2", "Run a command")];
  await refresh();
  await vi.waitFor(() => expect(titles()).toEqual(["Publish the site", "Run a command"]));
  await refresh();
  expect(showSystemNotification).toHaveBeenCalledTimes(1);
  expect(vi.mocked(showSystemNotification).mock.calls[0]![0]).toMatchObject({
    tag: "person-ask:2",
    title: "Landing page · Cloud 1",
    body: "Run a command",
  });

  asks = [ask("2", "Run a command")];
  await refresh();
  await vi.waitFor(() => expect(titles()).toEqual(["Run a command"]));
});

it("switched off meanwhile: the rows go; a lost network keeps them", async () => {
  const refresh = await mount();
  await vi.waitFor(() => expect(titles()).toEqual(["Publish the site"]));
  refusal = new Error("Failed to fetch");
  await refresh();
  expect(titles()).toEqual(["Publish the site"]);
  refusal = new AccountHttpError(404, "404: PERSON_ASKS_DISABLED", {
    error: "PERSON_ASKS_DISABLED",
  });
  await refresh();
  await vi.waitFor(() => expect(titles()).toEqual([]));
});
