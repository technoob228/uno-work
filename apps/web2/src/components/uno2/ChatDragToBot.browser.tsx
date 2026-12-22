import "../../index.css";

import { DndContext, type DragEndEvent, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import type { OutgoingBotMessage } from "../../uno2/outgoingBotMessage";

/**
 * A real mouse drag in a real browser: a chat from the 2.0 sidebar into a bot's
 * message box. The sidebar's sections are draggable too, and used to cancel it.
 */
const spies = vi.hoisted(() => ({
  write: vi.fn(async () => ({})),
}));

vi.mock("../chat/chatDrop", { spy: true });
vi.mock("../../mediaCapture/rawMediaRuntime", () => ({
  realRawMediaWriterDeps: () => ({ homePath: async () => "/Users/me", writeFile: spies.write }),
}));

const { BotComposer } = await import("./BotComposer");
const { SortableSidebarSection } = await import("./Uno2SidebarNav");
const { useBotChatDrop, useSidebarChatDrag } = await import("../sidebar/useSidebarChatDrag");
const { chatTranscriptFile } = await import("../chat/chatDrop");

const chat = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};

function ChatRow() {
  return (
    <div {...useSidebarChatDrag(chat)} data-testid="chat-row" className="h-8 w-56 bg-muted">
      Fix the login page
    </div>
  );
}

function BotRow() {
  return (
    <div {...useBotChatDrop("cooper", () => {})} data-testid="bot-row" className="h-8 w-56 bg-card">
      Cooper
    </div>
  );
}

function Screen(props: {
  onSend: (message: OutgoingBotMessage) => Promise<boolean>;
  onMoved: (event: DragEndEvent) => void;
}) {
  const [draft, setDraft] = useState("");
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const section = (id: string, children: React.ReactNode) => (
    <SortableSidebarSection
      block={{ id, type: "threads", visible: true } as never}
      isTrailingThreads={false}
      canMoveUp
      canMoveDown
      dropEdge={null}
      onMoveUp={() => {}}
      onMoveDown={() => {}}
      hasInlineMenu
    >
      {children}
    </SortableSidebarSection>
  );
  return (
    <div className="flex gap-10 p-4">
      <DndContext sensors={sensors} onDragEnd={props.onMoved}>
        <SortableContext items={["threads", "other"]}>
          <div className="flex w-60 flex-col gap-4">
            {section(
              "threads",
              <>
                <div data-testid="section-title" className="h-8">
                  Threads
                </div>
                <ChatRow />
              </>,
            )}
            {section(
              "other",
              <div data-testid="other-title" className="h-16">
                Other
              </div>,
            )}
            <BotRow />
          </div>
        </SortableContext>
      </DndContext>
      <div className="w-96">
        <BotComposer
          botId="cooper"
          botName="Cooper"
          environmentId="env-1"
          takesSidebarDrops
          draft={draft}
          onDraftChange={setDraft}
          busy={false}
          onSend={props.onSend}
        />
      </div>
    </div>
  );
}

describe("a chat dragged to a bot", () => {
  const onSend = vi.fn(async (_message: OutgoingBotMessage) => true);
  const onMoved = vi.fn();
  beforeEach(async () => {
    vi.mocked(chatTranscriptFile).mockResolvedValue(
      new File(["# Fix"], "Chat - Fix the login page.md", { type: "text/markdown" }),
    );
    await page.viewport(900, 600);
    await render(<Screen onSend={onSend} onMoved={onMoved} />);
  });
  afterEach(async () => {
    await cleanup();
    vi.clearAllMocks();
  });

  const drag = (from: string, to: string) =>
    userEvent.dragAndDrop(page.getByTestId(from), page.getByTestId(to));

  it("lands in the message box and the message says where the transcript is", async () => {
    await drag("chat-row", "bot-message-input");
    await expect.element(page.getByTestId("bot-composer-image")).toHaveTextContent(
      "Chat - Fix the login page.md",
    );
    expect(onMoved).not.toHaveBeenCalled();

    await userEvent.click(page.getByTestId("bot-message-input"));
    await userEvent.keyboard("go on{Enter}");
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    // The line shows at once; the words with the path follow when the file is saved.
    const message = onSend.mock.calls[0]![0];
    const sent = (typeof message === "string" ? message : await message.text) ?? "";
    expect(sent).toContain("go on");
    expect(sent).toContain("transcript");
    expect(sent).toMatch(/\/Users\/me\/Recordings\/.*Chat - Fix the login page\.md/);
    expect(sent).not.toContain("- Link:");
  });

  it("dropped on the bot's row waits in that bot's message box", async () => {
    await drag("chat-row", "bot-row");
    await expect.element(page.getByTestId("bot-composer-image")).toBeInTheDocument();
  });

  it("still moves a section grabbed by its title", async () => {
    await drag("section-title", "other-title");
    await vi.waitFor(() => expect(onMoved).toHaveBeenCalledOnce());
  });
});
