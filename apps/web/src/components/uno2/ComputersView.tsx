/**
 * Unified Computers / Hands screen (CONTRACTS.md §3):
 * - Single list of all connected hands: Mac, external VPS, cloud VMs, devices
 * - Status indicators: `online` / `idle` / `offline`
 * - Protocol compatibility badge (`hand_protocol_v1`) with client-version
 *   decoupling (warns ONLY when `hand_protocol` is genuinely incompatible!)
 * - 1-command connect dialog (`uno connect` / `curl ... | sh`)
 *
 * Strictly zero colored side stripes.
 *
 * @module components/uno2/ComputersView
 */
import { useNavigate } from "@tanstack/react-router";
import {
  CloudIcon,
  CopyIcon,
  CpuIcon,
  LaptopIcon,
  PlusIcon,
  ServerIcon,
  SettingsIcon,
  ShieldCheckIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useMemo, useState } from "react";

import { APP_VERSION } from "../../branding";
import { cn } from "../../lib/utils";
import { evaluateHandProtocolCompatibility, HAND_PROTOCOL_V1 } from "../../uno2/handProtocol";
import { summarizeComputersForSidebar } from "../../uno2/sidebar2.logic";
import type { ComputerHandKind, ComputerHandStatus, ConnectedComputer } from "../../uno2/types";
import { useConnectedComputers, useThinHandsStore } from "../../uno2/useUno2Data";
import { SidebarShowButton } from "../sidebar/SidebarShowButton";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { ConnectComputerDialog } from "./ConnectComputerDialog";

const STATUS_META: Readonly<
  Record<
    ComputerHandStatus,
    {
      readonly label: string;
      readonly dotClass: string;
      readonly badgeVariant: "success" | "warning" | "secondary";
    }
  >
> = {
  online: { label: "online", dotClass: "bg-success", badgeVariant: "success" },
  idle: { label: "idle", dotClass: "bg-warning", badgeVariant: "warning" },
  offline: { label: "offline", dotClass: "bg-muted-foreground/45", badgeVariant: "secondary" },
};

const KIND_LABEL: Readonly<Record<ComputerHandKind, string>> = {
  mac: "Mac / Ноутбук",
  vps: "Внешний VPS",
  cloud_vm: "Облачная ВМ",
  device: "Устройство",
};

function HandIcon({ kind }: { readonly kind: ComputerHandKind }) {
  if (kind === "mac") return <LaptopIcon className="size-4" />;
  if (kind === "cloud_vm") return <CloudIcon className="size-4" />;
  if (kind === "vps") return <ServerIcon className="size-4" />;
  return <CpuIcon className="size-4" />;
}

function ComputerHandCard(props: {
  readonly computer: ConnectedComputer;
  readonly onRemove?: () => void;
}) {
  const statusMeta = STATUS_META[props.computer.status];
  const compat = evaluateHandProtocolCompatibility({
    handProtocol: props.computer.protocol,
    serverVersion: props.computer.serverVersion,
    clientVersion: APP_VERSION,
    cloudBotMode: true,
  });

  const copyTarget = async () => {
    const target = `computer:${props.computer.id}`;
    try {
      await navigator.clipboard.writeText(target);
      toastManager.add({
        type: "success",
        title: `Скопировано: ${target}`,
      });
    } catch {
      toastManager.add({ type: "info", title: target });
    }
  };

  return (
    <div
      data-testid={`computer-hand-${props.computer.id}`}
      className={cn(
        "flex flex-col gap-3 rounded-2xl border bg-card p-4",
        compat.requiresUpdate ? "border-warning/60" : "border-border",
      )}
    >
      <div className="flex flex-wrap items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-border bg-background text-foreground">
          <HandIcon kind={props.computer.kind} />
        </span>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn("size-2 shrink-0 rounded-full", statusMeta.dotClass)} />
            <h3 className="text-sm font-semibold text-foreground">{props.computer.name}</h3>
            <Badge variant={statusMeta.badgeVariant} size="sm">
              {statusMeta.label}
            </Badge>
            <Badge variant="outline" size="sm">
              {KIND_LABEL[props.computer.kind]}
            </Badge>
            <Badge
              variant={compat.compatible ? "info" : "warning"}
              size="sm"
              data-testid={`computer-protocol-${props.computer.id}`}
            >
              {compat.badgeLabel}
            </Badge>
            {props.computer.isHarnessHost ? (
              <Badge variant="secondary" size="sm">
                <ShieldCheckIcon className="size-3" />
                Харнесс-узел
              </Badge>
            ) : null}
          </div>

          <p className="text-xs text-muted-foreground">{props.computer.detail}</p>

          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <span className="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              computer:{props.computer.id}
            </span>
            {props.computer.capabilities.map((cap) => (
              <span
                key={cap}
                className="rounded border border-border/80 bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground"
              >
                {cap}
              </span>
            ))}
            {props.computer.serverVersion ? (
              <span className="text-[11px] text-muted-foreground">
                · демон {props.computer.serverVersion} (обновление не требуется)
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            size="xs"
            variant="outline"
            onClick={() => void copyTarget()}
            title="Скопировать target для ComputeHandRequest"
          >
            <CopyIcon className="size-3.5" />
            Target
          </Button>
          {props.onRemove ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`Отключить ${props.computer.name}`}
              onClick={props.onRemove}
            >
              <Trash2Icon className="size-3.5 text-muted-foreground" />
            </Button>
          ) : null}
        </div>
      </div>

      {compat.requiresUpdate && compat.warning ? (
        <div className="flex items-center gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground">
          <TriangleAlertIcon className="size-4 shrink-0 text-warning" />
          <span>{compat.warning}</span>
        </div>
      ) : null}
    </div>
  );
}

export function ComputersView() {
  const navigate = useNavigate();
  const computers = useConnectedComputers();
  const removeHand = useThinHandsStore((state) => state.removeHand);
  const [connectOpen, setConnectOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"all" | ComputerHandStatus>("all");

  const summary = useMemo(() => summarizeComputersForSidebar(computers), [computers]);
  const visible = useMemo(
    () =>
      statusFilter === "all"
        ? summary.ordered
        : summary.ordered.filter((item) => item.status === statusFilter),
    [statusFilter, summary.ordered],
  );

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden bg-background text-foreground">
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto"
        data-testid="computers-view"
      >
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <SidebarShowButton />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base font-semibold">Компьютеры — подключённые руки</h1>
                <Badge variant="success" size="sm">
                  {summary.online} online
                </Badge>
                {summary.idle > 0 ? (
                  <Badge variant="warning" size="sm">
                    {summary.idle} idle
                  </Badge>
                ) : null}
                <Badge variant="info" size="sm">
                  {HAND_PROTOCOL_V1}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                Mac, внешние VPS и облачные ВМ в одном списке. Клиент ({APP_VERSION}) обновляется
                независимо от серверов — предупреждения только при несовместимости протокола.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void navigate({ to: "/settings/workspace" })}
            >
              <SettingsIcon className="size-4" />
              Настройки машин
            </Button>
            <Button
              size="sm"
              onClick={() => setConnectOpen(true)}
              data-testid="open-connect-computer-btn"
            >
              <PlusIcon className="size-4" />
              Подключить компьютер (1 команда)
            </Button>
          </div>
        </header>

        <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-4 py-5 sm:px-6">
          {/* Status filter pills */}
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: "all", label: `Все (${summary.total})` },
                { id: "online", label: `Online (${summary.online})` },
                { id: "idle", label: `Idle (${summary.idle})` },
                { id: "offline", label: `Offline (${summary.offline})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={cn(
                  "cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                  statusFilter === tab.id
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-3">
            {visible.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-border bg-card/40 p-8 text-center">
                <p className="text-sm font-medium">Нет компьютеров с выбранным статусом</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Подключите Mac или любой внешний VPS одной командой — без настройки веб-клиента на
                  сервере.
                </p>
                <Button size="sm" className="mt-4" onClick={() => setConnectOpen(true)}>
                  Подключить компьютер (1 команда)
                </Button>
              </div>
            ) : (
              visible.map((computer) => (
                <ComputerHandCard
                  key={computer.id}
                  computer={computer}
                  {...(computer.source === "thin-connect"
                    ? {
                        onRemove: () => {
                          removeHand(computer.id);
                          toastManager.add({
                            type: "info",
                            title: `Узел «${computer.name}» отключён`,
                          });
                        },
                      }
                    : {})}
                />
              ))
            )}
          </div>
        </div>
      </div>

      <ConnectComputerDialog open={connectOpen} onOpenChange={setConnectOpen} />
    </SidebarInset>
  );
}
