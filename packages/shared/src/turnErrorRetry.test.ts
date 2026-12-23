import { describe, expect, it } from "vitest";

import { UNO_WORK_NOTE_PREFIX, parseUnoWorkNote } from "./secretRequestCopy.ts";
import {
  isInternalTurnFailure,
  BUSY_DEFAULT_RETRY_SECONDS,
  NO_ANSWER_RETRY_DELAYS_MS,
  ORPHANED_PROVIDER_SESSION_ERROR,
  BACKGROUND_STOPPED_NOTE,
  RESTART_BACKGROUND_NOTE_BODY,
  RESTART_NOTE_BODY,
  TURN_AUTO_RETRY_MAX_ATTEMPTS,
  UPDATE_RESTART_NOTE_BODY,
  classifyTurnError,
  decideTurnAutoRetry,
  isRestartCutOffError,
  tryAgainNoteBody,
  turnAutoRetryNoteBody,
  turnAutoRetryNoteLine,
  updateRestartNoteLine,
} from "./turnErrorRetry.ts";

describe("classifyTurnError", () => {
  it("knows the gateway's 'AI is busy' in its new and old wording", () => {
    expect(
      classifyTurnError(
        "Uno AI is busy for you: 6 AI requests are already running. Retry after 10 s (Retry-After header), or run fewer agents in parallel.",
      ),
    ).toEqual({ kind: "busy", retryAfterSeconds: 10 });
    expect(
      classifyTurnError(
        "Too many AI requests are running on this account at once. Wait a moment and retry, or run fewer agents in parallel.",
      ),
    ).toEqual({ kind: "busy", retryAfterSeconds: BUSY_DEFAULT_RETRY_SECONDS });
    expect(classifyTurnError('{"error":{"code":"ai_busy","retry_after":25}}')).toEqual({
      kind: "busy",
      retryAfterSeconds: 25,
    });
    expect(classifyTurnError("429 Too Many Requests").kind).toBe("busy");
    expect(classifyTurnError("Provider returned error: overloaded_error").kind).toBe("busy");
  });

  it("caps a silly wait", () => {
    expect(classifyTurnError("Uno AI is busy for you. Retry after 999 s").retryAfterSeconds).toBe(
      120,
    );
  });

  it("knows 'the model didn't answer'", () => {
    expect(classifyTurnError("Uno AI didn't answer in time — try again.").kind).toBe("no-answer");
    expect(classifyTurnError("upstream timed out").kind).toBe("no-answer");
    expect(classifyTurnError("502 Bad Gateway").kind).toBe("no-answer");
    // The gateway's in-stream SSE error chunk, as opencode reports it.
    expect(
      classifyTurnError(
        '{"message":"Uno AI didn\'t answer in time — try again.","type":"upstream_timeout","code":"upstream_timeout"}',
      ).kind,
    ).toBe("no-answer");
    expect(classifyTurnError('{"code":"upstream_timeout"}').kind).toBe("no-answer");
  });

  it("knows 'Uno AI stopped answering' (a broken stream), as the person reads it and as raw JSON", () => {
    expect(classifyTurnError(STOPPED_ANSWERING).kind).toBe("no-answer");
    expect(
      classifyTurnError(
        '{"message":"Uno AI stopped answering — try again.","type":"upstream_error","code":"upstream_error"}',
      ).kind,
    ).toBe("no-answer");
    // A provider's refusal relayed as upstream_error is not a broken stream.
    expect(
      classifyTurnError('{"error":{"message":"Invalid model","type":"upstream_error","code":400}}')
        .kind,
    ).toBe("other");
  });

  it("leaves everything else alone", () => {
    expect(classifyTurnError("Provider session did not survive a server restart.").kind).toBe(
      "other",
    );
    expect(classifyTurnError("Port 4290 is busy").kind).toBe("other");
    expect(classifyTurnError("ENOENT: no such file or directory").kind).toBe("other");
  });
});

const UPSTREAM_TIMEOUT = "Uno AI didn't answer in time — try again.";
const STOPPED_ANSWERING = "Uno AI stopped answering — try again.";

describe("decideTurnAutoRetry", () => {
  it("continues a turn the model didn't answer: 15 s, then 45 s, then the person decides", () => {
    expect(decideTurnAutoRetry({ error: UPSTREAM_TIMEOUT, attemptsUsed: 0 })).toEqual({
      retry: true,
      kind: "no-answer",
      attempt: 1,
      maxAttempts: TURN_AUTO_RETRY_MAX_ATTEMPTS,
      delayMs: 15_000,
    });
    expect(decideTurnAutoRetry({ error: "502 Bad Gateway", attemptsUsed: 1 })).toMatchObject({
      retry: true,
      attempt: 2,
      delayMs: 45_000,
    });
    expect(decideTurnAutoRetry({ error: UPSTREAM_TIMEOUT, attemptsUsed: 2 })).toEqual({
      retry: false,
      reason: "attempts-used",
    });
    expect(NO_ANSWER_RETRY_DELAYS_MS).toHaveLength(TURN_AUTO_RETRY_MAX_ATTEMPTS);
  });

  it("continues a broken stream the same way, within the same limit (Misha 29.10)", () => {
    expect(decideTurnAutoRetry({ error: STOPPED_ANSWERING, attemptsUsed: 0 })).toEqual({
      retry: true,
      kind: "no-answer",
      attempt: 1,
      maxAttempts: TURN_AUTO_RETRY_MAX_ATTEMPTS,
      delayMs: 15_000,
    });
    expect(decideTurnAutoRetry({ error: STOPPED_ANSWERING, attemptsUsed: 1 })).toMatchObject({
      retry: true,
      attempt: 2,
      delayMs: 45_000,
    });
    expect(decideTurnAutoRetry({ error: STOPPED_ANSWERING, attemptsUsed: 2 })).toEqual({
      retry: false,
      reason: "attempts-used",
    });
  });

  it("waits as long as a busy gateway asks", () => {
    expect(
      decideTurnAutoRetry({ error: "Uno AI is busy for you. Retry after 25 s", attemptsUsed: 0 }),
    ).toMatchObject({ retry: true, kind: "busy", attempt: 1, delayMs: 25_000 });
    expect(decideTurnAutoRetry({ error: "429 Too Many Requests", attemptsUsed: 1 })).toMatchObject({
      retry: true,
      kind: "busy",
      attempt: 2,
      delayMs: BUSY_DEFAULT_RETRY_SECONDS * 1_000,
    });
  });

  it("never retries billing, sign-in or anything else", () => {
    for (const error of [
      "Your AI hours are used up. Top up at https://console.uno4.dev/billing",
      "HTTP 402: insufficient_credits",
      "Not signed in. Run codex login.",
      "Provider session did not survive a server restart. Send a new message to continue.",
      "ENOENT: no such file or directory",
    ]) {
      expect(decideTurnAutoRetry({ error, attemptsUsed: 0 })).toEqual({
        retry: false,
        reason: "not-retryable",
      });
    }
  });
});

describe("auto-retry note", () => {
  it("reads as one calm line in the chat, with the attempt", () => {
    const body = turnAutoRetryNoteBody({ kind: "no-answer", attempt: 1, maxAttempts: 2 });
    expect(body).toContain("Continue the task from where you stopped");
    expect(parseUnoWorkNote(`${UNO_WORK_NOTE_PREFIX}${body}`)).toEqual({
      kind: "auto-retry",
      text: "Uno AI didn't answer — trying again automatically (1 of 2)…",
    });
    expect(
      turnAutoRetryNoteLine(turnAutoRetryNoteBody({ kind: "busy", attempt: 2, maxAttempts: 2 })),
    ).toBe("Uno AI was busy — trying again automatically (2 of 2)…");
  });

  it("is not mistaken for an error to retry", () => {
    const body = turnAutoRetryNoteBody({ kind: "no-answer", attempt: 1, maxAttempts: 2 });
    expect(classifyTurnError(body).kind).toBe("other");
    expect(turnAutoRetryNoteLine("Continue please")).toBeNull();
  });
});

describe("a turn cut off by a restart", () => {
  it("is recognised in the error the daemon stamps, and in its older short form", () => {
    expect(isRestartCutOffError(ORPHANED_PROVIDER_SESSION_ERROR)).toBe(true);
    expect(isRestartCutOffError("Provider session did not survive a server restart.")).toBe(true);
    expect(isRestartCutOffError("Claude Code process exited with code 1")).toBe(false);
    expect(isRestartCutOffError(null)).toBe(false);
  });

  it("is never retried as busy / didn't answer: the update continuation handles it", () => {
    expect(
      decideTurnAutoRetry({ error: ORPHANED_PROVIDER_SESSION_ERROR, attemptsUsed: 0 }),
    ).toEqual({ retry: false, reason: "not-retryable" });
  });

  it("the continuation after an update reads as one calm line in the chat", () => {
    expect(UPDATE_RESTART_NOTE_BODY).toContain("Continue the task from where you stopped");
    expect(parseUnoWorkNote(`${UNO_WORK_NOTE_PREFIX}${UPDATE_RESTART_NOTE_BODY}`)).toEqual({
      kind: "update-restart",
      text: "Uno Work restarted for an update. The agent goes on where it stopped.",
    });
    expect(updateRestartNoteLine("Continue please")).toBeNull();
    expect(classifyTurnError(UPDATE_RESTART_NOTE_BODY).kind).toBe("other");
  });
});

describe("an agent that stopped by itself", () => {
  it("is a calm notice, continued automatically like a model that didn't answer", () => {
    const error = "OpenCode server exited unexpectedly (0).";
    expect(classifyTurnError(error).kind).toBe("agent-stopped");
    const decision = decideTurnAutoRetry({ error, attemptsUsed: 0 });
    expect(decision).toMatchObject({ retry: true, kind: "agent-stopped", delayMs: 15_000 });
    const body = turnAutoRetryNoteBody({ kind: "agent-stopped", attempt: 1, maxAttempts: 2 });
    expect(parseUnoWorkNote(`${UNO_WORK_NOTE_PREFIX}${body}`)?.text).toBe(
      "The agent stopped — trying again automatically (1 of 2)…",
    );
  });
});

describe("notes", () => {
  it("a clean restart continues with its own line", () => {
    expect(parseUnoWorkNote(`${UNO_WORK_NOTE_PREFIX}${RESTART_NOTE_BODY}`)?.text).toBe(
      "Uno Work restarted. The agent goes on where it stopped.",
    );
  });

  it("a restart that ended background work has its own line, and only it", () => {
    expect(parseUnoWorkNote(`${UNO_WORK_NOTE_PREFIX}${RESTART_BACKGROUND_NOTE_BODY}`)).toEqual({
      kind: "update-restart",
      text: "Uno Work restarted. The agent checks on what it had left running in the background.",
    });
    expect(updateRestartNoteLine(BACKGROUND_STOPPED_NOTE)).toBeNull();
  });

  it("Try again carries the task and shows one line instead of a copy of the message", () => {
    const text = `${UNO_WORK_NOTE_PREFIX}${tryAgainNoteBody("build the site")}`;
    expect(text).toContain("build the site");
    expect(parseUnoWorkNote(text)).toMatchObject({ kind: "auto-retry", text: "Trying again…" });
  });
});

describe("isInternalTurnFailure", () => {
  it("knows our own words for an agent that didn't start", () => {
    expect(
      isInternalTurnFailure(
        "ProviderAdapterProcessError: Provider adapter process error (opencode) for thread 644d",
      ),
    ).toBe(true);
    expect(isInternalTurnFailure("Error: boom\n    at Generator.next (<anonymous>)")).toBe(true);
  });

  it("leaves sentences written for people", () => {
    expect(
      isInternalTurnFailure("Claude is not signed in. Run `claude auth login` and try again."),
    ).toBe(false);
    expect(isInternalTurnFailure("Uno AI didn't answer in time.")).toBe(false);
  });
});
