/**
 * An answer goes to the question the person saw (23.12). The bot service is a
 * fake at the wire: what it is sent and what it says is what the window does.
 */
import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { FluidBotsClient } from "../../uno2/fluidBotsClient";
import type { BotInboxItem, BotMessage, BotTask } from "../../uno2/types";

const { fetchImpl } = vi.hoisted(() => ({ fetchImpl: vi.fn<typeof fetch>() }));

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
  Link: ({ children }: { children?: ReactNode }) => <a>{children}</a>,
}));
vi.mock("../sidebar/SidebarShowButton", () => ({ SidebarShowButton: () => null }));
vi.mock("../ui/sidebar", async (original) => ({
  ...(await original<typeof import("../ui/sidebar")>()),
  SidebarInset: ({ children }: { children?: ReactNode }) => (
    <div style={{ height: 640, display: "flex", flexDirection: "column" }}>{children}</div>
  ),
  useSidebar: () => ({ state: "expanded", open: true, isMobile: false, openMobile: false }),
}));
vi.mock("./WorkspaceComputerControls", async (original) => ({
  ...(await original<typeof import("./WorkspaceComputerControls")>()),
  useWorkspaceEnvironmentId: () => null,
}));
vi.mock("../../uno2/fluidBotsClient", async (original) => {
  const actual = await original<typeof import("../../uno2/fluidBotsClient")>();
  let client: FluidBotsClient | undefined;
  return {
    ...actual,
    getSharedFluidBotsClient: () =>
      (client ??= actual.createFluidBotsClient({
        baseUrl: "https://bots.test",
        fallbackToDemo: false,
        fetchImpl,
      })),
  };
});

const { toastManager } = await import("../ui/toast");
const { FluidBotView } = await import("./FluidBotView");
const { BotNeedsYouRows, useBotNeedsYouItems } = await import("./HomeBotSections");
const { HumanTasksList } = await import("./HomeBotTasksWidget");
const { TaskPage } = await import("./TaskPage");
const { useTaskApp } = await import("./useTaskApp");
const { uno2QueryKeys } = await import("../../uno2/useUno2Data");
const { useTasksTabStore } = await import("./tasks/tasksTabStore");

const AT = "2026-12-23T09:00:00Z";
const BOT = { id: "scout", name: "Scout", emoji: "", role: "", projects: [], engine: "fluid" };
const CLOSED = "Этот вопрос уже закрыт.";
const CHANGED = "Пока ты отвечал, задача задала новый вопрос. Ответь на него в чате.";

/** A question with the buttons as the service numbers them; no `number`: an older service. */
const asks = (question: string, number?: string): Partial<BotTask> => ({
  status: "waiting_user",
  waiting_question: question,
  waiting_options: [
    { label: "Yes, send", value: number ? `send@${number}` : "send" },
    number ? { label: "Not now", value: `Not now@${number}` } : { label: "Not now" },
  ],
  ...(number ? { question_id: number } : {}),
});
const working = {
  status: "running",
  waiting_question: undefined,
  waiting_options: undefined,
  question_id: undefined,
} as unknown as Partial<BotTask>;

let task: BotTask;
let messages: readonly BotMessage[];
/** Bodies of the answers, in order. */
let answers: unknown[];
/** What the service does with an answer: null takes it, a code refuses it. */
let refuse: (body: { readonly text: string; readonly question_id?: string }) => string | null;
let rejected: number;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const inbox = (): readonly BotInboxItem[] =>
  task.status === "waiting_user"
    ? [
        {
          id: `task:scout:${task.id}`,
          kind: "needs_input",
          bot_id: "scout",
          bot_name: "Scout",
          task_id: task.id,
          title: task.title,
          summary: task.waiting_question ?? "",
          ...(task.waiting_options ? { options: task.waiting_options } : {}),
          created_at: AT,
          updated_at: AT,
        },
      ]
    : [];

let toasts: string[];

beforeEach(() => {
  task = {
    id: "t1",
    bot_id: "scout",
    title: "Letter to the clients",
    mode: "focused",
    role_tier: "coder",
    rules: [],
    summary: "",
    created_at: AT,
    updated_at: AT,
    ...asks("Send the letter?", "card_1"),
  } as unknown as BotTask;
  messages = [];
  answers = [];
  refuse = () => null;
  rejected = 0;
  toasts = [];
  // Unsent words stay with their task: none are left for the next test.
  useTasksTabStore.setState({ cards: {}, news: {}, drafts: {} });
  vi.spyOn(toastManager, "add").mockImplementation((toast) => {
    toasts.push([toast.title, toast.description].filter(Boolean).join(": "));
    return "toast";
  });
  fetchImpl.mockReset();
  fetchImpl.mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === "/v1/bots") return json({ bots: [BOT] });
    if (path === "/v1/inbox") return json({ items: inbox() });
    if (path.endsWith("/tasks")) return json({ tasks: [task] });
    if (path.endsWith("/stream")) return json({ messages, active_tasks: [task] });
    if (path.endsWith("/docs")) return json({ docs: [] });
    if (path.endsWith("/trace")) {
      return json({ entries: [{ step: 1, kind: "note", label: "Resumed: send@card_1" }] });
    }
    if (path.endsWith("/reject")) {
      rejected += 1;
      return json({ ok: true });
    }
    if (path.endsWith("/steer")) {
      const body = JSON.parse(String(init?.body));
      answers.push(body);
      const code = refuse(body);
      if (!code) return json({ task });
      const message = code === "QUESTION_CLOSED" ? CLOSED : CHANGED;
      return json({ error: code, message, detail: message, task }, 409);
    }
    return json({ error: "NOT_FOUND" }, 404);
  });
});

let queries: QueryClient;
const show = (node: ReactNode) => {
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queries}>{node}</QueryClientProvider>);
};
/** The window looks again, as it does by itself every few seconds. */
const lookAgain = () => queries.invalidateQueries();

function OpenTask() {
  const [group] = useTaskApp().groups;
  if (!group) return null;
  return (
    <TaskPage
      group={group}
      backLabel="Tasks"
      later={null}
      onBack={() => undefined}
      onOpenPart={() => undefined}
      onOpenChat={() => undefined}
      onPark={async () => true}
    />
  );
}

function NeedsYou() {
  return <BotNeedsYouRows items={useBotNeedsYouItems(true)} now={Date.parse(AT)} />;
}

const cardMessage = (seq: number, more: Record<string, unknown>): BotMessage =>
  ({
    id: `m${seq}`,
    seq,
    sender: "bot",
    text: "",
    created_at: AT,
    cards: [
      {
        kind: "choice",
        id: "card_1",
        question: "Send the letter?",
        task_id: "t1",
        options: task.waiting_options,
        ...more,
      },
    ],
  }) as unknown as BotMessage;

describe("a button", () => {
  it("in the task sends its value as it came: that is how it names its question", async () => {
    const screen = await show(<OpenTask />);
    await screen.getByRole("button", { name: "Yes, send" }).click();
    await expect.poll(() => answers).toEqual([{ text: "send@card_1" }]);
  });

  it("on Home does the same, and works again when the next question comes", async () => {
    const screen = await show(<HumanTasksList />);
    await screen.getByRole("button", { name: "Yes, send" }).click();
    await expect.poll(() => answers).toEqual([{ text: "send@card_1" }]);
    task = { ...task, ...asks("And to the partners?", "card_2") };
    await lookAgain();
    await screen.getByRole("button", { name: "Not now" }).click();
    await expect.poll(() => answers[1]).toEqual({ text: "Not now@card_2" });
  });

  it("in the Inbox works again when the next question comes", async () => {
    const screen = await show(<NeedsYou />);
    await screen.getByRole("button", { name: "Yes, send" }).click();
    await expect.poll(() => answers).toEqual([{ text: "send@card_1" }]);
    task = { ...task, ...asks("And to the partners?", "card_2") };
    await lookAgain();
    await screen.getByRole("button", { name: "Not now" }).click();
    await expect.poll(() => answers[1]).toEqual({ text: "Not now@card_2" });
  });

  it("in the chat goes with the number of its card", async () => {
    messages = [cardMessage(1, {})];
    const screen = await show(<FluidBotView botId="scout" />);
    await screen.getByRole("button", { name: "Yes, send" }).click();
    await expect.poll(() => answers).toEqual([{ text: "send@card_1", question_id: "card_1" }]);
  });

  it("of a question shown again goes with the number the question had", async () => {
    messages = [cardMessage(1, { id: "card_9", question_id: "card_1" })];
    const screen = await show(<FluidBotView botId="scout" />);
    await screen.getByRole("button", { name: "Yes, send" }).click();
    await expect.poll(() => answers).toEqual([{ text: "send@card_1", question_id: "card_1" }]);
  });

  it("of a question that is over says so and shows what the task asks now", async () => {
    messages = [cardMessage(1, {})];
    refuse = () => {
      const next = { ...cardMessage(2, {}), cards: [], text: "And to the partners?" };
      messages = [cardMessage(1, { closed: true }), next];
      return "QUESTION_CLOSED";
    };
    const screen = await show(<FluidBotView botId="scout" />);
    await screen.getByRole("button", { name: "Yes, send" }).click();
    await expect.poll(() => toasts).toEqual([`Answer not sent: ${CLOSED}`]);
    // At once, not with the look the window takes at the chat every five seconds.
    await expect.element(screen.getByText("And to the partners?"), { timeout: 2500 }).toBeVisible();
  });
});

describe("typed words", () => {
  const typeIn = async (screen: Awaited<ReturnType<typeof show>>, box: string, words: string) => {
    await expect.element(screen.getByTestId(box)).toBeVisible();
    await userEvent.type(screen.getByTestId(box), words);
  };
  const newQuestion = () => {
    task = { ...task, ...asks("And to the partners?", "card_2") };
    refuse = (body) => (body.question_id === "card_2" ? null : "QUESTION_CHANGED");
  };

  it("in the task answer the question they were written to, and stay when it is over", async () => {
    const screen = await show(<OpenTask />);
    await typeIn(screen, "task-feedback", "only to the first ten");
    newQuestion();
    await lookAgain();
    await expect.element(screen.getByText("And to the partners?")).toBeVisible();
    await userEvent.type(screen.getByTestId("task-feedback"), " please{Enter}");
    await expect
      .poll(() => answers)
      .toEqual([{ text: "only to the first ten please", question_id: "card_1" }]);
    await expect.poll(() => toasts).toEqual([`Couldn't send: ${CHANGED}`]);
    await expect
      .element(screen.getByTestId("task-feedback"))
      .toHaveValue("only to the first ten please");
    // They know about the new question now: the same words can answer it.
    await screen.getByTestId("task-feedback-send").click();
    await expect
      .poll(() => answers[1])
      .toEqual({ text: "only to the first ten please", question_id: "card_2" });
    await expect.element(screen.getByTestId("task-feedback")).toHaveValue("");
  });

  it("in the task show the new question at once when the service refuses them", async () => {
    const screen = await show(<OpenTask />);
    await typeIn(screen, "task-feedback", "only to the first ten");
    newQuestion();
    await screen.getByTestId("task-feedback-send").click();
    await expect.element(screen.getByText("And to the partners?")).toBeVisible();
    await expect.element(screen.getByTestId("task-feedback")).toHaveValue("only to the first ten");
  });

  it("don't vanish and don't start another round when the task finishes meanwhile", async () => {
    const screen = await show(<OpenTask />);
    await typeIn(screen, "task-feedback", "only to the first ten");
    task = {
      ...task,
      ...working,
      status: "done",
      result: "The letter is ready.",
      artifact_urls: ["https://letter.uno4.me"],
    } as BotTask;
    refuse = () => "QUESTION_CLOSED";
    await lookAgain();
    await expect.element(screen.getByTestId("task-accept")).toBeVisible();
    await expect.element(screen.getByTestId("task-feedback")).toHaveValue("only to the first ten");
    await screen.getByTestId("task-feedback-send").click();
    await expect.poll(() => toasts).toEqual([`Couldn't send: ${CLOSED}`]);
    expect(rejected).toBe(0);
    await expect.element(screen.getByTestId("task-feedback")).toHaveValue("only to the first ten");
  });

  it("begun before the task asked anything are no answer to what it asks by now", async () => {
    task = { ...task, ...working };
    const screen = await show(<OpenTask />);
    await typeIn(screen, "task-feedback", "and keep it short");
    newQuestion();
    await lookAgain();
    await expect.element(screen.getByText("And to the partners?")).toBeVisible();
    await screen.getByTestId("task-feedback-send").click();
    await expect.poll(() => answers).toEqual([{ text: "and keep it short", question_id: "" }]);
    await expect.poll(() => toasts).toEqual([`Couldn't send: ${CHANGED}`]);
    await expect.element(screen.getByTestId("task-feedback")).toHaveValue("and keep it short");
    // Now they saw it: sent again, the words are the answer.
    await screen.getByTestId("task-feedback-send").click();
    await expect
      .poll(() => answers[1])
      .toEqual({ text: "and keep it short", question_id: "card_2" });
  });

  it("in the Inbox answer the question they were written to, and stay when it is over", async () => {
    const screen = await show(<NeedsYou />);
    await screen.getByTestId("home-bot-reply-toggle").click();
    await typeIn(screen, "home-bot-reply", "only to the first ten");
    newQuestion();
    await lookAgain();
    await expect.element(screen.getByText("And to the partners?")).toBeVisible();
    await userEvent.type(screen.getByTestId("home-bot-reply"), "{Enter}");
    await expect
      .poll(() => answers)
      .toEqual([{ text: "only to the first ten", question_id: "card_1" }]);
    await expect.poll(() => toasts).toEqual([`Answer not sent: ${CHANGED}`]);
    await expect.element(screen.getByTestId("home-bot-reply")).toHaveValue("only to the first ten");
    await userEvent.type(screen.getByTestId("home-bot-reply"), "{Enter}");
    await expect
      .poll(() => answers[1])
      .toEqual({ text: "only to the first ten", question_id: "card_2" });
    await expect.element(screen.getByTestId("home-bot-reply")).toHaveValue("");
  });

  it("in the Inbox name the question of a row without buttons too", async () => {
    const plain = (question: string, number: string) => {
      task = { ...task, ...asks(question, number) };
      delete (task as { waiting_options?: unknown }).waiting_options;
    };
    plain("Whom to write to?", "card_1");
    const screen = await show(<NeedsYou />);
    await expect.element(screen.getByText("Whom to write to?")).toBeVisible();
    await expect.poll(() => queries.isFetching()).toBe(0);
    await typeIn(screen, "home-bot-reply", "to the first ten");
    // Two lines: why the answer was not used, and the question again.
    plain("The computer is full.\nWhom to write to?", "card_2");
    refuse = () => "QUESTION_CHANGED";
    await lookAgain();
    await expect
      .poll(() => screen.getByTestId("home-bot-needs-you").element().textContent)
      .toContain("The computer is full.");
    expect((screen.getByTestId("home-bot-needs-you").element() as HTMLElement).innerText).toContain(
      "The computer is full.\nWhom to write to?",
    );
    await userEvent.type(screen.getByTestId("home-bot-reply"), "{Enter}");
    await expect.poll(() => answers).toEqual([{ text: "to the first ten", question_id: "card_1" }]);
    await expect.element(screen.getByTestId("home-bot-reply")).toHaveValue("to the first ten");
    // Unsent words outlive the row: none are left for the next test.
    await userEvent.clear(screen.getByTestId("home-bot-reply"));
  });

  it("in the Inbox stay when nothing waits there any more", async () => {
    const screen = await show(<NeedsYou />);
    await screen.getByTestId("home-bot-reply-toggle").click();
    await typeIn(screen, "home-bot-reply", "only to the first ten");
    task = { ...task, ...working };
    refuse = () => "QUESTION_CLOSED";
    await userEvent.type(screen.getByTestId("home-bot-reply"), "{Enter}");
    await expect.poll(() => toasts).toEqual([`Answer not sent: ${CLOSED}`]);
    await expect.element(screen.getByTestId("home-bot-closed")).toBeVisible();
    await expect.element(screen.getByTestId("home-bot-reply")).toHaveValue("only to the first ten");
    expect(screen.getByRole("button", { name: "Yes, send" }).elements()).toHaveLength(0);
    // Sent all the same, they answer no question.
    await userEvent.type(screen.getByTestId("home-bot-reply"), "{Enter}");
    await expect.poll(() => answers[1]).toEqual({ text: "only to the first ten", question_id: "" });
    await expect.poll(() => toasts).toHaveLength(2);
    await userEvent.clear(screen.getByTestId("home-bot-reply"));
    await expect.element(screen.getByTestId("home-bot-needs-you")).not.toBeInTheDocument();
  });

  it("go as before to a service without numbers", async () => {
    task = { ...task, ...asks("Send the letter?") };
    delete (task as { question_id?: string }).question_id;
    const screen = await show(
      <>
        <OpenTask />
        <NeedsYou />
      </>,
    );
    await typeIn(screen, "task-feedback", "only to the first ten{Enter}");
    await expect.poll(() => answers).toEqual([{ text: "only to the first ten" }]);
    await screen.getByTestId("home-bot-reply-toggle").click();
    await typeIn(screen, "home-bot-reply", "to everybody{Enter}");
    await expect.poll(() => answers[1]).toEqual({ text: "to everybody" });
    await screen.getByTestId("home-bot-choice").getByText("Yes, send").click();
    await expect.poll(() => answers[2]).toEqual({ text: "send" });
  });
});

it("a task open beside the chat asks what the chat asks", async () => {
  messages = [cardMessage(1, {})];
  const screen = await show(
    <>
      <FluidBotView botId="scout" />
      <OpenTask />
    </>,
  );
  await expect.element(screen.getByTestId("task-needs")).toHaveTextContent("Send the letter?");
  await expect.poll(() => queries.isFetching()).toBe(0);
  // Waiting before, waiting now: only the question is another one.
  task = { ...task, ...asks("And to the partners?", "card_2") };
  await queries.invalidateQueries({ queryKey: uno2QueryKeys.botStream("scout") });
  await expect
    .element(screen.getByTestId("task-needs"), { timeout: 2500 })
    .toHaveTextContent("And to the partners?");
});

describe("the number of a question is never shown", () => {
  const seen = () => document.body.textContent ?? "";

  it("in the chat: the button's label stands for the answer", async () => {
    messages = [
      cardMessage(1, { selected: "send@card_1" }),
      { ...cardMessage(2, {}), sender: "user", cards: [], text: "send@card_1" },
      // Pressed before the service numbered its questions, and one whose card is gone.
      cardMessage(3, { id: "card_3", question: "Earlier?", selected: "send@card_3" }),
      { ...cardMessage(4, {}), sender: "user", cards: [], text: "Resumed: later@card_7" },
    ];
    const screen = await show(<FluidBotView botId="scout" />);
    await expect.element(screen.getByText("Resumed: later")).toBeVisible();
    expect(screen.getByText("Yes, send", { exact: true }).elements()).toHaveLength(3);
    expect(seen()).not.toContain("card_");
  });

  it("in the task and its steps", async () => {
    task = {
      ...task,
      ...working,
      live_snapshot: { current_action: "Working on send@card_1" },
      wish: "Letter to the clients",
    } as unknown as BotTask;
    const screen = await show(<OpenTask />);
    await expect.element(screen.getByText("Working on send")).toBeVisible();
    await screen.getByTestId("task-details-toggle").click();
    await screen.getByTestId("task-steps-toggle").click();
    await expect.element(screen.getByText("Resumed: send")).toBeVisible();
    expect(seen()).not.toContain("card_");
  });

  it("in the Inbox", async () => {
    task = { ...task, waiting_question: "You said send@card_1. Not now@card_1" };
    const screen = await show(<NeedsYou />);
    await expect.element(screen.getByText("You said Yes, send. Not now")).toBeVisible();
    expect(seen()).not.toContain("card_");
  });
});
