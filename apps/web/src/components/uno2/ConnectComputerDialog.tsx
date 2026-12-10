/**
 * Dialog: "Подключить любой компьютер / VPS одной командой" (CONTRACTS.md §3).
 *
 * Generates the exact 1-line `uno connect` / `curl ... | sh` command using
 * `hand_protocol_v1` and highlights that the connected hand does NOT need to
 * match the web/desktop client release version.
 *
 * @module components/uno2/ConnectComputerDialog
 */
import {
  CheckIcon,
  ClockIcon,
  CopyIcon,
  LaptopIcon,
  RefreshCwIcon,
  ServerIcon,
  ShieldCheckIcon,
  TerminalIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { APP_VERSION } from "../../branding";
import { cn } from "../../lib/utils";
import { buildThinConnectCommand, HAND_PROTOCOL_V1 } from "../../uno2/handProtocol";
import {
  buildLocalPairingTokenPreview,
  requestComputerPairingToken,
  type PairingTokenResult,
} from "../../uno2/pairingTokenClient";
import type { ComputerHandKind } from "../../uno2/types";
import { useThinHandsStore } from "../../uno2/useUno2Data";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";

function formatPairingExpiry(expiresAt: string): string | null {
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function ConnectComputerDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const addHand = useThinHandsStore((state) => state.addHand);
  const [mode, setMode] = useState<"curl" | "cli">("curl");
  const [name, setName] = useState("my-vps-eu");
  const [kind, setKind] = useState<ComputerHandKind>("vps");
  const [harnessHost, setHarnessHost] = useState(false);
  const [copied, setCopied] = useState(false);
  const [loadingToken, setLoadingToken] = useState(false);
  const [pairing, setPairing] = useState<PairingTokenResult>(() =>
    buildLocalPairingTokenPreview({ name: "my-vps-eu", kind: "vps", harness_host: false }),
  );
  const [issuedFor, setIssuedFor] = useState<{
    readonly name: string;
    readonly harnessHost: boolean;
  }>({ name: "my-vps-eu", harnessHost: false });
  const requestSeqRef = useRef(0);

  const issuePairingToken = useCallback(
    async (params: {
      readonly name: string;
      readonly kind: ComputerHandKind;
      readonly harnessHost: boolean;
    }) => {
      const seq = ++requestSeqRef.current;
      setLoadingToken(true);
      try {
        const result = await requestComputerPairingToken({
          name: params.name,
          kind: params.kind,
          harness_host: params.harnessHost,
          hand_protocol: HAND_PROTOCOL_V1,
        });
        if (requestSeqRef.current !== seq) return;
        setPairing(result);
        setIssuedFor({ name: params.name, harnessHost: params.harnessHost });
      } finally {
        if (requestSeqRef.current === seq) {
          setLoadingToken(false);
        }
      }
    },
    [],
  );

  const latestParamsRef = useRef({ name, kind, harnessHost });
  latestParamsRef.current = { name, kind, harnessHost };

  useEffect(() => {
    if (!props.open) return;
    void issuePairingToken(latestParamsRef.current);
  }, [issuePairingToken, props.open]);

  const command = useMemo(() => {
    if (
      pairing.source === "live" &&
      issuedFor.name === name &&
      issuedFor.harnessHost === harnessHost
    ) {
      return mode === "cli" ? pairing.cli_command : pairing.command;
    }
    return buildThinConnectCommand({
      name,
      token: pairing.token,
      mode,
      harnessHost,
    });
  }, [harnessHost, issuedFor, mode, name, pairing]);

  const activeProtocol = pairing.hand_protocol || HAND_PROTOCOL_V1;
  const expiresLabel = useMemo(() => formatPairingExpiry(pairing.expires_at), [pairing.expires_at]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_800);
      toastManager.add({
        type: "success",
        title: "Команда скопирована",
        description: `Запустите на компьютере — подключение пойдёт по ${HAND_PROTOCOL_V1}.`,
      });
    } catch {
      toastManager.add({
        type: "error",
        title: "Не удалось скопировать команду",
      });
    }
  };

  const handleSimulateHandshake = () => {
    const cleanId =
      name
        .trim()
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/g, "-")
        .replaceAll(/^-+|-+$/g, "") || `hand-${Date.now().toString(36)}`;
    addHand({
      id: cleanId,
      name: name.trim() || cleanId,
      kind,
      status: "online",
      protocol: HAND_PROTOCOL_V1,
      serverVersion: "uno-connect 1.0.0",
      detail: harnessHost
        ? "Харнесс-узел (авторизация 1 раз, без локального exec)"
        : `Подключён одной командой · протокол ${HAND_PROTOCOL_V1}`,
      capabilities: harnessHost ? ["harness-host"] : ["exec", "files"],
      isHarnessHost: harnessHost,
      source: "thin-connect",
      lastSeenAt: new Date().toISOString(),
    });
    toastManager.add({
      type: "success",
      title: `Компьютер «${name.trim() || cleanId}» подключён`,
      description: `Протокол ${HAND_PROTOCOL_V1} подтверждён (версия клиента ${APP_VERSION} отвязана).`,
    });
    props.onOpenChange(false);
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-xl" data-testid="connect-computer-dialog">
        <DialogHeader>
          <DialogTitle>Подключить компьютер или VPS одной командой</DialogTitle>
          <DialogDescription>
            Тонкий агент подключает любой Mac, Linux-машину или внешний VPS как руку для Флюидных
            Ботов и приложений по стабильному протоколу {HAND_PROTOCOL_V1}.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 px-6 pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/35 px-3.5 py-2.5 text-xs">
            <div className="flex items-center gap-2">
              <ShieldCheckIcon className="size-4 text-success" />
              <span className="font-medium text-foreground">Протокол: {activeProtocol}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge
                variant={pairing.source === "live" ? "success" : "secondary"}
                size="sm"
                data-testid="pairing-token-source"
              >
                {loadingToken
                  ? "Выдаю токен…"
                  : pairing.source === "live"
                    ? "Токен API выдан"
                    : "Локальный предпросмотр"}
              </Badge>
              <Badge variant="success" size="sm">
                Без привязки к версии клиента ({APP_VERSION})
              </Badge>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium" htmlFor="connect-hand-name">
                Имя компьютера
              </label>
              <Input
                id="connect-hand-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="macbook-pro или vps-hetzner"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium">Тип узла</span>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    { id: "vps", label: "Внешний VPS", icon: ServerIcon },
                    { id: "mac", label: "Mac / Ноутбук", icon: LaptopIcon },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setKind(item.id);
                        setMode(item.id === "mac" ? "cli" : "curl");
                      }}
                      className={cn(
                        "inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition-colors",
                        kind === item.id
                          ? "border-primary bg-primary/10 text-foreground"
                          : "border-border bg-card text-muted-foreground hover:bg-accent/50",
                      )}
                    >
                      <Icon className="size-3.5" />
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="text-xs font-semibold">Режим Харнесс-узла (--no-local-exec)</p>
              <p className="text-[11px] text-muted-foreground">
                Отключает локальное исполнение задач на этом компьютере — только авторизованный CLI
                для пула AI Sources.
              </p>
            </div>
            <Switch
              checked={harnessHost}
              onCheckedChange={(value) => setHarnessHost(value === true)}
            />
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setMode("curl")}
                  className={cn(
                    "cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-medium",
                    mode === "curl"
                      ? "border-primary bg-primary/10 text-foreground"
                      : "border-border bg-card text-muted-foreground",
                  )}
                >
                  curl … | sh (любой VPS)
                </button>
                <button
                  type="button"
                  onClick={() => setMode("cli")}
                  className={cn(
                    "cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-medium",
                    mode === "cli"
                      ? "border-primary bg-primary/10 text-foreground"
                      : "border-border bg-card text-muted-foreground",
                  )}
                >
                  uno connect (Mac / CLI)
                </button>
              </div>

              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                {expiresLabel ? (
                  <span className="inline-flex items-center gap-1">
                    <ClockIcon className="size-3" />
                    до {expiresLabel}
                  </span>
                ) : null}
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={loadingToken}
                  onClick={() => void issuePairingToken({ name, kind, harnessHost })}
                  data-testid="refresh-pairing-token-btn"
                >
                  <RefreshCwIcon className={cn("size-3", loadingToken && "animate-spin")} />
                  Новый токен
                </Button>
              </div>
            </div>

            <div className="flex items-center gap-2 rounded-xl border border-border bg-muted/50 p-3">
              <TerminalIcon className="size-4 shrink-0 text-muted-foreground" />
              <code
                data-testid="thin-connect-command"
                className="min-w-0 flex-1 overflow-x-auto font-mono text-xs text-foreground"
              >
                {command}
              </code>
              <Button size="xs" variant="outline" onClick={() => void handleCopy()}>
                {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
                {copied ? "Скопировано" : "Копировать"}
              </Button>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button size="sm" variant="ghost" onClick={() => props.onOpenChange(false)}>
            Закрыть
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={handleSimulateHandshake}
            data-testid="confirm-thin-connect-btn"
          >
            Добавить узел в список
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
