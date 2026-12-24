/** One press on the card: the person's computer first, then the bot's answer; two clicks are one press. */
import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

vi.mock("../../account/unoAccount", { spy: true });
vi.mock("../../uno2/useUno2Data", { spy: true });
vi.mock("./useCloudReady", { spy: true });

import { accountRequest, accountTransport } from "../../account/unoAccount";
import type { BotChoiceCard } from "../../uno2/types";
import { useFluidBots } from "../../uno2/useUno2Data";
import { BotCards } from "./BotCards";
import { CLOUD_READY_TEXT, type CloudOutcome } from "./cloudReady.logic";
import { useCloudReady } from "./useCloudReady";

const calls: string[] = [];
const card = (meta: object): BotChoiceCard => ({
  kind: "choice",
  id: "access-a1",
  question: "?",
  options: [{ label: "Allow", value: "allow_access" }],
  meta: {
    kind: "access",
    bot_id: "garden",
    lang: "ru",
    computer_id: "7",
    name: "Laptop",
    ...meta,
  } as NonNullable<BotChoiceCard["meta"]>,
});
const show = (shown: BotChoiceCard, onOpenAiSettings?: () => void) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <div data-testid="frame" className="bg-background p-4" style={{ width: 460 }}>
        <BotCards
          cards={[shown]}
          botId="garden"
          onChoose={async (pressed, option) => {
            calls.push(`answer ${pressed.id} ${option.value}`);
          }}
          {...(onOpenAiSettings ? { onOpenAiSettings } : {})}
        />
      </div>
    </QueryClientProvider>,
  );

let refuse = false;
let cloudReadyImpl: (onWork?: () => void) => Promise<CloudOutcome> = async () => "ready";
beforeEach(() => {
  calls.length = 0;
  refuse = false;
  cloudReadyImpl = async () => "ready";
  vi.mocked(accountTransport).mockReturnValue("web" as never);
  vi.mocked(useCloudReady).mockImplementation(() => (onWork) => cloudReadyImpl(onWork));
  vi.mocked(useFluidBots).mockReturnValue({
    bots: [
      { id: "garden", name: "Garden", allowed_computers: [] },
      { id: "money", name: "Money", allowed_computers: ["computer:7"] },
    ],
    isPending: false,
  } as never);
  vi.mocked(accountRequest).mockImplementation((async (
    method: string,
    path: string,
    body?: object,
  ) => {
    if (method === "PATCH") {
      calls.push(`PATCH ${path} ${JSON.stringify(body)}`);
      if (refuse) throw new Error("HTTP 403");
      return { computer: { id: 7, name: "Laptop" } };
    }
    return {
      computers: [{ id: 7, name: "Laptop", botExecEnabled: false, botAllowedFolders: [] }],
    };
  }) as never);
});

it("opens the computer with the folders shown, then tells the bot, once", async () => {
  await show(card({ need: "own_computer", folders: ["~/work"] }));
  await expect.element(page.getByText("Открыть боту «Garden» компьютер «Laptop»?")).toBeVisible();
  const allow = page.getByTestId("access-card-allow");
  await expect.element(allow).toBeEnabled();
  const button = allow.element() as HTMLButtonElement;
  button.click();
  button.click();
  await expect.poll(() => calls.length).toBe(2);
  expect(calls).toEqual([
    'PATCH /api/v1/work/computers/7 {"botExecEnabled":true,"botAllowedFolders":["~/work"]}',
    "answer access-a1 allow_access",
  ]);
});

it("a refused computer never tells the bot it is open", async () => {
  refuse = true;
  await show(card({ need: "own_computer", folders: [] }));
  await page.getByTestId("access-card-folder").fill("~/work");
  await page.getByTestId("access-card-allow").click();
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(calls.filter((call) => call.startsWith("answer"))).toEqual([]);
});

it("not now changes nothing on the computer; the sign-in leads to its page", async () => {
  await show(card({ need: "own_computer", folders: ["~/work"] }));
  await page.getByTestId("access-card-decline").click();
  await expect.element(page.getByTestId("access-card-settled")).toBeVisible();
  expect(calls).toEqual(["answer access-a1 deny_access"]);
  const open = vi.fn();
  await show(card({ need: "subscription" }), open);
  await page.getByTestId("access-card-sign-in").click();
  expect(open).toHaveBeenCalledOnce();
});

it("updates an old cloud before telling the bot, and shows progress", async () => {
  let finishCloud: ((outcome: CloudOutcome) => void) | null = null;
  cloudReadyImpl = (onWork) => {
    calls.push("cloud:start");
    onWork?.();
    return new Promise<CloudOutcome>((resolve) => {
      finishCloud = resolve;
    });
  };
  await show(card({ need: "own_computer", folders: ["~/work"] }));
  await page.getByTestId("access-card-allow").click();
  await expect.element(page.getByText(CLOUD_READY_TEXT.ru.updating)).toBeVisible();
  expect(calls).toEqual([
    'PATCH /api/v1/work/computers/7 {"botExecEnabled":true,"botAllowedFolders":["~/work"]}',
    "cloud:start",
  ]);
  finishCloud!("updated");
  await expect.poll(() => calls.length).toBe(3);
  expect(calls).toEqual([
    'PATCH /api/v1/work/computers/7 {"botExecEnabled":true,"botAllowedFolders":["~/work"]}',
    "cloud:start",
    "answer access-a1 allow_access",
  ]);
});

it("tells the bot immediately when the cloud waits for agents", async () => {
  cloudReadyImpl = async (onWork) => {
    onWork?.();
    return "waiting";
  };
  await show(card({ need: "own_computer", folders: ["~/work"] }));
  await page.getByTestId("access-card-allow").click();
  await expect.element(page.getByText(CLOUD_READY_TEXT.ru.waiting)).toBeVisible();
  expect(calls).toEqual([
    'PATCH /api/v1/work/computers/7 {"botExecEnabled":true,"botAllowedFolders":["~/work"]}',
    "answer access-a1 allow_access",
  ]);
});

it("on cloud failure holds the bot and retries without opening the computer again", async () => {
  let attempt = 0;
  cloudReadyImpl = async () => {
    attempt += 1;
    calls.push(`cloud:${attempt}`);
    return attempt === 1 ? "failed" : "updated";
  };
  await show(card({ need: "own_computer", folders: ["~/work"] }));
  await page.getByTestId("access-card-allow").click();
  await expect.element(page.getByText(CLOUD_READY_TEXT.ru.failed)).toBeVisible();
  await expect.element(page.getByTestId("access-card-allow")).toHaveTextContent(
    CLOUD_READY_TEXT.ru.retry,
  );
  expect(calls).toEqual([
    'PATCH /api/v1/work/computers/7 {"botExecEnabled":true,"botAllowedFolders":["~/work"]}',
    "cloud:1",
  ]);

  await page.getByTestId("access-card-allow").click();
  await expect.poll(() => calls.length).toBe(4);
  expect(calls).toEqual([
    'PATCH /api/v1/work/computers/7 {"botExecEnabled":true,"botAllowedFolders":["~/work"]}',
    "cloud:1",
    "cloud:2",
    "answer access-a1 allow_access",
  ]);
});

it("reopening the card after closing mid-update does not leave it in updating state", async () => {
  cloudReadyImpl = (onWork) => {
    onWork?.();
    return new Promise<CloudOutcome>(() => {});
  };
  const first = await show(card({ need: "own_computer", folders: ["~/work"] }));
  await page.getByTestId("access-card-allow").click();
  await expect.element(page.getByText(CLOUD_READY_TEXT.ru.updating)).toBeVisible();
  first.unmount();

  await show(card({ need: "own_computer", folders: ["~/work"] }));
  await expect.element(page.getByTestId("access-card-allow")).toBeEnabled();
  await expect.element(page.getByTestId("access-card-allow")).toHaveTextContent("Разрешить");
  await expect.element(page.getByText(CLOUD_READY_TEXT.ru.updating)).not.toBeInTheDocument();
});
