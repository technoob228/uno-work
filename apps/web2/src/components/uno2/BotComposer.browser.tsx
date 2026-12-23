import "../../index.css";

import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  resetVoiceRecordingStoreForTests,
  useVoiceRecordingStore,
  type VoiceRecordingDraft,
} from "../../mediaCapture/voiceRecordingStore";
import { reloadLosesWork } from "../../reloadHold";
import type { OutgoingBotMessage } from "../../uno2/outgoingBotMessage";
import "../../reloadGuards";
import { botComposerDropKey, useComposerDropStore } from "../chat/chatDrop";
import type { SavedBotImage } from "./botComposerImages";

const saves: Array<(image: SavedBotImage) => void> = [];

vi.mock("./WorkspaceComputerControls", () => ({ useWorkspaceEnvironmentId: () => "env-1" }));
vi.mock("./botComposerImages", async (original) => ({
  ...(await original<typeof import("./botComposerImages")>()),
  saveBotImage: () => new Promise<SavedBotImage>((resolve) => saves.push(resolve)),
}));

const reading: Array<(files: File[]) => void> = [];
vi.mock("../files2/moveByDrag", async (original) => ({
  ...(await original<object>()),
  // A file is read from another computer: that takes a while.
  filesForChat: () => new Promise<File[]>((resolve) => reading.push(resolve)),
}));

const { BotComposer } = await import("./BotComposer");
const { useBotBoxFiles } = await import("./botBoxFiles");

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

beforeEach(() => {
  saves.splice(0);
  reading.splice(0);
  useBotBoxFiles.setState({ saved: {}, texts: {} });
  resetVoiceRecordingStoreForTests();
});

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
    await expect.element(screen.getByAltText("shot.png")).toBeVisible();
    await expect.element(screen.getByTestId("bot-composer")).not.toHaveClass(/bg-primary/);
    expect(saves).toHaveLength(1);
  });

  it("goes out at once and only once, with the picture still being saved", async () => {
    const onSend = vi.fn<(message: OutgoingBotMessage) => void>();
    const screen = await render(<Chat onSend={onSend} />);
    screen.getByTestId("empty-chat").element().dispatchEvent(dragEvent("drop"));
    await expect.element(screen.getByAltText("shot.png")).toBeVisible();
    await userEvent.type(screen.getByTestId("bot-message-input"), "look{Enter}{Enter}");

    expect(onSend).toHaveBeenCalledTimes(1);
    const message = onSend.mock.calls[0]![0];
    if (typeof message === "string") throw new Error("expected a message waiting for its picture");
    expect(message.preview).toBe("look\n\n**shot.png** (image)");
    await expect.element(screen.getByTestId("bot-message-input")).toHaveValue("");
    await expect.element(screen.getByAltText("shot.png")).not.toBeInTheDocument();

    saves[0]!(SAVED);
    expect(await message.text).toContain("`/home/me/Recordings/shot.png`");
  });
});

describe("the page after an update", () => {
  it("doesn't load again by itself over a file in the box or on its way out", async () => {
    const screen = await render(<Chat onSend={() => undefined} />);
    expect(reloadLosesWork()).toBe(false);
    screen.getByTestId("empty-chat").element().dispatchEvent(dragEvent("drop"));
    await expect.element(screen.getByAltText("shot.png")).toBeVisible();
    expect(reloadLosesWork()).toBe(true);

    await userEvent.type(screen.getByTestId("bot-message-input"), "look{Enter}");
    await expect.element(screen.getByAltText("shot.png")).not.toBeInTheDocument();
    expect(reloadLosesWork()).toBe(true);

    saves[0]!(SAVED);
    await expect.poll(() => reloadLosesWork()).toBe(false);
  });
});

describe("a voice message that couldn't be saved", () => {
  it("comes back to the box instead of vanishing", async () => {
    const clip = {
      id: "clip-1",
      name: "voice-1.webm",
      mimeType: "audio/webm",
      sizeBytes: 10,
      durationMs: 3_000,
      startedAtIso: "2026-12-22T09:00:00.000Z",
      endedAtIso: "2026-12-22T09:00:03.000Z",
      previewUrl: null,
      status: "failed",
      localPath: null,
      inProject: false,
      driveKey: null,
      shareUrl: null,
      error: "No computer",
    } as unknown as VoiceRecordingDraft;
    useVoiceRecordingStore.setState({ items: { "bot:cooper": [clip] } });
    const onSend = vi.fn<(message: OutgoingBotMessage) => void>();
    const screen = await render(<Chat onSend={onSend} />);
    await userEvent.type(screen.getByTestId("bot-message-input"), "{Enter}");
    const message = onSend.mock.calls[0]![0];
    if (typeof message === "string") throw new Error("expected a message waiting for its clip");
    expect(await message.text).toBeNull();
    expect(useVoiceRecordingStore.getState().items["bot:cooper"]).toEqual([clip]);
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

describe("another bot opened before the message went out", () => {
  function Bots(props: { readonly bot: string }) {
    return (
      <BotComposer
        key={props.bot}
        botId={props.bot}
        botName={props.bot}
        takesSidebarDrops
        draft=""
        onDraftChange={() => undefined}
        busy={false}
        onSend={async () => true}
      />
    );
  }

  it("a file still being read stays with the bot it was dropped on", async () => {
    const screen = await render(<Bots bot="cooper" />);
    useComposerDropStore.getState().offer(botComposerDropKey("cooper"), {
      files: [],
      chats: [],
      computerFiles: { environmentId: "env-1", paths: ["/home/me/salaries.pdf"], folders: [] },
    });
    await expect.poll(() => reading).toHaveLength(1);

    await screen.rerender(<Bots bot="halo" />);
    reading[0]!([new File(["x"], "salaries.pdf", { type: "" })]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect.element(screen.getByText("salaries.pdf")).not.toBeInTheDocument();

    await screen.rerender(<Bots bot="cooper" />);
    await expect.element(screen.getByText("salaries.pdf")).toBeVisible();
  });

  it("files already in the box are there on return", async () => {
    const screen = await render(<Bots bot="cooper" />);
    useComposerDropStore.getState().offer(botComposerDropKey("cooper"), {
      files: [
        new File(["png"], "shot.png", { type: "image/png" }),
        new File(["notes"], "notes.md", { type: "text/markdown" }),
      ],
      chats: [],
    });
    await expect.element(screen.getByAltText("shot.png")).toBeVisible();
    await expect.element(screen.getByText("notes.md")).toBeVisible();

    await screen.rerender(<Bots bot="halo" />);
    await expect.element(screen.getByAltText("shot.png")).not.toBeInTheDocument();
    await screen.rerender(<Bots bot="cooper" />);
    await expect.element(screen.getByAltText("shot.png")).toBeVisible();
    await expect.element(screen.getByText("notes.md")).toBeVisible();
  });
});
