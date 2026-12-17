import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  BOT_PROTECTED_CONFIRMATION_CODE,
  ProjectId,
  type ComputePoolState,
  type ComputeVmSummary,
} from "@t3tools/contracts";
import { Effect, Layer, Option, Ref, Stream } from "effect";

import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ManagerActionProposalRepositoryLive } from "../persistence/Layers/ManagerActionProposals.ts";
import { ManagerCapabilityTokenRepositoryLive } from "../persistence/Layers/ManagerCapabilityTokens.ts";
import { ManagerConnectorRepositoryLive } from "../persistence/Layers/ManagerConnectors.ts";
import { RemindersRepositoryLive } from "../persistence/Layers/Reminders.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { ProjectionPendingApprovalRepository } from "../persistence/Services/ProjectionPendingApprovals.ts";
import { ManagerApprovalServiceLive } from "./Layers/ManagerApprovalService.ts";
import { ManagerBudgetServiceLive } from "./Layers/ManagerBudgetService.ts";
import { computeBilledCu, defaultVcpuForRamMb } from "./Layers/ManagerComputeClient.ts";
import { ManagerTokenAuthServiceLive } from "./Layers/ManagerTokenAuth.ts";
import { ManagerToolServiceLive } from "./Layers/ManagerToolService.ts";
import { handleManagerMcpMessage, MANAGER_MCP_TOOLS } from "./mcp.ts";
import { ManagerApprovalService } from "./Services/ManagerApprovalService.ts";
import {
  type CreateComputerRequest,
  type ExecComputerRequest,
  ManagerComputeClient,
} from "./Services/ManagerComputeClient.ts";
import { ManagerTokenAuthService } from "./Services/ManagerTokenAuth.ts";
import { ManagerToolService } from "./Services/ManagerToolService.ts";

const samplePool: ComputePoolState = {
  plan: "plus",
  period_start: "2026-12-01T00:00:00.000Z",
  period_end: "2027-01-01T00:00:00.000Z",
  hours_remaining_in_period: 360,
  monthly_pool_cu_hours: 3000,
  always_on_reserved_cu_hours: 730,
  ephemeral_used_cu_hours: 12.5,
  free_cu_hours: 2257.5,
  ephemeral_running: 2,
  ephemeral_concurrency_cap: 100,
  plan_concurrency_unlimited: true,
  max_concurrent_instant_vms: 100,
  trust_ramp_cap: 0,
  default_instant_image: "",
  overdraft_rate_usd_per_cu_hour: 0.012,
  overdraft_enabled: true,
  overdraft_used_cu_hours: 0,
  balance_usd: 15,
  reservations: [
    {
      box_id: 395,
      name: "uno-work",
      vcpu: 2,
      ram_mb: 2048,
      cu: 2,
      reserved_cu_hours: 720,
    },
  ],
};

const persistentProtectedVm: ComputeVmSummary = {
  box_id: 395,
  name: "uno-work",
  status: "running",
  vm_mode: "persistent",
  ram_mb: 2048,
  vcpu: 2,
  billed_cu: 2,
  bot_protected: true,
  network_exit: "account:clean-nl",
};

const instantUnprotectedVm: ComputeVmSummary = {
  box_id: 8801,
  name: "task-lint-01",
  status: "running",
  vm_mode: "instant",
  ram_mb: 512,
  vcpu: 1,
  billed_cu: 0.5,
  bot_protected: false,
  network_exit: "any",
  overflow_provider: "promigence",
};

const makeComputeTestLayer = (state: {
  readonly createdRequests: Ref.Ref<ReadonlyArray<CreateComputerRequest>>;
  readonly execRequests: Ref.Ref<ReadonlyArray<ExecComputerRequest>>;
}) => {
  const engineMock = Layer.mock(OrchestrationEngineService)({
    readEvents: () => Stream.empty,
    dispatch: () => Effect.succeed({ sequence: 1 }),
    streamDomainEvents: Stream.empty,
  });

  const projectionMock = Layer.mock(ProjectionSnapshotQuery)({
    getShellSnapshot: () =>
      Effect.succeed({
        snapshotSequence: 1,
        projects: [],
        threads: [],
        updatedAt: new Date().toISOString(),
      }),
    getProjectShellById: () => Effect.succeed(Option.none()),
    getThreadShellById: () => Effect.succeed(Option.none()),
    getThreadDetailById: () => Effect.succeed(Option.none()),
  });

  const pendingApprovalsMock = Layer.mock(ProjectionPendingApprovalRepository)({
    listByThreadId: () => Effect.succeed([]),
  });

  const vms = [persistentProtectedVm, instantUnprotectedVm];

  const computeClientMock = Layer.mock(ManagerComputeClient)({
    getPoolState: () => Effect.succeed(samplePool),
    listComputers: () => Effect.succeed(vms),
    getComputer: (boxId) =>
      Effect.succeed(Option.fromUndefinedOr(vms.find((vm) => vm.box_id === boxId))),
    createComputer: (input) =>
      Ref.update(state.createdRequests, (list) => [...list, input]).pipe(
        Effect.as({
          box_id: 9100,
          name: input.name ?? "created-vm",
          status: "running",
          vm_mode: input.mode,
          ram_mb: input.ram_mb,
          vcpu: input.vcpu,
          billed_cu: computeBilledCu(input.ram_mb, input.vcpu),
          bot_protected: input.bot_protected,
          network_exit: input.network_exit,
        } satisfies ComputeVmSummary),
      ),
    execComputer: (input) =>
      Ref.update(state.execRequests, (list) => [...list, input]).pipe(
        Effect.as({
          box_id: input.boxId,
          exit_code: 0,
          stdout: "ok",
          stderr: "",
        }),
      ),
  });

  const repositories = Layer.mergeAll(
    ManagerActionProposalRepositoryLive,
    ManagerCapabilityTokenRepositoryLive,
    ManagerConnectorRepositoryLive,
    RemindersRepositoryLive,
  ).pipe(Layer.provideMerge(SqlitePersistenceMemory));

  return Layer.mergeAll(ManagerToolServiceLive, ManagerTokenAuthServiceLive).pipe(
    Layer.provideMerge(ManagerApprovalServiceLive),
    Layer.provide(ManagerBudgetServiceLive),
    Layer.provideMerge(computeClientMock),
    Layer.provideMerge(repositories),
    Layer.provide(pendingApprovalsMock),
    Layer.provide(engineMock),
    Layer.provide(projectionMock),
  );
};

it.layer(NodeServices.layer)("compute 2.0 manager MCP tools", (it) => {
  it("computes fractional CU below 1 GB and integer CU at 1 GB+", () => {
    expect(computeBilledCu(256, 1)).toBe(0.25);
    expect(computeBilledCu(512, 1)).toBe(0.5);
    expect(computeBilledCu(1024, 1)).toBe(1);
    expect(computeBilledCu(2048, 2)).toBe(2);
    expect(computeBilledCu(4096, 2)).toBe(4);
    expect(computeBilledCu(1024, 4)).toBe(4);
    expect(defaultVcpuForRamMb(256)).toBe(1);
    expect(defaultVcpuForRamMb(512)).toBe(1);
    expect(defaultVcpuForRamMb(2048)).toBe(2);
    expect(defaultVcpuForRamMb(4096)).toBe(4);
  });

  it.effect(
    "exposes Compute 2.0 tools on MCP tools/list and returns Cloud hours pool in account_overview",
    () =>
      Effect.gen(function* () {
        const createdRequests = yield* Ref.make<ReadonlyArray<CreateComputerRequest>>([]);
        const execRequests = yield* Ref.make<ReadonlyArray<ExecComputerRequest>>([]);

        yield* Effect.gen(function* () {
          const tokenAuth = yield* ManagerTokenAuthService;
          const tools = yield* ManagerToolService;
          const issued = yield* tokenAuth.issueToken({
            label: "assistant:home",
            scopes: ["threads:read", "threads:write", "threads:approve"],
            projectAllowlist: [ProjectId.make("p1")],
            autoApprove: true,
          });
          const caller = yield* tokenAuth.authenticate(`Bearer ${issued.token}`);

          const toolNames = MANAGER_MCP_TOOLS.map((tool) => tool.name);
          expect(toolNames).toContain("account_overview");
          expect(toolNames).toContain("computer_status");
          expect(toolNames).toContain("computer_create");
          expect(toolNames).toContain("computer_exec");

          const overviewOutcome = yield* handleManagerMcpMessage(tools, caller, {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "account_overview", arguments: {} },
          });
          expect(overviewOutcome.kind).toBe("response");
          if (overviewOutcome.kind === "response") {
            const body = overviewOutcome.body as {
              result: { isError: boolean; content: Array<{ text: string }> };
            };
            expect(body.result.isError).toBe(false);
            const payload = JSON.parse(body.result.content[0]!.text) as {
              pool: ComputePoolState;
              computers: ReadonlyArray<ComputeVmSummary>;
            };
            expect(payload.pool.monthly_pool_cu_hours).toBe(3000);
            expect(payload.pool.free_cu_hours).toBe(2257.5);
            expect(payload.pool.max_concurrent_instant_vms).toBe(100);
            expect(payload.pool.plan_concurrency_unlimited).toBe(true);
            expect(payload.computers).toHaveLength(2);
            expect(payload.computers[1]?.overflow_provider).toBe("promigence");
          }
        }).pipe(Effect.provide(makeComputeTestLayer({ createdRequests, execRequests })));
      }),
  );

  it.effect(
    "validates ram_mb >= 256, network_exit, and auto-runs instant VM creation while gating persistent VMs",
    () =>
      Effect.gen(function* () {
        const createdRequests = yield* Ref.make<ReadonlyArray<CreateComputerRequest>>([]);
        const execRequests = yield* Ref.make<ReadonlyArray<ExecComputerRequest>>([]);

        yield* Effect.gen(function* () {
          const tokenAuth = yield* ManagerTokenAuthService;
          const tools = yield* ManagerToolService;
          const issued = yield* tokenAuth.issueToken({
            label: "assistant:auto",
            scopes: ["threads:read", "threads:write", "threads:approve"],
            projectAllowlist: "all",
            autoApprove: true,
          });
          const caller = yield* tokenAuth.authenticate(`Bearer ${issued.token}`);

          // Rejects ram_mb below 256 MB via MCP schema validation
          const badRam = yield* handleManagerMcpMessage(tools, caller, {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "computer_create", arguments: { ram_mb: 128 } },
          });
          expect(badRam.kind).toBe("response");
          if (badRam.kind === "response") {
            const body = badRam.body as { result: { isError: boolean } };
            expect(body.result.isError).toBe(true);
          }

          // Instant VM (256 MB, network_exit: "none") executes immediately for autoApprove assistant
          const instantReceipt = yield* tools.computerCreate(caller, {
            mode: "instant",
            ram_mb: 256,
            network_exit: "none",
          });
          expect(instantReceipt.status).toBe("executed");
          const created = yield* Ref.get(createdRequests);
          expect(created).toHaveLength(1);
          expect(created[0]).toMatchObject({
            mode: "instant",
            ram_mb: 256,
            vcpu: 1,
            network_exit: "none",
            bot_protected: false,
          });

          // Persistent VM ALWAYS requires human confirmation even when autoApprove is true
          const persistentReceipt = yield* tools.computerCreate(caller, {
            mode: "persistent",
            name: "prod-worker",
            ram_mb: 2048,
            network_exit: "account:clean-nl",
          });
          expect(persistentReceipt.status).toBe("pending-approval");
          expect(yield* Ref.get(createdRequests)).toHaveLength(1);
        }).pipe(Effect.provide(makeComputeTestLayer({ createdRequests, execRequests })));
      }),
  );

  it.effect(
    "enforces bot_protected confirmation on Persistent VMs even for autoApprove assistants",
    () =>
      Effect.gen(function* () {
        const createdRequests = yield* Ref.make<ReadonlyArray<CreateComputerRequest>>([]);
        const execRequests = yield* Ref.make<ReadonlyArray<ExecComputerRequest>>([]);

        yield* Effect.gen(function* () {
          const tokenAuth = yield* ManagerTokenAuthService;
          const tools = yield* ManagerToolService;
          const approvalService = yield* ManagerApprovalService;
          const issued = yield* tokenAuth.issueToken({
            label: "assistant:auto",
            scopes: ["threads:read", "threads:write", "threads:approve"],
            projectAllowlist: "all",
            autoApprove: true,
          });
          const caller = yield* tokenAuth.authenticate(`Bearer ${issued.token}`);

          // Unprotected Instant VM executes immediately
          const instantExec = yield* tools.computerExec(caller, {
            boxId: 8801,
            command: "bun run test",
          });
          expect(instantExec.status).toBe("executed");
          const execAfterInstant = yield* Ref.get(execRequests);
          expect(execAfterInstant).toHaveLength(1);
          expect(execAfterInstant[0]?.humanConfirmed).toBe(false);

          // Bot-protected Persistent VM MUST NOT execute silently
          const protectedExec = yield* tools.computerExec(caller, {
            boxId: 395,
            command: "systemctl restart app",
            reason: "Restart app after deploy",
          });
          expect(protectedExec.status).toBe("pending-approval");
          if (protectedExec.status === "pending-approval") {
            expect(protectedExec.confirmationCode).toBe(BOT_PROTECTED_CONFIRMATION_CODE);
            expect(protectedExec.botProtected).toBe(true);

            // Defense-in-depth: ManagerApprovalService refuses auto:* approval
            const autoAttempt = yield* Effect.flip(
              approvalService.resolve({
                proposalId: protectedExec.proposalId,
                decision: "approved",
                resolvedBy: `auto:${caller.tokenId}`,
              }),
            );
            expect(autoAttempt._tag).toBe("ManagerBotProtectedError");

            // Explicit human approval succeeds and sets humanConfirmed: true
            const humanResolved = yield* approvalService.resolve({
              proposalId: protectedExec.proposalId,
              decision: "approved",
              resolvedBy: "owner:session-1",
            });
            expect(humanResolved.status).toBe("approved");
            const allExecs = yield* Ref.get(execRequests);
            expect(allExecs).toHaveLength(2);
            expect(allExecs[1]).toMatchObject({
              boxId: 395,
              command: "systemctl restart app",
              humanConfirmed: true,
            });
          }
        }).pipe(Effect.provide(makeComputeTestLayer({ createdRequests, execRequests })));
      }),
  );
});
