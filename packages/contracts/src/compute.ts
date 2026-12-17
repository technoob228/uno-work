/**
 * Uno Compute 2.0 contracts — shared Effect Schemas for AI execution modes,
 * Cloud hours pool state, Persistent & Instant VMs, network exits, and
 * bot-protected confirmation gates.
 *
 * Schema-only module (no runtime side effects).
 *
 * @module compute
 */
import { Effect, Schema } from "effect";
import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";

export const BOT_PROTECTED_CONFIRMATION_CODE = "BOT_PROTECTED_CONFIRMATION_REQUIRED" as const;

export const AiExecutionMode = Schema.Literals(["api_zero_host", "oauth_cloud_session"]);
export type AiExecutionMode = typeof AiExecutionMode.Type;

export const ComputeVmMode = Schema.Literals(["persistent", "instant"]);
export type ComputeVmMode = typeof ComputeVmMode.Type;

export const COMPUTE_NETWORK_EXIT_PATTERN =
  /^(any|none|uno_dc|account:[^\s]+|clean:[a-zA-Z]{2}|proxy:[^\s]+)$/;

export const ComputeNetworkExit = TrimmedNonEmptyString.check(
  Schema.isPattern(COMPUTE_NETWORK_EXIT_PATTERN),
);
export type ComputeNetworkExit = typeof ComputeNetworkExit.Type;

export const COMPUTE_MIN_RAM_MB = 256;

export const ComputeRamMb = Schema.Int.check(Schema.isGreaterThanOrEqualTo(COMPUTE_MIN_RAM_MB));
export type ComputeRamMb = typeof ComputeRamMb.Type;

export const InstantVmProfilePreset = Schema.Literals([
  "auto",
  "512mb",
  "1gb",
  "2gb",
  "4gb",
  "custom_image",
]);
export type InstantVmProfilePreset = typeof InstantVmProfilePreset.Type;
export const DEFAULT_INSTANT_VM_PROFILE_PRESET: InstantVmProfilePreset = "auto";
export const DEFAULT_INSTANT_VM_NETWORK_EXIT: ComputeNetworkExit = "any";

export const AssistantComputeSettings = Schema.Struct({
  instantVmProfile: InstantVmProfilePreset.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_INSTANT_VM_PROFILE_PRESET)),
  ),
  defaultNetworkExit: ComputeNetworkExit.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_INSTANT_VM_NETWORK_EXIT)),
  ),
  customInstantImage: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  requireConfirmationForBotProtected: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true)),
  ),
});
export type AssistantComputeSettings = typeof AssistantComputeSettings.Type;

export const ComputePoolReservation = Schema.Struct({
  box_id: Schema.Int,
  name: Schema.String,
  vcpu: Schema.Number,
  ram_mb: Schema.Int,
  cu: Schema.Number,
  reserved_cu_hours: Schema.Number,
});
export type ComputePoolReservation = typeof ComputePoolReservation.Type;

export const ComputePoolState = Schema.Struct({
  plan: Schema.String,
  period_start: Schema.optional(IsoDateTime),
  period_end: Schema.optional(IsoDateTime),
  hours_remaining_in_period: Schema.optional(Schema.Number),
  monthly_pool_cu_hours: Schema.Number,
  always_on_reserved_cu_hours: Schema.Number,
  ephemeral_used_cu_hours: Schema.Number,
  free_cu_hours: Schema.Number,
  ephemeral_running: NonNegativeInt,
  ephemeral_concurrency_cap: NonNegativeInt,
  plan_concurrency_unlimited: Schema.Boolean,
  max_concurrent_instant_vms: NonNegativeInt,
  trust_ramp_cap: Schema.optional(NonNegativeInt),
  default_instant_image: Schema.optional(Schema.String),
  overdraft_rate_usd_per_cu_hour: Schema.Number,
  overdraft_enabled: Schema.Boolean,
  overdraft_used_cu_hours: Schema.optional(Schema.Number),
  balance_usd: Schema.Number,
  reservations: Schema.Array(ComputePoolReservation),
});
export type ComputePoolState = typeof ComputePoolState.Type;

export const ComputeVmSummary = Schema.Struct({
  box_id: Schema.Int,
  name: Schema.String,
  status: Schema.String,
  vm_mode: ComputeVmMode,
  ram_mb: ComputeRamMb,
  vcpu: Schema.Number,
  billed_cu: Schema.Number,
  bot_protected: Schema.Boolean,
  network_exit: Schema.String,
  overflow_provider: Schema.optional(Schema.String),
});
export type ComputeVmSummary = typeof ComputeVmSummary.Type;

export const ManagerAccountOverviewResult = Schema.Struct({
  pool: ComputePoolState,
  computers: Schema.Array(ComputeVmSummary),
});
export type ManagerAccountOverviewResult = typeof ManagerAccountOverviewResult.Type;

export const ManagerComputerStatusInput = Schema.Struct({
  boxId: Schema.optional(Schema.Int),
  name: Schema.optional(TrimmedNonEmptyString),
});
export type ManagerComputerStatusInput = typeof ManagerComputerStatusInput.Type;

export const ManagerComputerStatusResult = Schema.Struct({
  computers: Schema.Array(ComputeVmSummary),
  pool: Schema.NullOr(ComputePoolState),
});
export type ManagerComputerStatusResult = typeof ManagerComputerStatusResult.Type;

export const ManagerComputerCreateInput = Schema.Struct({
  mode: Schema.optional(ComputeVmMode),
  name: Schema.optional(TrimmedNonEmptyString),
  ram_mb: ComputeRamMb,
  vcpu: Schema.optional(PositiveInt),
  network_exit: Schema.optional(ComputeNetworkExit),
  bot_protected: Schema.optional(Schema.Boolean),
  image: Schema.optional(TrimmedNonEmptyString),
  expires_in_s: Schema.optional(PositiveInt),
});
export type ManagerComputerCreateInput = typeof ManagerComputerCreateInput.Type;

export const ManagerComputerExecInput = Schema.Struct({
  boxId: Schema.Int,
  command: TrimmedNonEmptyString,
  reason: Schema.optional(TrimmedNonEmptyString),
});
export type ManagerComputerExecInput = typeof ManagerComputerExecInput.Type;

export const ManagerComputerExecResult = Schema.Struct({
  box_id: Schema.Int,
  exit_code: Schema.Int,
  stdout: Schema.String,
  stderr: Schema.String,
});
export type ManagerComputerExecResult = typeof ManagerComputerExecResult.Type;
