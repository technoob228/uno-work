/**
 * Home → Resources' network line (Network spec 14.12): nothing while the
 * exits work; when one stops with computers on it, one line — "Germany exit
 * is down · 2 computers offline ›" — that opens Settings → Network. Colour on
 * the text only.
 *
 * @module components/uno2/NetworkDownLine
 */
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";

import { useNetworkModel } from "../../uno2/useNetworkExits";

export function NetworkDownLine() {
  const navigate = useNavigate();
  const { model } = useNetworkModel();
  const alert = model?.alert;
  if (!alert) return null;
  return (
    <button
      type="button"
      onClick={() => void navigate({ to: "/settings/network" })}
      data-testid="resources-network-down"
      className="flex w-full cursor-pointer items-center justify-between gap-2 border-t border-border/60 py-2 text-left text-xs text-destructive-foreground transition-colors hover:text-foreground"
    >
      <span className="truncate font-medium">{alert.widgetLine}</span>
      <ChevronRightIcon className="size-3.5 shrink-0" />
    </button>
  );
}
