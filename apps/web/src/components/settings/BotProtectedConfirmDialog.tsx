"use client";

import { ShieldAlertIcon } from "lucide-react";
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

export interface BotProtectedConfirmTarget {
  readonly boxId: number;
  readonly vmName?: string | undefined;
  readonly command: string;
  readonly reason?: string | undefined;
}

interface BotProtectedConfirmDialogProps {
  readonly open: boolean;
  readonly target: BotProtectedConfirmTarget | null;
  readonly busy?: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}

export function BotProtectedConfirmDialog({
  open,
  target,
  busy = false,
  onOpenChange,
  onConfirm,
}: BotProtectedConfirmDialogProps) {
  const vmLabel = target?.vmName
    ? `${target.vmName} (box ${target.boxId})`
    : target
      ? `box ${target.boxId}`
      : "Persistent VM";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg overflow-hidden">
        <div className="flex flex-col overflow-hidden bg-background">
          <DialogHeader className="border-b border-border/70 pr-10">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldAlertIcon className="size-4 shrink-0 text-amber-500" aria-hidden />
              <DialogTitle>Confirm action on Bot-protected VM</DialogTitle>
              <Badge variant="warning" size="sm">
                Bot-protected
              </Badge>
            </div>
            <DialogDescription>
              Persistent VM <span className="font-medium text-foreground">{vmLabel}</span> is
              protected from automatic bot execution. Review the requested command before allowing
              it to run.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 border-b border-border/70 bg-muted/20 px-6 py-4 text-xs">
            {target?.reason ? (
              <div className="space-y-1">
                <span className="font-medium text-foreground">Reason</span>
                <p className="text-muted-foreground">{target.reason}</p>
              </div>
            ) : null}

            <div className="space-y-1">
              <span className="font-medium text-foreground">Command</span>
              <pre className="max-h-36 overflow-auto rounded-lg border border-border bg-background p-2.5 font-mono text-[11px] text-foreground">
                {target?.command ?? ""}
              </pre>
            </div>

            <p className="text-[11px] text-muted-foreground">
              This confirmation applies only to this single action. For automated bot runs without
              prompts, use an Instant VM.
            </p>
          </div>

          <DialogFooter className="bg-background">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={busy} onClick={onConfirm}>
              {busy ? "Running…" : "Confirm & run"}
            </Button>
          </DialogFooter>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
