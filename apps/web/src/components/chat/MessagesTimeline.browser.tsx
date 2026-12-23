import "../../index.css";

import { EnvironmentId, EventId, MessageId } from "@t3tools/contracts";
import type { UnsentMark } from "@t3tools/shared/unsentMessage";
import { createRef, type ReactNode } from "react";
import type { LegendListRef } from "@legendapp/list/react";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const scrollToEndSpy = vi.fn();
const getStateSpy = vi.fn(() => ({ isAtEnd: true }));

vi.mock("@legendapp/list/react", async () => {
  const React = await import("react");

  const LegendList = React.forwardRef(function MockLegendList(
    props: {
      data: Array<{ id: string }>;
      keyExtractor: (item: { id: string }) => string;
      renderItem: (args: { item: { id: string } }) => React.ReactNode;
      ListHeaderComponent?: React.ReactNode;
      ListFooterComponent?: React.ReactNode;
    },
    ref: React.ForwardedRef<LegendListRef>,
  ) {
    React.useImperativeHandle(
      ref,
      () =>
        ({
          scrollToEnd: scrollToEndSpy,
          getState: getStateSpy,
        }) as unknown as LegendListRef,
    );

    return (
      <div data-testid="legend-list">
        {props.ListHeaderComponent}
        {props.data.map((item) => (
          <div key={props.keyExtractor(item)}>{props.renderItem({ item })}</div>
        ))}
        {props.ListFooterComponent}
      </div>
    );
  });

  return { LegendList };
});

import { MessagesTimeline } from "./MessagesTimeline";
import { PreviewPaneProvider } from "../preview/PreviewPaneContext";

/** The timeline opens files and links in the right panel, so it lives inside its provider. */
function inPanel(node: ReactNode) {
  return <PreviewPaneProvider>{node}</PreviewPaneProvider>;
}

function buildProps() {
  return {
    isWorking: false,
    activeTurnInProgress: false,
    activeTurnId: null,
    activeTurnStartedAt: null,
    listRef: createRef<LegendListRef | null>(),
    completionDividerBeforeEntryId: null,
    completionSummary: null,
    turnDiffSummaryByAssistantMessageId: new Map(),
    routeThreadKey: "environment-local:thread-1",
    onOpenTurnDiff: vi.fn(),
    revertTurnCountByUserMessageId: new Map(),
    onRevertUserMessage: vi.fn(),
    isRevertingCheckpoint: false,
    onImageExpand: vi.fn(),
    activeThreadEnvironmentId: EnvironmentId.make("environment-local"),
    markdownCwd: undefined,
    resolvedTheme: "dark" as const,
    timestampFormat: "24-hour" as const,
    sidebarViewState: {},
    workspaceRoot: undefined,
    onIsAtEndChange: vi.fn(),
  };
}

describe("MessagesTimeline", () => {
  afterEach(() => {
    scrollToEndSpy.mockReset();
    getStateSpy.mockClear();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("a message the agent may not have says so and is sent again by one press", async () => {
    const lost = MessageId.make("message-lost");
    const mark = EventId.make("not-sent:7");
    const words = (id: string, text: string) => ({
      id,
      kind: "message" as const,
      createdAt: "2026-04-13T12:00:00.000Z",
      message: {
        id: MessageId.make(id),
        role: "user" as const,
        text,
        createdAt: "2026-04-13T12:00:00.000Z",
        streaming: false,
      },
    });
    const pressed: Array<[string, string]> = [];
    let done = () => {};
    const timeline = (notSent: ReadonlyMap<MessageId, UnsentMark>) =>
      inPanel(
        <MessagesTimeline
          {...buildProps()}
          notSent={{
            messages: notSent,
            sendAgain: (messageId, at) => {
              pressed.push([messageId, at]);
              return new Promise((resolve) => (done = resolve));
            },
          }}
          timelineEntries={[words(lost, "book the hall"), words("message-other", "and the food")]}
        />,
      );
    const screen = await render(timeline(new Map([[lost, { id: mark, cutOff: false }]])));

    try {
      const line = page.getByTestId("message-not-sent");
      await expect.element(line).toHaveTextContent("Not sent: Uno Work restarted");
      expect(line.elements()).toHaveLength(1);
      const button = page.getByRole("button", { name: "Send again" });
      await button.click();
      await expect.element(button).toBeDisabled();
      expect(pressed).toEqual([[lost, mark]]);
      done();
      await expect.element(button).toBeEnabled();

      await screen.rerender(timeline(new Map([[lost, { id: mark, cutOff: true }]])));
      await expect.element(line).toHaveTextContent("Cut off: the agent restarted");
      await expect.element(button).toBeVisible();

      await screen.rerender(timeline(new Map()));
      await expect.element(line).not.toBeInTheDocument();
      await expect.element(page.getByText("book the hall")).toBeVisible();
    } finally {
      await screen.unmount();
    }
  });

  it("renders activity rows instead of the empty placeholder when a thread has non-message timeline data", async () => {
    const screen = await render(
      inPanel(
        <MessagesTimeline
          {...buildProps()}
          timelineEntries={[
            {
              id: "work-1",
              kind: "work",
              createdAt: "2026-04-13T12:00:00.000Z",
              entry: {
                id: "work-1",
                createdAt: "2026-04-13T12:00:00.000Z",
                label: "thinking",
                detail: "Inspecting repository state",
                tone: "thinking",
              },
            },
          ]}
        />,
      ),
    );

    try {
      await expect
        .element(page.getByText("Send a message to start the conversation."))
        .not.toBeInTheDocument();
      await expect.element(page.getByText("Thinking - Inspecting repository state")).toBeVisible();
    } finally {
      await screen.unmount();
    }
  });

  it("snaps to the bottom when timeline rows appear after an initially empty render", async () => {
    const requestAnimationFrameSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);

    const props = buildProps();
    const screen = await render(inPanel(<MessagesTimeline {...props} timelineEntries={[]} />));

    try {
      await expect
        .element(page.getByText("Send a message to start the conversation."))
        .toBeVisible();

      await screen.rerender(
        inPanel(
          <MessagesTimeline
            {...props}
            timelineEntries={[
              {
                id: "work-1",
                kind: "work",
                createdAt: "2026-04-13T12:00:00.000Z",
                entry: {
                  id: "work-1",
                  createdAt: "2026-04-13T12:00:00.000Z",
                  label: "thinking",
                  detail: "Inspecting repository state",
                  tone: "thinking",
                },
              },
            ]}
          />,
        ),
      );

      await expect.element(page.getByText("Thinking - Inspecting repository state")).toBeVisible();
      expect(props.onIsAtEndChange).toHaveBeenCalledWith(true);
      expect(scrollToEndSpy).toHaveBeenCalledWith({ animated: false });
      expect(requestAnimationFrameSpy).toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });
});
