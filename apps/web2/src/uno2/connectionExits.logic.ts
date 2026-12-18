/**
 * Which exit an AI connection on a computer goes out through (Misha 14.12:
 * "у нас там есть менеджмент выходов подписок, он есть для бота, доделаем").
 *
 * The daemon already does it (Uno Work 0.0.207+, branch 1209): every provider
 * connection (`ServerSettings.providerInstances[id]`) may carry a
 * `networkExitId` — `inherit` (or nothing) follows the computer, `direct`
 * skips its exits, any other id pins one of the exits the daemon lists in
 * `GET /api/manager/network` (fail-closed). Bots use it too: a bot's task on a
 * computer is meant to run on that computer's connection for its AI — the
 * default one for its harness, or the bot's own (`routing_rules[].connection`,
 * one per bot and harness), so the connection's exit is the bot's exit there.
 * The bot service sends `connection` next to `harness` with each task; the
 * host that runs it has to honour it (see the bot service's `nativeHarness.ts`).
 *
 * Pure: rows, options, labels and the settings patch. The hook is
 * `useConnectionExits`.
 *
 * @module uno2/connectionExits.logic
 */
import {
  defaultInstanceIdForDriver,
  PROVIDER_DISPLAY_NAMES,
  PROVIDER_NETWORK_EXIT_DIRECT,
  PROVIDER_NETWORK_EXIT_INHERIT,
  type NetworkState,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";

import { buildProviderInstanceUpdatePatch } from "../components/settings/SettingsPanels.logic";
import { parseBotRouting, ruleHarness } from "./botRouting.logic";
import type { AISourceProvider, BotHarnessKind, BotRoutingRule } from "./types";

/** The value the pickers use for "follow the computer". */
export const CONNECTION_AUTOMATIC = "automatic";

export interface ConnectionExitOption {
  readonly value: string;
  readonly label: string;
}

export type ConnectionExitState = "automatic" | "direct" | "pinned" | "missing";

export interface ConnectionExitRow {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  /** "Claude", "Claude · Work", "Codex". */
  readonly name: string;
  /** `CONNECTION_AUTOMATIC`, `direct` or an exit id. */
  readonly value: string;
  readonly valueLabel: string;
  readonly state: ConnectionExitState;
}

const DRIVER_OF_HARNESS: Readonly<Record<BotHarnessKind, string>> = {
  claude: "claudeAgent",
  codex: "codex",
  antigravity: "antigravity",
  gemini: "antigravity",
};

const DRIVER_OF_SOURCE: Readonly<Partial<Record<AISourceProvider, string>>> = {
  anthropic: "claudeAgent",
  openai: "codex",
  gemini: "antigravity",
};

/** The driver a bot's harness (`claude` / `codex` / `gemini`) runs as. */
export function driverOfHarness(harness: BotHarnessKind): string {
  return DRIVER_OF_HARNESS[harness];
}

/** The driver a subscription row stands for on its computer; null — not a plan on a computer. */
export function driverOfSource(provider: AISourceProvider): string | null {
  return DRIVER_OF_SOURCE[provider] ?? null;
}

/** What a stored value means on the screen. */
export function normalizeConnectionExit(value: string | undefined | null): string {
  const trimmed = value?.trim();
  if (!trimmed || trimmed === PROVIDER_NETWORK_EXIT_INHERIT) return CONNECTION_AUTOMATIC;
  return trimmed;
}

/** A daemon exit's name for a menu: "Germany", "uno-work", "Office VPN". */
function exitName(exit: NetworkState["exits"][number]): string {
  return exit.label.trim() || exit.address || exit.id;
}

/** "uno-work's own internet": by name, never "this computer" (a browser has none). */
export function directExitLabel(network: NetworkState | null): string {
  const name = network?.computers.find((computer) => computer.current)?.name?.trim();
  return name ? `${name}'s own internet` : "Its computer's own internet";
}

/**
 * What a connection can be pinned to: Automatic, the exits this computer's
 * Uno Work can carry (an Uno address, a cloud computer, a proxy or a config
 * saved here), and this computer's own internet. Exits that say why they
 * can't be used yet (`note`) are left out.
 */
export function connectionExitOptions(
  network: NetworkState | null,
): ReadonlyArray<ConnectionExitOption> {
  const options: ConnectionExitOption[] = [{ value: CONNECTION_AUTOMATIC, label: "Automatic" }];
  if (network?.available) {
    for (const exit of network.exits) {
      if (exit.note) continue;
      options.push({ value: exit.id, label: exitName(exit) });
    }
  }
  options.push({ value: PROVIDER_NETWORK_EXIT_DIRECT, label: directExitLabel(network) });
  return options;
}

/** How a stored value reads: "Automatic", "Germany", "Exit removed". */
export function describeConnectionExit(
  value: string | undefined | null,
  network: NetworkState | null,
): { readonly label: string; readonly state: ConnectionExitState } {
  const normalized = normalizeConnectionExit(value);
  if (normalized === CONNECTION_AUTOMATIC) return { label: "Automatic", state: "automatic" };
  if (normalized === PROVIDER_NETWORK_EXIT_DIRECT) {
    return { label: directExitLabel(network), state: "direct" };
  }
  const exit = network?.exits.find((entry) => entry.id === normalized);
  if (exit) return { label: exitName(exit), state: "pinned" };
  // The daemon didn't answer yet: don't call it gone.
  if (!network?.available) return { label: "Its own exit", state: "pinned" };
  return { label: "Exit removed", state: "missing" };
}

function driverName(driver: ProviderDriverKind): string {
  return PROVIDER_DISPLAY_NAMES[driver] ?? String(driver);
}

/**
 * The connections worth listing on a computer: every extra one, and a
 * driver's default one when it is signed in, ready, or already has its own
 * exit. Uno's own harness goes through Uno and isn't listed.
 */
export function aiConnectionRows(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: Pick<ServerSettings, "providerInstances"> | null;
  readonly network: NetworkState | null;
}): ReadonlyArray<ConnectionExitRow> {
  const configured = input.settings?.providerInstances ?? {};
  const rows: ConnectionExitRow[] = [];
  for (const provider of input.providers) {
    if (provider.driver === "uno") continue;
    const isDefault = provider.instanceId === defaultInstanceIdForDriver(provider.driver);
    const stored = configured[provider.instanceId]?.networkExitId;
    if (
      isDefault &&
      !stored &&
      provider.auth.status !== "authenticated" &&
      provider.status !== "ready"
    ) {
      continue;
    }
    const base = driverName(provider.driver);
    const own = provider.displayName?.trim();
    const name = own && own !== base ? `${base} · ${own}` : base;
    const described = describeConnectionExit(stored, input.network);
    rows.push({
      instanceId: provider.instanceId,
      driver: provider.driver,
      name,
      value: normalizeConnectionExit(stored),
      valueLabel: described.label,
      state: described.state,
    });
  }
  return rows.toSorted((a, b) => {
    if (a.driver !== b.driver) return String(a.driver).localeCompare(String(b.driver));
    const aDefault = a.instanceId === defaultInstanceIdForDriver(a.driver);
    const bDefault = b.instanceId === defaultInstanceIdForDriver(b.driver);
    if (aDefault !== bDefault) return aDefault ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/** The default connection of a driver on a computer (what bots and subscriptions use there). */
export function defaultConnectionRow(
  rows: ReadonlyArray<ConnectionExitRow>,
  driver: string,
): ConnectionExitRow | null {
  return rows.find((row) => row.driver === driver && row.instanceId === (driver as string)) ?? null;
}

/** The stored envelope of a connection, or the one the legacy settings imply. */
function baseConfigFor(
  settings: Pick<ServerSettings, "providers" | "providerInstances">,
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
): ProviderInstanceConfig {
  const explicit = settings.providerInstances?.[instanceId];
  if (explicit) return explicit;
  const legacy = (settings.providers as Record<string, { enabled?: boolean } | undefined>)[driver];
  return {
    driver,
    enabled: legacy?.enabled ?? true,
    ...(legacy ? { config: legacy } : {}),
  };
}

/**
 * The settings patch that puts one connection on `value` (Automatic drops
 * the field). Same shape the v1 Settings → Connections writes.
 */
export function connectionExitPatch(input: {
  readonly settings: Pick<ServerSettings, "providers" | "providerInstances">;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly value: string;
}) {
  const instance = baseConfigFor(input.settings, input.instanceId, input.driver);
  const { networkExitId: _drop, ...rest } = instance;
  const next = normalizeConnectionExit(input.value);
  const nextInstance: ProviderInstanceConfig =
    next === CONNECTION_AUTOMATIC ? rest : { ...rest, networkExitId: next };
  return buildProviderInstanceUpdatePatch({
    settings: input.settings,
    instanceId: input.instanceId,
    instance: nextInstance,
    driver: input.driver,
    isDefault: input.instanceId === defaultInstanceIdForDriver(input.driver),
  });
}

/**
 * Did the computer keep it? Uno Work before 0.0.207 drops the field it
 * doesn't know; the saved settings it answers with tell.
 */
export function connectionExitKept(
  saved: Pick<ServerSettings, "providerInstances"> | undefined,
  instanceId: ProviderInstanceId,
  value: string,
): boolean {
  if (!saved) return true;
  const next = normalizeConnectionExit(value);
  if (next === CONNECTION_AUTOMATIC) return true;
  return saved.providerInstances?.[instanceId]?.networkExitId === next;
}

/**
 * The quiet "via …" of a subscription row: its own exit, or on Automatic the
 * exit the computer is on now. null — nothing worth saying (the computer's
 * own way out, or not known).
 */
export function connectionViaWords(
  row: Pick<ConnectionExitRow, "state" | "valueLabel"> | null,
  network: NetworkState | null,
): string | null {
  if (!row) return null;
  if (row.state === "missing") return "exit removed";
  if (row.state !== "automatic") return `via ${row.valueLabel}`;
  if (!network?.available || !network.enabled || !network.exitId) return null;
  const exit = network.exits.find((entry) => entry.id === network.exitId);
  return exit ? `via ${exitName(exit)}` : null;
}

/** "Changes" count for the "Who uses what" header. */
export function connectionOverrides(rows: ReadonlyArray<ConnectionExitRow>): number {
  return rows.filter((row) => row.value !== CONNECTION_AUTOMATIC).length;
}

function harnessOfModel(model: string | undefined): BotHarnessKind | null {
  const slug = model?.trim().toLowerCase() ?? "";
  if (!slug) return null;
  if (/^(?:openai\/)?(?:gpt|o\d|codex)/.test(slug)) return "codex";
  if (
    /^(?:google\/|antigravity\/)?(?:gemini|antigravity)|carbon|hydrogen|orchestrator|\bneon\b/.test(
      slug,
    )
  ) {
    return "gemini";
  }
  if (/claude|anthropic/.test(slug)) return "claude";
  return null;
}

/**
 * The harnesses a bot's work goes to on a computer: Claude always (the
 * service's default), plus any its rules name or imply by model.
 */
export function botHarnesses(
  rules:
    | ReadonlyArray<{
        readonly harness?: BotHarnessKind | undefined;
        readonly model?: string | undefined;
      }>
    | undefined,
): ReadonlyArray<BotHarnessKind> {
  const out: BotHarnessKind[] = ["claude"];
  for (const rule of rules ?? []) {
    const harness = rule.harness ?? harnessOfModel(rule.model);
    if (harness && !out.includes(harness)) out.push(harness);
  }
  return out;
}

/** Which AI connection a bot uses for one harness on its computer, and what else it could use. */
export interface BotConnectionChoice {
  readonly harness: BotHarnessKind;
  /** The connections of that harness on the computer (default first). */
  readonly candidates: ReadonlyArray<ConnectionExitRow>;
  /** The one the bot uses there; null — its own one is gone, or none is signed in. */
  readonly selected: ConnectionExitRow | null;
  /** The bot names a connection the computer no longer has. */
  readonly missing: boolean;
  /** A pick has somewhere to live: a rule on this harness, or no rules yet (Claude). */
  readonly pickable: boolean;
}

/**
 * Per harness the bot works with, the connection it runs on: its own
 * (`connection` on its rules) when that is still on the computer, else the
 * default connection of the harness there.
 */
export function botConnectionChoices(
  rules: ReadonlyArray<BotRoutingRule> | undefined,
  rows: ReadonlyArray<ConnectionExitRow>,
): ReadonlyArray<BotConnectionChoice> {
  const { connections } = parseBotRouting(rules);
  const list = rules ?? [];
  return botHarnesses(list).flatMap((harness) => {
    const driver = driverOfHarness(harness);
    const candidates = rows.filter((row) => row.driver === driver);
    if (candidates.length === 0) return [];
    const own = connections[harness];
    const ownRow = own ? (candidates.find((row) => row.instanceId === own) ?? null) : null;
    const selected = own ? ownRow : defaultConnectionRow(rows, driver);
    const pickable =
      list.length === 0 ? harness === "claude" : list.some((rule) => ruleHarness(rule) === harness);
    return [
      { harness, candidates, selected, missing: own !== undefined && ownRow === null, pickable },
    ];
  });
}

/** What a bot stores for a picked connection: nothing for the harness's default one. */
export function botConnectionValue(
  row: Pick<ConnectionExitRow, "instanceId" | "driver">,
): string | null {
  return row.instanceId === (row.driver as string) ? null : row.instanceId;
}
