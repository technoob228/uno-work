#!/usr/bin/env node
// Stand-in for `agy acp` (Antigravity CLI 1.5.28) for AntigravityAdapter.test.ts:
//   - `--version` prints `1.5.28`.
//   - Records whether `initialize` advertised `clientCapabilities.elicitation.form`.
//   - Uses JSON-RPC string ids (`"1"`, `"2"`, …) on server->client requests,
//     matching real `agy acp` (Go).
//   - Prompts:
//       - `ASK_QUESTION`: sends `elicitation/create` with `q1`, `q10`, `q2` + `qN_other`
//         and echoes the exact JSON result it received.
//       - `PENDING_MEDIA_REJECT`: fails once with `agy`'s real error
//         `"Media attachments can't answer the agent's pending question; reply in text"`
//         whenever `prompt` includes an `image` block, and echoes text-only prompts.
//       - `USAGE:520877,27368`: one `usage_update` per number (window 1048576), as
//         agy reports its context counter mid-turn.
//       - `SHOW_META`: replies with the `_meta` its `session/new` got.
//       - `EDIT_FILE:<path>`: asks permission to edit that file (agy 1.6.0's shape) and
//         replies `PERMISSION:<outcome>`.
//   - `FAKE_AGY_LOAD_USAGE=520877,27368`: the same counters while `session/load` replays.
import { createInterface } from "node:readline";

if (process.argv.includes("--version")) {
  process.stdout.write("1.5.28\n");
  process.exit(0);
}

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
const update = (sessionId, sessionUpdate) =>
  send({ method: "session/update", params: { sessionId, update: sessionUpdate } });
const sendUsage = (sessionId, list) => {
  for (const used of (list ?? "").split(",").filter(Boolean)) {
    update(sessionId, { sessionUpdate: "usage_update", used: Number(used), size: 1048576 });
  }
};

const waiting = new Map();
let nextId = 1;
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = String(nextId++);
    waiting.set(id, resolve);
    send({ id, method, params });
  });

let formElicitationAdvertised = false;
let newSessionMeta = null;
let receivedSessionCancel = false;

const sessionSetup = (sessionId) => ({
  sessionId,
  modes: {
    currentModeId: "default",
    availableModes: [{ id: "default", name: "Default" }],
  },
  configOptions: [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: "gemini-4-neon",
      options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
    },
  ],
});

const handlers = {
  initialize: (params) => {
    formElicitationAdvertised = Boolean(params?.clientCapabilities?.elicitation?.form);
    return {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
        mcpCapabilities: { http: true },
      },
      agentInfo: { name: "Antigravity ACP Server", version: "1.5.28" },
      authMethods: [
        { id: "oauth-personal", name: "Log in with Google" },
        { id: "gemini-api-key", name: "Gemini API key" },
      ],
    };
  },
  authenticate: () => ({}),
  "session/new": (params) => {
    newSessionMeta = params?._meta ?? null;
    return sessionSetup("agy-session-1");
  },
  "session/load": ({ sessionId }) => {
    sendUsage(sessionId, process.env.FAKE_AGY_LOAD_USAGE);
    return sessionSetup(sessionId);
  },
  "session/set_mode": () => ({}),
  "session/set_config_option": () => ({
    configOptions: sessionSetup("agy-session-1").configOptions,
  }),
  "session/prompt": async ({ sessionId, prompt }) => {
    const text = (prompt ?? [])
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n");
    const hasImage = (prompt ?? []).some((part) => part.type === "image");

    if (text.includes("PENDING_MEDIA_REJECT")) {
      if (hasImage) {
        throw Object.assign(new Error("pending question"), {
          rpc: {
            code: -32602,
            message: "Media attachments can't answer the agent's pending question; reply in text",
          },
        });
      }
      update(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `TEXT_RETRY_OK:${text}` },
      });
      return { stopReason: "end_turn" };
    }

    if (text.includes("SHOW_META")) {
      update(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `META:${JSON.stringify(newSessionMeta)}` },
      });
      return { stopReason: "end_turn" };
    }

    const editFile = /EDIT_FILE:(\S+)/.exec(text);
    if (editFile) {
      const result = await ask("session/request_permission", {
        sessionId,
        toolCall: {
          toolCallId: "call_edit",
          kind: "edit",
          title: `File ${editFile[1]}`,
          status: "pending",
          locations: [{ path: editFile[1] }],
          rawInput: { Path: editFile[1], Replacement: "x", Target: "y" },
        },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      });
      update(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `PERMISSION:${JSON.stringify(result?.outcome ?? null)}` },
      });
      return { stopReason: "end_turn" };
    }

    const usage = /USAGE:([\d,]+)/.exec(text);
    if (usage) {
      sendUsage(sessionId, usage[1]);
      update(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "usage sent" },
      });
      return { stopReason: "end_turn" };
    }

    if (text.includes("ASK_QUESTION")) {
      if (!formElicitationAdvertised) {
        update(sessionId, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "FALLBACK_PLAIN_TEXT" },
        });
        return { stopReason: "end_turn" };
      }
      const otherField = {
        type: "string",
        title: "Other",
        description: "Optional free-form answer",
      };
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "call_ask_1",
        status: "pending",
        kind: "other",
        title: "Run ask_question",
      });
      const result = await ask("elicitation/create", {
        sessionId,
        toolCallId: "call_ask_1",
        mode: "form",
        message: "The agent has 3 questions.",
        requestedSchema: {
          type: "object",
          properties: {
            q1: {
              type: "string",
              title: "Which architecture?",
              oneOf: [
                { const: "1", title: "(Recommended) Built-in" },
                { const: "2", title: "Cloud" },
              ],
            },
            q1_other: otherField,
            q10: {
              type: "string",
              title: "Enable by default?",
              oneOf: [
                { const: "1", title: "Yes" },
                { const: "2", title: "No" },
              ],
            },
            q10_other: otherField,
            q2: {
              type: "array",
              title: "Which harnesses?",
              items: {
                anyOf: [
                  { const: "1", title: "Claude Code" },
                  { const: "2", title: "Antigravity" },
                  { const: "3", title: "Codex" },
                ],
              },
            },
            q2_other: otherField,
          },
        },
      });
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "call_ask_1",
        status: result?.action === "accept" ? "completed" : "failed",
      });
      update(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: `ELICITATION_RESULT:${JSON.stringify({ result, receivedSessionCancel })}`,
        },
      });
      receivedSessionCancel = false;
      return { stopReason: result?.action === "cancel" ? "cancelled" : "end_turn" };
    }

    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: `elicitation_form=${formElicitationAdvertised}`,
      },
    });
    return { stopReason: "end_turn" };
  },
};

createInterface({ input: process.stdin }).on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "session/cancel") {
    receivedSessionCancel = true;
    return;
  }
  if (!msg.method) {
    // Match strictly by exact string id (like Go's JSON-RPC client!).
    if (typeof msg.id === "string" && waiting.has(msg.id)) {
      const resolve = waiting.get(msg.id);
      waiting.delete(msg.id);
      resolve(msg.result ?? { error: msg.error });
    }
    return;
  }
  const handler = handlers[msg.method];
  if (!handler) {
    if (msg.id !== undefined) {
      send({ id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
    }
    return;
  }
  try {
    const result = await handler(msg.params ?? {});
    if (msg.id !== undefined) send({ id: msg.id, result });
  } catch (err) {
    if (msg.id !== undefined) {
      send({
        id: msg.id,
        error: err?.rpc ?? { code: -32603, message: err?.message ?? String(err) },
      });
    }
  }
});
