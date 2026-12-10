/**
 * Connect a computer with one command (CONTRACTS.md §3).
 *
 * Calm modal: a name, one switch (`Use as AI host only`), and one monochrome
 * command box with `Copy`. The pairing token comes from
 * `POST /api/v1/computers/pairing-token` (preview token when signed out);
 * `Regenerate` asks for a fresh one. Protocol and app versions stay out of
 * sight — the command carries them.
 *
 * @module components/uno2/ConnectComputerDialog
 */
import { CheckIcon, CopyIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { buildThinConnectCommand, HAND_PROTOCOL_V1 } from "../../uno2/handProtocol";
import {
  buildLocalPairingTokenPreview,
  requestComputerPairingToken,
  type PairingTokenResult,
} from "../../uno2/pairingTokenClient";
import type { ComputerHandKind } from "../../uno2/types";
import { useThinHandsStore } from "../../uno2/useUno2Data";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { cn } from "../../lib/utils";
import { CALM_SWITCH_CLASS, PrimaryButton, QuietButton, TextAction } from "./uno2Layout";

const DEFAULT_NAME = "my-server";
const KIND: ComputerHandKind = "vps";

function formatPairingExpiry(expiresAt: string): string | null {
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function ConnectComputerDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const addHand = useThinHandsStore((state) => state.addHand);
  const [name, setName] = useState(DEFAULT_NAME);
  const [harnessHost, setHarnessHost] = useState(false);
  const [copied, setCopied] = useState(false);
  const [loadingToken, setLoadingToken] = useState(false);
  const [pairing, setPairing] = useState<PairingTokenResult>(() =>
    buildLocalPairingTokenPreview({ name: DEFAULT_NAME, kind: KIND, harness_host: false }),
  );
  const [issuedFor, setIssuedFor] = useState<{
    readonly name: string;
    readonly harnessHost: boolean;
  }>({ name: DEFAULT_NAME, harnessHost: false });
  const requestSeqRef = useRef(0);

  const issuePairingToken = useCallback(
    async (params: { readonly name: string; readonly harnessHost: boolean }) => {
      const seq = ++requestSeqRef.current;
      setLoadingToken(true);
      try {
        const result = await requestComputerPairingToken({
          name: params.name,
          kind: KIND,
          harness_host: params.harnessHost,
          hand_protocol: HAND_PROTOCOL_V1,
        });
        if (requestSeqRef.current !== seq) return;
        setPairing(result);
        setIssuedFor({ name: params.name, harnessHost: params.harnessHost });
      } finally {
        if (requestSeqRef.current === seq) setLoadingToken(false);
      }
    },
    [],
  );

  const latestParamsRef = useRef({ name, harnessHost });
  latestParamsRef.current = { name, harnessHost };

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
      return pairing.command;
    }
    return buildThinConnectCommand({ name, token: pairing.token, mode: "curl", harnessHost });
  }, [harnessHost, issuedFor, name, pairing]);

  const expiresLabel = useMemo(() => formatPairingExpiry(pairing.expires_at), [pairing.expires_at]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_800);
    } catch {
      toastManager.add({ type: "error", title: "Couldn't copy the command" });
    }
  };

  const handleDone = () => {
    // Live tokens: the computer shows up by itself once the command runs.
    // Preview (signed out): add it to the list so the flow can be tried.
    if (pairing.source !== "live") {
      const cleanId =
        name
          .trim()
          .toLowerCase()
          .replaceAll(/[^a-z0-9]+/g, "-")
          .replaceAll(/^-+|-+$/g, "") || `computer-${Date.now().toString(36)}`;
      addHand({
        id: cleanId,
        name: name.trim() || cleanId,
        kind: KIND,
        status: "online",
        protocol: HAND_PROTOCOL_V1,
        serverVersion: "uno-connect 1.0.0",
        detail: harnessHost ? "AI host" : "Connected",
        capabilities: harnessHost ? ["harness-host"] : ["exec", "files"],
        isHarnessHost: harnessHost,
        source: "thin-connect",
        lastSeenAt: new Date().toISOString(),
      });
      toastManager.add({ type: "success", title: `${name.trim() || cleanId} connected` });
    }
    props.onOpenChange(false);
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-[460px]" data-testid="connect-computer-dialog">
        <DialogHeader>
          <DialogTitle>Connect a computer</DialogTitle>
          <DialogDescription>
            Run one command on any Mac or Linux server. It shows up here in a few seconds.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-5 px-6 pb-5">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-foreground" htmlFor="connect-hand-name">
              Computer name
            </label>
            <input
              id="connect-hand-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="studio-mac"
              className="h-9 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-foreground/25"
            />
          </div>

          <label className="flex cursor-pointer items-start justify-between gap-4">
            <span className="min-w-0">
              <span className="block text-sm font-medium text-foreground">Use as AI host only</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                Runs your signed-in AI subscription without executing project code locally.
              </span>
            </span>
            <Switch
              className={cn("mt-0.5", CALM_SWITCH_CLASS)}
              checked={harnessHost}
              onCheckedChange={(value) => setHarnessHost(value === true)}
            />
          </label>

          <div className="flex flex-col gap-2">
            <div className="flex items-start gap-3 rounded-lg border border-border bg-muted/40 py-2.5 ps-3.5 pe-2.5">
              <code
                data-testid="thin-connect-command"
                className="min-w-0 flex-1 pt-1 font-mono text-xs leading-relaxed text-foreground [overflow-wrap:anywhere]"
              >
                {command}
              </code>
              <QuietButton className="h-7 px-2.5 text-xs" onClick={() => void handleCopy()}>
                {copied ? <CheckIcon /> : <CopyIcon />}
                {copied ? "Copied" : "Copy"}
              </QuietButton>
            </div>
            <div className="flex items-center justify-between px-0.5 text-xs text-muted-foreground">
              <span data-testid="pairing-token-source">
                {loadingToken
                  ? "Getting a fresh code…"
                  : expiresLabel
                    ? `Works until ${expiresLabel}`
                    : null}
              </span>
              <TextAction
                disabled={loadingToken}
                onClick={() => void issuePairingToken({ name, harnessHost })}
                data-testid="refresh-pairing-token-btn"
              >
                Regenerate
              </TextAction>
            </div>
          </div>
        </div>

        <DialogFooter>
          <PrimaryButton onClick={handleDone} data-testid="confirm-thin-connect-btn">
            Done
          </PrimaryButton>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
