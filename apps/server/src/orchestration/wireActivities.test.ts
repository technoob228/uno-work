import type {
  OrchestrationEvent,
  OrchestrationThread,
  OrchestrationThreadActivity,
} from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { toWireActivity, toWireThread, toWireThreadEvent } from "./wireActivities.ts";

const PICTURE = "iVBORw0KGgoAAAANSUhEUgAABQAAAA".repeat(2_000);

function step(payload: unknown, kind = "tool.completed"): OrchestrationThreadActivity {
  return {
    id: "a1",
    tone: "tool",
    kind,
    summary: "Read",
    payload,
    turnId: "t1",
    createdAt: "2026-12-22T10:00:00.000Z",
  } as unknown as OrchestrationThreadActivity;
}

const readImage = {
  itemType: "dynamic_tool_call",
  detail: "Read: shot.png",
  data: {
    toolCallId: "call-1",
    toolName: "Read",
    input: { file_path: "/tmp/shot.png" },
    result: {
      content: [
        { type: "text", text: "a picture" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: PICTURE } },
      ],
    },
  },
};

describe("tool steps on the wire", () => {
  it("leaves the picture out and everything the row is drawn from in", () => {
    const original = step(readImage);
    const sent = toWireActivity(original);
    expect(JSON.stringify(sent).length).toBeLessThan(1_000);
    expect(sent.payload).toEqual({
      ...readImage,
      data: {
        ...readImage.data,
        result: {
          content: [
            { type: "text", text: "a picture" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: "" } },
          ],
        },
      },
    });
    // The stored activity is not touched.
    expect(original.payload).toBe(readImage);
    expect(readImage.data.result.content[1]?.source?.data).toBe(PICTURE);
  });

  it("drops data URLs", () => {
    const sent = toWireActivity(step({ data: { url: `data:image/png;base64,${PICTURE}` } }));
    expect(sent.payload).toEqual({ data: { url: "" } });
  });

  it("keeps long text, code and JSON as they are", () => {
    for (const text of [
      "The build finished. ".repeat(1_000),
      "const a = 1;\n".repeat(1_000),
      JSON.stringify({ rows: Array.from({ length: 1_000 }, (_, id) => ({ id })) }),
      "/home/user/projects/app/src/index.ts\n".repeat(500),
      // Output with no spaces or dots: `seq`, `git rev-list`.
      Array.from({ length: 2_000 }, (_, line) => line).join("\n"),
      `${"a1b2c3d4".repeat(5)}\n`.repeat(200),
    ]) {
      const original = step({ data: { rawOutput: { stdout: text } } });
      expect(toWireActivity(original)).toBe(original);
    }
  });

  it("only looks at tool steps", () => {
    const other = step({ picture: PICTURE }, "html.render");
    expect(toWireActivity(other)).toBe(other);
  });

  it("covers the chat as it opens and the steps that follow", () => {
    const thread = { id: "c1", activities: [step(readImage)] } as unknown as OrchestrationThread;
    expect(JSON.stringify(toWireThread(thread))).not.toContain(PICTURE);

    const event = {
      type: "thread.activity-appended",
      sequence: 7,
      payload: { threadId: "c1", activity: step(readImage, "tool.updated") },
    } as unknown as OrchestrationEvent;
    const sent = toWireThreadEvent(event);
    expect(sent.sequence).toBe(7);
    expect(JSON.stringify(sent)).not.toContain(PICTURE);

    const message = { type: "thread.message-sent", payload: {} } as unknown as OrchestrationEvent;
    expect(toWireThreadEvent(message)).toBe(message);
  });
});
