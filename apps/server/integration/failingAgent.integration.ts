/**
 * An ACP agent that fails, dies or ignores Stop as the message tells it, as a
 * real process under the real adapters, and the daemon around it.
 */ import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Exit, FileSystem, Layer, Schema, Scope } from "effect";
import {
  CommandId,
  CursorSettings,
  CUSTOM_HARNESS_DRIVER_KIND,
  CustomHarnessSettings,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  defaultInstanceIdForDriver,
  HermesSettings,
  MessageId,
  type OrchestrationThread,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
} from "@t3tools/contracts";

import { ServerConfig } from "../src/config.ts";
import { makeCursorAdapter } from "../src/provider/Layers/CursorAdapter.ts";
import { makeCustomHarnessAdapter } from "../src/provider/Layers/CustomHarnessAdapter.ts";
import { makeHermesAdapter } from "../src/provider/Layers/HermesAdapter.ts";
import type { HarnessSandboxPolicyShape } from "../src/provider/Services/HarnessSandboxPolicy.ts";
import { ServerSettingsService } from "../src/serverSettings.ts";
import {
  makeOrchestrationIntegrationHarness,
  type OrchestrationIntegrationHarness,
} from "./OrchestrationEngineHarness.integration.ts";

export const PROJECT_ID = ProjectId.make("project-1");
/** The adapters that talk to an agent process over ACP. */
export const KINDS = [CUSTOM_HARNESS_DRIVER_KIND, "hermes", "cursor"] as const;
export type Kind = (typeof KINDS)[number];
export const instanceOf = (kind: Kind) => defaultInstanceIdForDriver(ProviderDriverKind.make(kind));

/** An ACP agent that does what the message says. */
const AGENT = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const note = (name, text = "") => appendFileSync(process.argv[1] + "." + name, text + "\\n");
if (existsSync(process.argv[1] + ".broken")) process.exit(4);
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
const configOptions = [{ id: "model", name: "Model", category: "model", type: "select",
  currentValue: "default", options: [{ value: "default", name: "Default" }] }];
const waiting = [];
createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "session/cancel") {
    if (waiting.some(({ how }) => how === "leave")) process.exit(3);
    for (const { id, how } of waiting.splice(0)) {
      if (how === "refuse") send({ id, error: { code: -32000, message: "aborted" } });
    }
  }
  if (msg.id === undefined) return;
  if (msg.method === "initialize") return void setTimeout(() => send({ id: msg.id, result: { protocolVersion: 1,
    agentCapabilities: { loadSession: true }, agentInfo: { name: "failing", version: "1" }, authMethods: [] } }),
    existsSync(process.argv[1] + ".slow") ? 1000 : 0);
  if (msg.method === "session/new") return send({ id: msg.id, result: { sessionId: "s-" + process.pid, configOptions } });
  if (msg.method !== "session/prompt") return send({ id: msg.id, result: { configOptions } });
  const text = msg.params.prompt.map((block) => block.text ?? "").join(" ");
  note("prompts", process.pid + " " + text);
  if (text.includes("exit for good")) return void setTimeout(() => { note("broken"); process.exit(3); }, 700);
  if (text.includes("next one is slow")) return void setTimeout(() => { note("slow"); process.exit(3); }, 700);
  if (text.includes("exit at once")) { process.stderr.write("out of memory\\n"); process.exit(3); }
  if (text.includes("answer nonsense")) return send({ id: msg.id, result: {} });
  const refuse = () => { send({ id: msg.id, error: { code: -32000, message: "quota is over" } }); note("refused"); };
  if (text.includes("refuse at once")) return refuse();
  if (text.includes("refuse later")) return void setTimeout(refuse, 700);
  if (text.includes("exit later")) return void setTimeout(() => process.exit(3), 700);
  const goesOn = text.includes("your last response was cut off") && existsSync(process.argv[1] + ".hold");
  const stop = goesOn ? ["", "ignore"] : /on stop (refuse|leave|ignore)/.exec(text);
  if (stop) return void waiting.push({ id: msg.id, how: stop[1] });
  send({ method: "session/update", params: { sessionId: msg.params.sessionId, update: {
    sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All good: " + text.slice(-7) } } } });
  setTimeout(() => send({ id: msg.id, result: { stopReason: "end_turn" } }), 300);
});
`;

/** What the agent wrote down, a line each: every prompt it got (with its process), every refusal, its last word. */
export type AgentNotes = (name: "prompts" | "refused" | "slow") => ReadonlyArray<string>;

interface FailingAgentOptions {
  readonly source?: string;
  readonly kind?: Kind;
  /** Every process takes a second to start. */
  readonly slowStart?: boolean;
  /** Told to go on after a restart, it never finishes. */
  readonly holdsWhenToldToGoOn?: boolean;
  /** The projects the chats' assistant is held to now; null = all of them. */
  readonly projects?: () => ReadonlyArray<string> | null;
}

/** The agent on disk, and daemons that run it: one after another on the same files, or just one. */
export const makeFailingAgent = (options: FailingAgentOptions = {}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "uno-failing-agent-" });
    const agent = path.join(directory, "agent.mjs");
    yield* fileSystem.writeFileString(agent, options.source ?? AGENT);
    const binaryPath = path.join(directory, "agent");
    yield* fileSystem.writeFileString(
      binaryPath,
      `#!/bin/sh\nexec "${process.execPath}" "${agent}"\n`,
    );
    yield* fileSystem.chmod(binaryPath, 0o755);
    if (options.slowStart === true) yield* fileSystem.writeFileString(`${agent}.slow`, "");
    if (options.holdsWhenToldToGoOn === true)
      yield* fileSystem.writeFileString(`${agent}.hold`, "");
    const kind = options.kind ?? CUSTOM_HARNESS_DRIVER_KIND;
    const environment = { PATH: process.env.PATH ?? "", HERMES_HOME: path.join(directory, "home") };
    const makeAdapter = Effect.gen(function* () {
      return kind === "hermes"
        ? yield* makeHermesAdapter(Schema.decodeSync(HermesSettings)({ binaryPath }), {
            environment,
            interruptSettleTimeoutMs: 700,
          })
        : kind === "cursor"
          ? yield* makeCursorAdapter(Schema.decodeSync(CursorSettings)({ binaryPath }), {
              environment,
            })
          : yield* makeCustomHarnessAdapter(
              Schema.decodeSync(CustomHarnessSettings)({ command: binaryPath, args: [] }),
              {
                instanceId: instanceOf(kind),
                displayName: "Failing",
                environment,
                interruptSettleTimeoutMs: 700,
              },
            );
    });

    // In place of bwrap: runs what it was given to run, and holds it to nothing.
    const bwrapPath = path.join(directory, "bwrap");
    yield* fileSystem.writeFileString(
      bwrapPath,
      `#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n`,
    );
    yield* fileSystem.chmod(bwrapPath, 0o755);
    const sandboxPolicy: HarnessSandboxPolicyShape = {
      runtimeCeiling: () => Effect.succeed(null),
      decide: () =>
        Effect.sync(() => {
          const writableDirs = options.projects?.() ?? null;
          if (writableDirs === null) return { _tag: "none" as const };
          const plan = {
            bwrapPath,
            home: directory,
            cwd: directory,
            writableDirs,
            hiddenDirs: [],
            tmpDir: directory,
            assistantProjectId: PROJECT_ID,
          };
          return { _tag: "sandbox" as const, plan };
        }).pipe(Effect.delay("100 millis")),
    };

    const startDaemon = (restartOn?: string) =>
      Effect.gen(function* () {
        const agents = yield* Scope.make();
        const harness = yield* makeAdapter.pipe(
          Scope.provide(agents),
          Effect.flatMap((adapter) =>
            makeOrchestrationIntegrationHarness({
              adapter,
              ...(restartOn === undefined ? {} : { restartOn }),
              ...(options.projects ? { sandboxPolicy } : {}),
            }),
          ),
        );
        // As a stopping daemon does it: its agents go while it still runs.
        const stop = Scope.close(agents, Exit.void).pipe(
          Effect.andThen(Effect.sleep("300 millis")),
          Effect.andThen(harness.dispose),
        );
        yield* Effect.addFinalizer(() =>
          Effect.andThen(harness.dispose, Scope.close(agents, Exit.void)),
        );
        return { ...harness, stop };
      });

    const notes: AgentNotes = (name) =>
      existsSync(`${agent}.${name}`)
        ? readFileSync(`${agent}.${name}`, "utf8").trimEnd().split("\n")
        : [];
    return { startDaemon, notes };
  });

export const createProject = (
  harness: OrchestrationIntegrationHarness,
  kind: Kind = CUSTOM_HARNESS_DRIVER_KIND,
) =>
  harness.engine.dispatch({
    type: "project.create",
    commandId: CommandId.make("cmd-project-create"),
    projectId: PROJECT_ID,
    title: "Integration Project",
    workspaceRoot: harness.workspaceDir,
    defaultModelSelection: { instanceId: instanceOf(kind), model: "default" },
    createdAt: new Date().toISOString(),
  });

export const withServices = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        ServerConfig.layerTest(process.cwd(), { prefix: "uno-failing-config-" }),
        ServerSettingsService.layerTest(),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  );

export const withFailingAgent = <A, E>(
  use: (harness: OrchestrationIntegrationHarness, notes: AgentNotes) => Effect.Effect<A, E>,
  options: FailingAgentOptions = {},
) =>
  withServices(
    Effect.gen(function* () {
      const { startDaemon, notes } = yield* makeFailingAgent(options);
      const harness = yield* startDaemon();
      yield* createProject(harness, options.kind);
      return yield* use(harness, notes);
    }),
  );

export const openChat = (
  harness: OrchestrationIntegrationHarness,
  name: string,
  kind: Kind = CUSTOM_HARNESS_DRIVER_KIND,
) =>
  harness.engine
    .dispatch({
      type: "thread.create",
      commandId: CommandId.make(`cmd-create-${name}`),
      threadId: ThreadId.make(name),
      projectId: PROJECT_ID,
      title: name,
      modelSelection: { instanceId: instanceOf(kind), model: "default" },
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      runtimeMode: "full-access",
      branch: null,
      worktreePath: harness.workspaceDir,
      createdAt: new Date().toISOString(),
    })
    .pipe(Effect.as(ThreadId.make(name)));

export const send = (
  harness: OrchestrationIntegrationHarness,
  threadId: ThreadId,
  text: string,
  nth = 1,
) =>
  harness.engine.dispatch({
    type: "thread.turn.start",
    commandId: CommandId.make(`cmd-send-${threadId}-${nth}`),
    threadId,
    message: {
      messageId: MessageId.make(`msg-${threadId}-${nth}`),
      role: "user",
      text,
      attachments: [],
    },
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    runtimeMode: "full-access",
    createdAt: new Date().toISOString(),
  });

export const pressStop = (harness: OrchestrationIntegrationHarness, threadId: ThreadId, nth = 1) =>
  harness.engine.dispatch({
    type: "thread.turn.interrupt",
    commandId: CommandId.make(`cmd-stop-${nth}`),
    threadId,
    createdAt: new Date().toISOString(),
  });

export const closeChat = (harness: OrchestrationIntegrationHarness, threadId: ThreadId) =>
  harness.engine.dispatch({
    type: "thread.session.stop",
    commandId: CommandId.make("cmd-close"),
    threadId,
    createdAt: new Date().toISOString(),
  });

export const detailOf = (activity: OrchestrationThread["activities"][number]) =>
  (activity.payload as { readonly detail?: string }).detail;

export const failuresIn = (thread: OrchestrationThread) =>
  thread.activities.filter((activity) => activity.kind === "provider.turn.start.failed").length;
