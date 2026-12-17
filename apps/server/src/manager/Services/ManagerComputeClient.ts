/**
 * ManagerComputeClient - Typed Effect service wrapping the Uno Compute 2.0
 * HTTP endpoints (`GET /api/v1/compute/pool`, `GET/POST /api/v1/boxes`,
 * `POST /api/v1/sandboxes`, `POST /api/v1/boxes/{id}/exec`).
 *
 * @module ManagerComputeClient
 */
import type {
  ComputeNetworkExit,
  ComputePoolState,
  ComputeRamMb,
  ComputeVmMode,
  ComputeVmSummary,
  ManagerComputerExecResult,
} from "@t3tools/contracts";
import { Context } from "effect";
import type { Effect, Option } from "effect";

import type { ManagerBotProtectedError, ManagerComputeApiError } from "../Errors.ts";

export interface CreateComputerRequest {
  readonly mode: ComputeVmMode;
  readonly name?: string | undefined;
  readonly ram_mb: ComputeRamMb;
  readonly vcpu: number;
  readonly network_exit: ComputeNetworkExit;
  readonly bot_protected: boolean;
  readonly image?: string | undefined;
  readonly expires_in_s?: number | undefined;
}

export interface ExecComputerRequest {
  readonly boxId: number;
  readonly command: string;
  readonly reason?: string | undefined;
  readonly humanConfirmed: boolean;
}

export interface ManagerComputeClientShape {
  readonly getPoolState: () => Effect.Effect<ComputePoolState, ManagerComputeApiError>;
  readonly listComputers: () => Effect.Effect<
    ReadonlyArray<ComputeVmSummary>,
    ManagerComputeApiError
  >;
  readonly getComputer: (
    boxId: number,
  ) => Effect.Effect<Option.Option<ComputeVmSummary>, ManagerComputeApiError>;
  readonly createComputer: (
    input: CreateComputerRequest,
  ) => Effect.Effect<ComputeVmSummary, ManagerComputeApiError>;
  readonly execComputer: (
    input: ExecComputerRequest,
  ) => Effect.Effect<ManagerComputerExecResult, ManagerComputeApiError | ManagerBotProtectedError>;
}

export class ManagerComputeClient extends Context.Service<
  ManagerComputeClient,
  ManagerComputeClientShape
>()("t3/manager/Services/ManagerComputeClient") {}
