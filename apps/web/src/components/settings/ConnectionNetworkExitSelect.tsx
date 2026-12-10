/**
 * Per-connection Network exit selector.
 *
 * Lets any provider connection (account, API key, Bedrock, Vertex, custom
 * harness) inherit the computer's active Network exit, go direct, or pin a
 * specific proxy / WireGuard / AmneziaWG / Uno exit configured on that
 * computer. Pinned exits fail closed on the daemon if they disconnect.
 */
import {
  PROVIDER_NETWORK_EXIT_DIRECT,
  PROVIDER_NETWORK_EXIT_INHERIT,
  type EnvironmentId,
  type NetworkExit,
  type NetworkState,
} from "@t3tools/contracts";
import { useQuery } from "@tanstack/react-query";
import { GlobeIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";

import { currentExit, flagOf, getNetwork, NETWORK_UNAVAILABLE } from "../../lib/networkApi";
import { cn } from "../../lib/utils";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function normalizeNetworkExitSelection(value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed || trimmed === PROVIDER_NETWORK_EXIT_INHERIT) {
    return PROVIDER_NETWORK_EXIT_INHERIT;
  }
  return trimmed;
}

export function formatExitOptionLabel(exit: NetworkExit): string {
  const flag = flagOf(exit.country);
  const kind =
    exit.kind === "proxy"
      ? "Proxy"
      : exit.kind === "computer"
        ? "Computer"
        : exit.kind === "config"
          ? "Tunnel"
          : exit.kind === "server"
            ? "Server"
            : "Uno";
  return `${flag ? `${flag} ` : ""}${exit.label} · ${kind}`;
}

export function describeNetworkExit(
  networkExitId: string | undefined,
  network: NetworkState | undefined,
): {
  readonly label: string;
  readonly status: "inherit" | "direct" | "pinned" | "missing";
} {
  const normalized = normalizeNetworkExitSelection(networkExitId);
  if (normalized === PROVIDER_NETWORK_EXIT_INHERIT) {
    const active = network && network.enabled ? currentExit(network) : null;
    return {
      label: active ? `Computer (${active.label})` : "Same as computer",
      status: "inherit",
    };
  }
  if (normalized === PROVIDER_NETWORK_EXIT_DIRECT) {
    return { label: "Direct", status: "direct" };
  }
  const match = network?.exits.find((exit) => exit.id === normalized);
  if (match) {
    const flag = flagOf(match.country);
    return {
      label: `${flag ? `${flag} ` : ""}${match.label}`,
      status: "pinned",
    };
  }
  if (network && network.available) {
    return { label: `Missing exit (${normalized})`, status: "missing" };
  }
  return { label: normalized, status: "pinned" };
}

export function useEnvironmentNetwork(environmentId: EnvironmentId | undefined) {
  return useQuery({
    queryKey: ["network", environmentId],
    queryFn: () =>
      environmentId ? getNetwork({ environmentId }) : Promise.resolve(NETWORK_UNAVAILABLE),
    enabled: Boolean(environmentId),
    staleTime: 15_000,
    retry: false,
  });
}

export function ConnectionNetworkExitSelect({
  environmentId,
  value,
  onChange,
  disabled,
  compact = false,
  id,
  ariaLabel = "Network exit",
  className,
}: {
  readonly environmentId: EnvironmentId;
  readonly value: string | undefined;
  readonly onChange: (next: string | undefined) => void;
  readonly disabled?: boolean;
  readonly compact?: boolean;
  readonly id?: string;
  readonly ariaLabel?: string;
  readonly className?: string;
}) {
  const { data: network } = useEnvironmentNetwork(environmentId);
  const selected = normalizeNetworkExitSelection(value);
  const exits = network?.exits ?? [];
  const summary = describeNetworkExit(selected, network);
  const missingPinned =
    selected !== PROVIDER_NETWORK_EXIT_INHERIT &&
    selected !== PROVIDER_NETWORK_EXIT_DIRECT &&
    !exits.some((exit) => exit.id === selected);

  const handleChange = (nextValue: string | null) => {
    if (!nextValue || nextValue === PROVIDER_NETWORK_EXIT_INHERIT) {
      onChange(undefined);
      return;
    }
    onChange(nextValue);
  };

  return (
    <div className={cn("grid gap-1.5", className)}>
      {compact ? null : (
        <span className="text-xs font-medium text-foreground">Network exit (proxy / tunnel)</span>
      )}
      <Select value={selected} onValueChange={handleChange} disabled={disabled}>
        <SelectTrigger
          id={id}
          size={compact ? "xs" : "sm"}
          aria-label={ariaLabel}
          className={cn(
            compact ? "w-44 max-w-full" : "w-full",
            summary.status === "missing" &&
              "border-amber-500/60 text-amber-700 dark:text-amber-400",
          )}
          data-testid="connection-network-exit-select"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
            {summary.status === "missing" ? (
              <ShieldAlertIcon className="size-3.5 shrink-0 text-amber-500" aria-hidden />
            ) : summary.status === "pinned" ? (
              <ShieldCheckIcon className="size-3.5 shrink-0 text-emerald-500" aria-hidden />
            ) : (
              <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <SelectValue>{summary.label}</SelectValue>
          </span>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          <SelectItem value={PROVIDER_NETWORK_EXIT_INHERIT}>
            Same as computer
            {network?.enabled && currentExit(network)
              ? ` (${currentExit(network)!.label})`
              : " (Direct)"}
          </SelectItem>
          <SelectItem value={PROVIDER_NETWORK_EXIT_DIRECT}>
            Direct (bypass computer exit)
          </SelectItem>
          {exits.map((exit) => (
            <SelectItem key={exit.id} value={exit.id}>
              {formatExitOptionLabel(exit)}
            </SelectItem>
          ))}
          {missingPinned ? (
            <SelectItem value={selected}>
              Missing exit ({selected}) · blocked (fail-closed)
            </SelectItem>
          ) : null}
        </SelectPopup>
      </Select>
      {compact ? null : (
        <span className="text-[11px] text-muted-foreground">
          {summary.status === "missing"
            ? "This exit is no longer configured on this computer. Requests stay blocked (fail-closed) until you pick another exit."
            : summary.status === "pinned"
              ? "Traffic and sign-in go only through this exit. If it disconnects, requests fail closed instead of leaking your IP."
              : summary.status === "direct"
                ? "Bypasses this computer's active proxy or tunnel for this connection."
                : exits.length === 0
                  ? "Uses this computer's Network setting. Add proxies or tunnels in Settings → Network to pin a dedicated exit per connection."
                  : "Uses this computer's active Network setting."}
        </span>
      )}
    </div>
  );
}
