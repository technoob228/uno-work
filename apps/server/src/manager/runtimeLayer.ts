import { Layer } from "effect";

import { AssistantScheduledTurnsLive } from "../assistants/scheduledTurn.ts";
import { AssistantSchedulesLive } from "../assistants/schedules.ts";
import { AutomationsServiceLive } from "../automations/AutomationsService.ts";
import { OutsideThreadsLive } from "../automations/outsideThreads.ts";
import { ManagerActionProposalRepositoryLive } from "../persistence/Layers/ManagerActionProposals.ts";
import { ManagerCapabilityTokenRepositoryLive } from "../persistence/Layers/ManagerCapabilityTokens.ts";
import { ManagerConnectorBindingRepositoryLive } from "../persistence/Layers/ManagerConnectorBindings.ts";
import { ManagerConnectorRepositoryLive } from "../persistence/Layers/ManagerConnectors.ts";
import { ProjectionPendingApprovalRepositoryLive } from "../persistence/Layers/ProjectionPendingApprovals.ts";
import { RemindersRepositoryLive } from "../persistence/Layers/Reminders.ts";
import { AssistantBootstrapLive, ManagerAssistantServiceLive } from "./Layers/AssistantService.ts";
import { ManagerAssistantLlmLive } from "./Layers/AssistantLlmService.ts";
import { ManagerAccountDefaultAiLive } from "./Layers/AccountDefaultAi.ts";
import { AssistantPushServiceLive } from "./Layers/AssistantPush.ts";
import { ConnectorEventsForwarderLive } from "./Layers/ConnectorEventsForwarder.ts";
import { ConnectorNotifyServiceLive } from "./Layers/ConnectorNotify.ts";
import { TaskDoneNotifyLive } from "./Layers/TaskDoneNotify.ts";
import { ManagerApprovalServiceLive } from "./Layers/ManagerApprovalService.ts";
import { ManagerBudgetServiceLive } from "./Layers/ManagerBudgetService.ts";
import { ManagerTokenAuthServiceLive } from "./Layers/ManagerTokenAuth.ts";
import { ManagerToolServiceLive } from "./Layers/ManagerToolService.ts";
import { ManagerTelegramServiceLive } from "./Layers/TelegramConnector.ts";
import { ManagerSlackServiceLive } from "./Layers/SlackConnector.ts";

const ManagerRepositoriesLive = Layer.mergeAll(
  ManagerActionProposalRepositoryLive,
  ManagerCapabilityTokenRepositoryLive,
  ManagerConnectorBindingRepositoryLive,
  ManagerConnectorRepositoryLive,
  ProjectionPendingApprovalRepositoryLive,
  RemindersRepositoryLive,
);

/**
 * Manager tool layer runtime. Requires `SqlClient`, `OrchestrationEngineService`,
 * `ProjectionSnapshotQuery` and `ProviderRegistry` (the assistant picks its
 * default harness from what is actually authenticated) from the outer runtime
 * (see `server.ts`).
 *
 * Exposes the repositories too: the assistant HTTP routes read connectors and
 * the assistant token directly.
 */
export const ManagerLayerLive = Layer.mergeAll(
  ManagerToolServiceLive,
  // Pushes thread events (errors, approvals, opt-in completions) to bound
  // chats; consumes the notify service and the engine provided below.
  ConnectorEventsForwarderLive,
  // "Your agent finished": a long task ends with no Uno Work open → Uno's bot / email.
  TaskDoneNotifyLive,
  // The assistant's engine: Hermes install + which LLM the Uno chat uses.
  ManagerAssistantLlmLive,
  // schedule_* tools: the console's scheduled tasks on this computer.
  AssistantSchedulesLive,
  // `uno-work assistant-turn`: a scheduled turn, answered to the chats.
  AssistantScheduledTurnsLive,
  // Automations (the console keeps them): the web routes, automation_* tools.
  AutomationsServiceLive,
).pipe(
  // Order matters: each layer's requirements are satisfied by the layers
  // provided AFTER it in this pipe.
  Layer.provideMerge(ManagerAssistantServiceLive),
  // "Your thread is done" for assistants: watches the chats they hand work
  // to and reports back into their conversations (through Telegram / Slack
  // below). The tools and the forwarder above read it.
  Layer.provideMerge(AssistantPushServiceLive),
  // Outbound channel (HTTP notify + forwarder) on top of the Telegram sender.
  Layer.provideMerge(ConnectorNotifyServiceLive),
  Layer.provideMerge(ManagerTelegramServiceLive),
  Layer.provideMerge(ManagerSlackServiceLive),
  // Chats holding a stranger's text (site forms, webhooks, group members the
  // owner let in): their tools ask. Below both connectors, which mark them:
  // above one of them it would silently never mark (`slackMembersLive.test.ts`).
  Layer.provideMerge(OutsideThreadsLive),
  Layer.provideMerge(ManagerApprovalServiceLive),
  // The account's default AI: what chats the assistant starts run on.
  Layer.provideMerge(ManagerAccountDefaultAiLive),
  Layer.provide(ManagerBudgetServiceLive),
  Layer.provideMerge(ManagerTokenAuthServiceLive),
  Layer.provideMerge(ManagerRepositoriesLive),
);

/**
 * Startup effect: ensure the assistant project/workspace/token exist. Wired
 * separately so it can depend on the full manager layer.
 */
export const ManagerAssistantBootstrapLive = AssistantBootstrapLive;
