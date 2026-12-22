import "../../index.css";

import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { OutgoingBotMessage } from "../../uno2/outgoingBotMessage";
import type { SavedBotImage } from "./botComposerImages";

const saves: Array<(image: SavedBotImage) => void> = [];

vi.mock("./WorkspaceComputerControls", () => ({ useWorkspaceEnvironmentId: () => "env-1" }));
vi.mock("./botComposerImages", async (original) => ({
  ...(await original<typeof import("./botComposerImages")>()),
  saveBotImage: () => new Promise<SavedBotImage>((resolve) => saves.push(resolve)),
}));

const { BotComposer } = await import("./BotComposer");

const SAVED: SavedBotImage = {
  name: "shot.png",
  localPath: "/home/me/Recordings/shot.png",
  driveKey: null,
  shareUrl: null,
};

function Chat(props: { readonly onSend: (message: OutgoingBotMessage) => void }) {
  const [draft, setDraft] = useState("");
  return (
    <div>
      <div data-testid="empty-chat" style={{ height: 300 }} />
      <BotComposer
        botId="cooper"
        botName="Cooper"
        draft={draft}
        onDraftChange={setDraft}
        busy={false}
        onSend={async (message) => {
          setDraft("");
          props.onSend(message);
          return true;
        }}
      />
    </div>
  );
}

function dragEvent(type: string) {
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(new File(["png"], "shot.png", { type: "image/png" }));
  return new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer });
}

beforeEach(() => void saves.splice(0));

describe("a screenshot dropped on the chat", () => {
  it("lands in the box when dropped anywhere in the window, and lights the box up meanwhile", async () => {
    const screen = await render(<Chat onSend={() => undefined} />);
    const empty = screen.getByTestId("empty-chat").element();
    const over = dragEvent("dragover");
    empty.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    await expect.element(screen.getByTestId("bot-composer")).toHaveClass(/bg-primary/);

    const drop = dragEvent("drop");
    empty.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
    await expect.element(screen.getByText("shot.png")).toBeVisible();
    await expect.element(screen.getByTestId("bot-composer")).not.toHaveClass(/bg-primary/);
    expect(saves).toHaveLength(1);
  });

  it("goes out at once and only once, with the picture still being saved", async () => {
    const onSend = vi.fn<(message: OutgoingBotMessage) => void>();
    const screen = await render(<Chat onSend={onSend} />);
    screen.getByTestId("empty-chat").element().dispatchEvent(dragEvent("drop"));
    await expect.element(screen.getByText("shot.png")).toBeVisible();
    await userEvent.type(screen.getByTestId("bot-message-input"), "look{Enter}{Enter}");

    expect(onSend).toHaveBeenCalledTimes(1);
    const message = onSend.mock.calls[0]![0];
    if (typeof message === "string") throw new Error("expected a message waiting for its picture");
    expect(message.preview).toBe("look\n\n**shot.png** (image)");
    await expect.element(screen.getByTestId("bot-message-input")).toHaveValue("");
    await expect.element(screen.getByText("shot.png")).not.toBeInTheDocument();

    saves[0]!(SAVED);
    expect(await message.text).toContain("`/home/me/Recordings/shot.png`");
  });
});

describe("Enter pressed twice", () => {
  it("sends one message", async () => {
    const onSend = vi.fn<(message: OutgoingBotMessage) => void>();
    const screen = await render(<Chat onSend={onSend} />);
    const input = screen.getByTestId("bot-message-input");
    await userEvent.type(input, "ship it");
    const press = () =>
      input
        .element()
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        );
    press();
    press();
    await expect.element(input).toHaveValue("");
    expect(onSend.mock.calls).toEqual([["ship it"]]);
  });
});
