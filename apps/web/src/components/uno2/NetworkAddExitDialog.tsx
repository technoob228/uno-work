/**
 * Settings → Network → Add exit: ONE field — paste a link or a config, or
 * drop a file — and Uno works out what it is (`recognizeExit`). A SOCKS5 /
 * HTTP proxy goes to the account when the console takes it (stage 1b; every
 * computer can use it), else to this computer; a WireGuard / AmneziaWG config
 * to this computer ("Works on … only"), and so does a VLESS (Reality too) /
 * Hysteria2 / Shadowsocks / Trojan link when Uno Work there runs them (its
 * daemon's `linkProtocols`; the first one takes a few seconds — the engine is
 * downloaded once). Without that: "Update it. Nothing was saved." What Uno
 * recognises but doesn't run yet (VMess, OpenVPN, …) gets one calm line —
 * "OpenVPN is coming soon. Nothing was saved." — and nothing is sent anywhere. Going out through the person's Mac: one "coming soon" line
 * here, never an item of the list (Misha 14.12).
 *
 * Adding an exit doesn't move anything: this computer stays on what it used.
 *
 * @module components/uno2/NetworkAddExitDialog
 */
import { NETWORK_CONFIG_MAX_CHARS, NETWORK_LABEL_MAX_CHARS } from "@t3tools/contracts";
import { LoaderCircleIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
import {
  ADD_EXIT_FILE_MAX_BYTES,
  describePastedProxy,
  MAC_EXIT_SOON,
  EXIT_TYPE_LABEL,
  isLinkType,
  type PastedExit,
  recognizeExit,
} from "../../uno2/networkExits.logic";
import type { NetworkProxyInput } from "../../lib/networkApi";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { PrimaryButton, QuietButton, TextAction } from "./uno2Layout";

export type AddExitRequest =
  | { readonly kind: "proxy"; readonly proxy: NetworkProxyInput }
  | { readonly kind: "config"; readonly conf: string; readonly label: string | null };

/** What the line under the field says, and whether Add can go. */
export function addExitVerdict(
  pasted: PastedExit,
  context: {
    readonly canAddProxy: boolean;
    readonly canAddConfig: boolean;
    /** This computer's Uno Work runs VLESS / Hysteria2 / Shadowsocks / Trojan links. */
    readonly canAddLinks?: boolean;
    readonly thisComputer: string;
    readonly savedProxy: string | null;
    /** 1b: SOCKS5 / HTTP proxies are saved to the account. */
    readonly accountOpen?: boolean;
  },
): {
  readonly lines: ReadonlyArray<string>;
  readonly tone: "muted" | "error";
  readonly ok: boolean;
} {
  switch (pasted.kind) {
    case "empty":
      return { lines: [], tone: "muted", ok: false };
    case "unsupported":
    case "invalid":
      return { lines: [pasted.message], tone: "error", ok: false };
    case "proxy":
      if (!context.canAddProxy) {
        return {
          lines: [`Uno Work on ${context.thisComputer} can't add proxies yet. Nothing was saved.`],
          tone: "error",
          ok: false,
        };
      }
      if (context.accountOpen && pasted.proxy.scheme !== "https") {
        return {
          lines: [describePastedProxy(pasted.proxy), "Any computer of your account can use it."],
          tone: "muted",
          ok: true,
        };
      }
      return {
        lines: [
          describePastedProxy(pasted.proxy),
          `Works on ${context.thisComputer} only.`,
          ...(context.savedProxy ? [`Replaces your proxy ${context.savedProxy}.`] : []),
        ],
        tone: "muted",
        ok: true,
      };
    case "config":
      if (isLinkType(pasted.type)) {
        const name = EXIT_TYPE_LABEL[pasted.type];
        if (!context.canAddLinks) {
          return {
            lines: [
              `Uno Work on ${context.thisComputer} can't use ${name} links yet. Update it. Nothing was saved.`,
            ],
            tone: "error",
            ok: false,
          };
        }
        return {
          lines: [`${name} link`, `Works on ${context.thisComputer} only. Its keys stay there.`],
          tone: "muted",
          ok: true,
        };
      }
      if (!context.canAddConfig) {
        return {
          lines: [
            `Uno Work on ${context.thisComputer} can't use ${EXIT_TYPE_LABEL[pasted.type]} configs yet. Update it. Nothing was saved.`,
          ],
          tone: "error",
          ok: false,
        };
      }
      return {
        lines: [
          `${EXIT_TYPE_LABEL[pasted.type]} config`,
          `Works on ${context.thisComputer} only. Its key stays there.`,
        ],
        tone: "muted",
        ok: true,
      };
  }
}

export function NetworkAddExitDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly canAddProxy: boolean;
  readonly canAddConfig: boolean;
  readonly canAddLinks: boolean;
  readonly thisComputer: string;
  readonly savedProxy: string | null;
  readonly accountOpen: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onAdd: (request: AddExitRequest) => void;
}) {
  const fileInputId = useId();
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | undefined>(undefined);
  const [label, setLabel] = useState<string | null>(null);
  const [socks, setSocks] = useState<boolean | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const pasted =
    text.length > NETWORK_CONFIG_MAX_CHARS
      ? ({ kind: "invalid", message: "This is too long for a config. Nothing was saved." } as const)
      : recognizeExit(text, fileName);
  const verdict = addExitVerdict(pasted, props);
  // The first link sets up its engine on that computer: a few seconds, said calmly.
  const settingUpLink = props.busy && pasted.kind === "config" && isLinkType(pasted.type);

  const reset = () => {
    setText("");
    setFileName(undefined);
    setLabel(null);
    setSocks(null);
    setFileError(null);
  };

  const readFile = (file: File | undefined) => {
    if (!file) return;
    setFileError(null);
    if (file.size > ADD_EXIT_FILE_MAX_BYTES) {
      setFileError(`${file.name} is too big for a config. Nothing was saved.`);
      return;
    }
    void file.text().then(
      (content) => {
        setText(content);
        setFileName(file.name);
        setLabel(null);
      },
      () => setFileError(`Couldn't read ${file.name}.`),
    );
  };

  const proxy =
    pasted.kind === "proxy"
      ? socks === null || !pasted.guessed
        ? pasted.proxy
        : { ...pasted.proxy, scheme: socks ? ("socks5" as const) : ("http" as const) }
      : null;

  const submit = () => {
    if (!verdict.ok || props.busy) return;
    if (pasted.kind === "proxy" && proxy) props.onAdd({ kind: "proxy", proxy });
    if (pasted.kind === "config") {
      const name = (label ?? pasted.label ?? "").trim();
      props.onAdd({ kind: "config", conf: pasted.conf, label: name || null });
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) reset();
        props.onOpenChange(open);
      }}
    >
      <DialogPopup className="max-w-[480px]" data-testid="network-add-exit-dialog">
        <DialogHeader>
          <DialogTitle>Add exit</DialogTitle>
          <DialogDescription>
            {props.canAddLinks
              ? "A proxy, a VPN link or a WireGuard config. Uno works out which."
              : "A proxy address or a WireGuard config. Uno works out which."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3 px-6 pb-2">
          <div
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              readFile(event.dataTransfer.files[0]);
            }}
            className={cn("rounded-lg", dragging && "ring-2 ring-ring")}
          >
            <Textarea
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setFileName(undefined);
                setFileError(null);
              }}
              placeholder="Paste a link or config, or drop a file"
              readOnly={props.busy}
              spellCheck={false}
              autoComplete="off"
              autoFocus
              className="min-h-28 font-mono text-xs"
              data-testid="network-add-exit-input"
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={fileInputId}
              className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              {fileName ? fileName : "Choose a file"}
            </label>
            <input
              id={fileInputId}
              type="file"
              className="sr-only"
              accept=".conf,.ovpn,.txt,.json,.yaml,.yml"
              onChange={(event) => {
                readFile(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            {pasted.kind === "proxy" && pasted.guessed ? (
              <TextAction
                onClick={() => setSocks(!(proxy?.scheme === "socks5"))}
                data-testid="network-add-exit-scheme"
              >
                {proxy?.scheme === "socks5" ? "It's HTTP" : "It's SOCKS5"}
              </TextAction>
            ) : null}
          </div>
          {pasted.kind === "config" && verdict.ok ? (
            <Input
              value={label ?? pasted.label ?? ""}
              onChange={(event) => setLabel(event.target.value.slice(0, NETWORK_LABEL_MAX_CHARS))}
              placeholder="Name (optional)"
              readOnly={props.busy}
              autoComplete="off"
              data-testid="network-add-exit-name"
            />
          ) : null}
          <div
            className={cn(
              "flex min-h-5 flex-col gap-0.5 text-xs",
              verdict.tone === "error" || fileError
                ? "text-destructive-foreground"
                : "text-muted-foreground",
            )}
            data-testid="network-add-exit-verdict"
            aria-live="polite"
          >
            {fileError ? (
              <span>{fileError}</span>
            ) : (
              verdict.lines.map((line, index) => (
                <span
                  key={line}
                  className={index === 0 && verdict.ok ? "font-medium text-foreground" : undefined}
                >
                  {index === 0 && proxy ? describePastedProxy(proxy) : line}
                </span>
              ))
            )}
            {settingUpLink ? (
              <span
                className="inline-flex items-center gap-1.5"
                data-testid="network-add-exit-setting-up"
              >
                <LoaderCircleIcon className="size-3.5 animate-spin" />
                Setting it up on {props.thisComputer}. The first link takes a few seconds.
              </span>
            ) : null}
            {props.error ? (
              <span className="text-destructive-foreground">{props.error}</span>
            ) : null}
            {/* Only while nothing is in the field: once something is pasted it's noise. */}
            {text.trim() === "" && !fileName && !fileError && !props.error ? (
              <span data-testid="network-add-exit-mac">{MAC_EXIT_SOON}</span>
            ) : null}
          </div>
        </div>
        <DialogFooter>
          <QuietButton onClick={() => props.onOpenChange(false)}>Cancel</QuietButton>
          <PrimaryButton
            disabled={!verdict.ok || props.busy || fileError !== null}
            onClick={submit}
            data-testid="network-add-exit-submit"
          >
            {props.busy ? "Adding…" : "Add exit"}
          </PrimaryButton>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
