/**
 * Per-connection Network exit selector.
 *
 * Lets any provider connection (account, API key, Bedrock, Vertex, custom
 * harness) inherit the computer's active Network exit, go direct, pin one of
 * the addresses from the person's Uno account (Uno addresses, cloud computers,
 * servers, WireGuard configs), or pick / add a dedicated HTTP/HTTPS/SOCKS5
 * proxy right here — without changing the computer's global Network switch.
 * Pinned exits fail closed on the daemon if they disconnect.
 */
import {
  PROVIDER_NETWORK_EXIT_DIRECT,
  PROVIDER_NETWORK_EXIT_INHERIT,
  type EnvironmentId,
  type NetworkAddressType,
  type NetworkExit,
  type NetworkProxyInput,
  type NetworkState,
} from "@t3tools/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloudIcon,
  GlobeIcon,
  KeyRoundIcon,
  LaptopIcon,
  PlusIcon,
  ServerIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  Trash2Icon,
  WaypointsIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  ADDRESS_TYPE_LABEL,
  NETWORK_KEY,
  NETWORK_UNAVAILABLE,
  PROTOCOL_LABEL,
  currentExit,
  flagOf,
  getNetwork,
  networkErrorMessage,
  setNetwork,
} from "../../lib/networkApi";
import { cn } from "../../lib/utils";
import { ProxyForm } from "../sidebar/SidebarDNetworkProxy";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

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

export interface PartitionedNetworkExits {
  /** Uno account addresses (Uno countries, cloud computers, servers). */
  readonly accountAddresses: ReadonlyArray<NetworkExit>;
  /** Imported WireGuard / AmneziaWG tunnel configs on this computer. */
  readonly tunnels: ReadonlyArray<NetworkExit>;
  /** Saved HTTP / HTTPS / SOCKS5 proxies on this computer. */
  readonly proxies: ReadonlyArray<NetworkExit>;
}

/** Group exits clearly: Uno account addresses vs imported tunnels vs custom proxies. */
export function partitionNetworkExits(exits: ReadonlyArray<NetworkExit>): PartitionedNetworkExits {
  const accountAddresses: NetworkExit[] = [];
  const tunnels: NetworkExit[] = [];
  const proxies: NetworkExit[] = [];
  for (const exit of exits) {
    if (exit.kind === "proxy") {
      proxies.push(exit);
    } else if (exit.kind === "config") {
      tunnels.push(exit);
    } else {
      accountAddresses.push(exit);
    }
  }
  return { accountAddresses, tunnels, proxies };
}

/** Identify the newly created proxy exit returned by `POST /api/manager/network { addProxy }`. */
export function findAddedProxyExitId(
  previousExits: ReadonlyArray<NetworkExit>,
  nextExits: ReadonlyArray<NetworkExit>,
): string | null {
  const previousIds = new Set(previousExits.map((exit) => exit.id));
  const added = nextExits.find((exit) => exit.kind === "proxy" && !previousIds.has(exit.id));
  return added?.id ?? null;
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
    queryKey: [...NETWORK_KEY, environmentId ?? ""],
    queryFn: () =>
      environmentId ? getNetwork({ environmentId }) : Promise.resolve(NETWORK_UNAVAILABLE),
    enabled: Boolean(environmentId),
    staleTime: 15_000,
    retry: false,
  });
}

const ROW =
  "flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

const ADDRESS_BADGE: Record<NetworkAddressType, string> = {
  clean: "bg-success/10 text-success-foreground",
  datacenter: "bg-muted text-muted-foreground",
  unknown: "bg-muted text-muted-foreground",
};

function SectionTitle(props: { children: ReactNode; first?: boolean }) {
  return (
    <div
      className={cn(
        "px-2 pb-1 text-[11px] font-medium text-muted-foreground",
        props.first ? "pt-1" : "pt-2.5",
      )}
    >
      {props.children}
    </div>
  );
}

function ExitRowIcon(props: { exit: NetworkExit }) {
  const { exit } = props;
  if (exit.kind === "uno") {
    return <span className="text-sm leading-none">{flagOf(exit.country) || "🌐"}</span>;
  }
  if (exit.kind === "computer") return <CloudIcon className="size-3.5" />;
  if (exit.kind === "server") return <ServerIcon className="size-3.5" />;
  if (exit.kind === "config") return <KeyRoundIcon className="size-3.5" />;
  return <WaypointsIcon className="size-3.5" />;
}

function exitSubtitle(exit: NetworkExit): string {
  if (exit.kind === "proxy") {
    if (!exit.online) return "Doesn't answer";
    if (exit.address) return `${flagOf(exit.country)} ${exit.address}`.trim();
    return "Not checked yet";
  }
  if (exit.note) return exit.note;
  if (!exit.online) return "Offline";
  if (exit.kind === "uno") {
    return [exit.city, exit.address].filter(Boolean).join(" · ") || "Uno address";
  }
  const ownProtocol = exit.kind === "config" ? (exit.protocols[0] ?? null) : null;
  const parts = [
    `${flagOf(exit.country)} ${exit.address ?? ""}`.trim(),
    ownProtocol ? PROTOCOL_LABEL[ownProtocol] : null,
  ].filter(Boolean);
  if (parts.length > 0) return parts.join(" · ");
  return exit.kind === "computer"
    ? "Your Uno computer"
    : exit.kind === "server"
      ? "Your server"
      : "WireGuard tunnel";
}

function ExitOptionRow(props: {
  exit: NetworkExit;
  selected: boolean;
  removing?: boolean;
  onSelect: () => void;
  onRemove?: () => void;
}) {
  const { exit, selected } = props;
  const isProxy = exit.kind === "proxy";
  const sub = exitSubtitle(exit);
  const button = (
    <button
      type="button"
      disabled={!isProxy && !exit.online}
      onClick={props.onSelect}
      aria-pressed={selected}
      data-testid={`connection-network-exit-option-${exit.id}`}
      className={cn(ROW, selected ? "bg-accent" : "hover:bg-accent/70")}
    >
      <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
        <ExitRowIcon exit={exit} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-xs font-medium text-foreground">{exit.label}</span>
          {!isProxy && exit.addressType !== "unknown" ? (
            <span
              className={cn(
                "shrink-0 rounded px-1 py-px text-[10px] font-medium",
                ADDRESS_BADGE[exit.addressType],
              )}
            >
              {ADDRESS_TYPE_LABEL[exit.addressType]}
            </span>
          ) : null}
        </span>
        <span
          className={cn(
            "block truncate text-[11px] text-muted-foreground",
            (isProxy || exit.address) && exit.online && !exit.note && "font-mono",
          )}
        >
          {sub}
        </span>
      </span>
      {exit.latencyMs !== null && exit.online ? (
        <span className="shrink-0 text-[10.5px] text-muted-foreground tabular-nums">
          {exit.latencyMs} ms
        </span>
      ) : null}
      <CheckIcon
        className={cn("size-3.5 shrink-0 text-primary", selected ? "opacity-100" : "opacity-0")}
      />
    </button>
  );

  if (!props.onRemove) return button;
  return (
    <div className="flex items-center gap-0.5">
      <div className="min-w-0 flex-1">{button}</div>
      <button
        type="button"
        disabled={props.removing}
        onClick={props.onRemove}
        aria-label={`Remove ${exit.label}`}
        data-testid={`connection-network-exit-remove-${exit.id}`}
        className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground outline-hidden hover:bg-accent hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <Trash2Icon className="size-3" />
      </button>
    </div>
  );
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
  const queryClient = useQueryClient();
  const { data: network } = useEnvironmentNetwork(environmentId);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"list" | "add-proxy">("list");
  const [proxyError, setProxyError] = useState<string | null>(null);

  const selected = normalizeNetworkExitSelection(value);
  const exits = network?.exits ?? [];
  const { accountAddresses, tunnels, proxies } = partitionNetworkExits(exits);
  const activeComputerExit = network && network.enabled ? currentExit(network) : null;
  const summary = describeNetworkExit(selected, network);
  const missingPinned =
    selected !== PROVIDER_NETWORK_EXIT_INHERIT &&
    selected !== PROVIDER_NETWORK_EXIT_DIRECT &&
    !exits.some((exit) => exit.id === selected);

  const networkQueryKey = [...NETWORK_KEY, environmentId];

  const addProxyMutation = useMutation({
    mutationFn: async (proxy: NetworkProxyInput) => {
      const before = exits;
      const nextState = await setNetwork({
        environmentId,
        addProxy: { proxy, activate: false },
      });
      return { nextState, addedId: findAddedProxyExitId(before, nextState.exits) };
    },
    onSuccess: ({ nextState, addedId }) => {
      queryClient.setQueryData<NetworkState>(networkQueryKey, nextState);
      setProxyError(null);
      if (addedId) {
        onChange(addedId);
      }
      setView("list");
      setOpen(false);
    },
    onError: (error) => {
      setProxyError(networkErrorMessage(error));
    },
  });

  const removeProxyMutation = useMutation({
    mutationFn: (removeExitId: string) => setNetwork({ environmentId, removeExitId }),
    onSuccess: (nextState, removedId) => {
      queryClient.setQueryData<NetworkState>(networkQueryKey, nextState);
      if (selected === removedId) {
        onChange(undefined);
      }
    },
  });

  const pick = (nextValue: string) => {
    if (nextValue === PROVIDER_NETWORK_EXIT_INHERIT) {
      onChange(undefined);
    } else {
      onChange(nextValue);
    }
    setOpen(false);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setView("list");
      setProxyError(null);
    }
  };

  const computerExitSubtitle = activeComputerExit
    ? `Follows computer Network · ${flagOf(activeComputerExit.country) ? `${flagOf(activeComputerExit.country)} ` : ""}${activeComputerExit.label}`
    : "Follows computer Network (currently Direct)";

  return (
    <div className={cn("grid gap-1.5", className)}>
      {compact ? null : (
        <span className="text-xs font-medium text-foreground">Network exit (proxy / tunnel)</span>
      )}
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger
          render={
            <button
              id={id}
              type="button"
              disabled={disabled}
              aria-label={ariaLabel}
              data-testid="connection-network-exit-select"
              className={cn(
                "inline-flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-input bg-background text-left text-xs text-foreground shadow-xs/5 outline-hidden transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
                compact ? "h-7 w-44 max-w-full px-2" : "h-8 w-full px-2.5",
                summary.status === "missing" &&
                  "border-amber-500/60 text-amber-700 dark:text-amber-400",
              )}
            />
          }
        >
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
            {summary.status === "missing" ? (
              <ShieldAlertIcon className="size-3.5 shrink-0 text-amber-500" aria-hidden />
            ) : summary.status === "pinned" ? (
              <ShieldCheckIcon className="size-3.5 shrink-0 text-emerald-500" aria-hidden />
            ) : (
              <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <span className="truncate">{summary.label}</span>
          </span>
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        </PopoverTrigger>

        <PopoverPopup
          side="bottom"
          align={compact ? "end" : "start"}
          className="w-[min(22rem,calc(100vw-1.5rem))] p-0 [--viewport-inline-padding:0px]"
          data-testid="connection-network-exit-popover"
        >
          {view === "add-proxy" ? (
            <div className="flex flex-col pb-2.5" data-testid="connection-network-add-proxy-view">
              <div className="flex items-center gap-1 px-1.5 py-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setView("list");
                    setProxyError(null);
                  }}
                  aria-label="Back"
                  data-testid="connection-network-proxy-back"
                  className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground outline-hidden hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ChevronLeftIcon className="size-4" />
                </button>
                <span className="text-sm font-semibold text-foreground">Add your proxy</span>
              </div>
              <div className="border-t border-border">
                <ProxyForm
                  environmentId={environmentId}
                  saved={null}
                  active={false}
                  busy={addProxyMutation.isPending}
                  error={proxyError}
                  showLabel
                  submitLabel="Add & use"
                  description="Only this connection goes through this proxy. Your computer's Network setting stays unchanged."
                  onUse={(proxy) => addProxyMutation.mutate(proxy)}
                />
              </div>
            </div>
          ) : (
            <div className="max-h-[26rem] overflow-y-auto px-1.5 py-1.5">
              {missingPinned ? (
                <div className="mx-1 mb-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-snug text-amber-800 dark:text-amber-300">
                  Exit <code className="font-mono">{selected}</code> is no longer configured on this
                  computer. Requests stay blocked (fail-closed) until you pick another exit.
                </div>
              ) : null}

              <SectionTitle first>Default</SectionTitle>
              <button
                type="button"
                onClick={() => pick(PROVIDER_NETWORK_EXIT_INHERIT)}
                aria-pressed={selected === PROVIDER_NETWORK_EXIT_INHERIT}
                data-testid="connection-network-exit-option-inherit"
                className={cn(
                  ROW,
                  selected === PROVIDER_NETWORK_EXIT_INHERIT ? "bg-accent" : "hover:bg-accent/70",
                )}
              >
                <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                  <LaptopIcon className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-medium text-foreground">
                    Same as computer
                  </span>
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {computerExitSubtitle}
                  </span>
                </span>
                <CheckIcon
                  className={cn(
                    "size-3.5 shrink-0 text-primary",
                    selected === PROVIDER_NETWORK_EXIT_INHERIT ? "opacity-100" : "opacity-0",
                  )}
                />
              </button>
              <button
                type="button"
                onClick={() => pick(PROVIDER_NETWORK_EXIT_DIRECT)}
                aria-pressed={selected === PROVIDER_NETWORK_EXIT_DIRECT}
                data-testid="connection-network-exit-option-direct"
                className={cn(
                  ROW,
                  selected === PROVIDER_NETWORK_EXIT_DIRECT ? "bg-accent" : "hover:bg-accent/70",
                )}
              >
                <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                  <GlobeIcon className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-medium text-foreground">
                    Direct (own IP)
                  </span>
                  <span className="block truncate text-[11px] text-muted-foreground">
                    Bypass this computer&apos;s Network exit
                  </span>
                </span>
                <CheckIcon
                  className={cn(
                    "size-3.5 shrink-0 text-primary",
                    selected === PROVIDER_NETWORK_EXIT_DIRECT ? "opacity-100" : "opacity-0",
                  )}
                />
              </button>

              <div className="my-1.5 border-t border-border/70" />
              <SectionTitle first>From your Uno account</SectionTitle>
              {accountAddresses.length > 0 ? (
                accountAddresses.map((exit) => (
                  <ExitOptionRow
                    key={exit.id}
                    exit={exit}
                    selected={selected === exit.id}
                    onSelect={() => pick(exit.id)}
                  />
                ))
              ) : (
                <p className="px-2 py-1 text-[11px] text-muted-foreground">
                  No Uno account addresses available on this computer yet.
                </p>
              )}

              {tunnels.length > 0 ? (
                <>
                  <div className="my-1.5 border-t border-border/70" />
                  <SectionTitle first>Imported WireGuard configs</SectionTitle>
                  {tunnels.map((exit) => (
                    <ExitOptionRow
                      key={exit.id}
                      exit={exit}
                      selected={selected === exit.id}
                      onSelect={() => pick(exit.id)}
                    />
                  ))}
                </>
              ) : null}

              <div className="my-1.5 border-t border-border/70" />
              <SectionTitle first>Your proxies</SectionTitle>
              {proxies.map((exit) => (
                <ExitOptionRow
                  key={exit.id}
                  exit={exit}
                  selected={selected === exit.id}
                  removing={removeProxyMutation.isPending}
                  onSelect={() => pick(exit.id)}
                  {...(exit.removable
                    ? { onRemove: () => removeProxyMutation.mutate(exit.id) }
                    : {})}
                />
              ))}
              {network?.available !== false ? (
                <button
                  type="button"
                  onClick={() => {
                    setProxyError(null);
                    setView("add-proxy");
                  }}
                  data-testid="connection-network-add-proxy"
                  className={cn(ROW, "hover:bg-accent/70")}
                >
                  <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                    <PlusIcon className="size-3.5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-foreground">
                      Add your proxy
                    </span>
                    <span className="block truncate text-[11px] text-muted-foreground">
                      HTTP, HTTPS or SOCKS5
                    </span>
                  </span>
                  <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                </button>
              ) : null}
            </div>
          )}
        </PopoverPopup>
      </Popover>
      {compact ? null : (
        <span className="text-[11px] text-muted-foreground">
          {summary.status === "missing"
            ? "This exit is no longer configured on this computer. Requests stay blocked (fail-closed) until you pick another exit."
            : summary.status === "pinned"
              ? "Traffic and sign-in go only through this exit. If it disconnects, requests fail closed instead of leaking your IP."
              : summary.status === "direct"
                ? "Bypasses this computer's active proxy or tunnel for this connection."
                : "Uses this computer's Network exit. Pick a Uno account address or add your own proxy to isolate this connection."}
        </span>
      )}
    </div>
  );
}
