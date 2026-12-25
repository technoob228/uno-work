/**
 * "STRIPE_SECRET_KEY stays on MacBook. Send it": the way on when work in the
 * cloud lacks a key the person didn't let go. One press sends this one key.
 *
 * @module components/projectKeys/SendKeptKey
 */
import { useState } from "react";

import type { ProjectCopy } from "../../projectKeys/keptKey";
import { sendKeptKey, useKeptKey } from "../../projectKeys/useKeptKey";
import { Button } from "../ui/button";

export function SendKeptKey(props: {
  readonly project: string | ProjectCopy | null;
  readonly name: string;
  readonly disabled?: boolean | undefined;
  /** The key is in the cloud: whoever asked can go on. */
  readonly onSent: () => Promise<void> | void;
}) {
  const kept = useKeptKey({ project: props.project, name: props.name });
  /** Where it was: the row stays while the key goes, and for another try. */
  const [from, setFrom] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  /** The key is in the cloud, only who asked hasn't got it yet. */
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const computer = kept?.computer ?? from;
  if (computer === null) return null;
  const send = async () => {
    setFrom(computer);
    setSending(true);
    setError(null);
    try {
      if (!gone) {
        if (!kept) return;
        await sendKeptKey(kept, props.name);
        setGone(true);
      }
      await props.onSent();
      setFrom(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="mt-3 flex flex-col gap-1.5 text-xs" data-testid={`kept-key-${props.name}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-background px-3 py-2">
        <span className="min-w-0 flex-1 text-muted-foreground">
          <code className="font-mono break-all text-foreground">{props.name}</code>{" "}
          {gone ? "is in the cloud." : `stays on ${computer}.`}
        </span>
        <Button
          type="button"
          size="xs"
          disabled={props.disabled || sending}
          onClick={() => void send()}
        >
          {sending ? "Sending…" : gone ? "Try again" : "Send this key"}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
