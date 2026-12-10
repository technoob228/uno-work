/**
 * Bot access key — asked for when the live bot service answers `401`, and
 * reachable any time from the bot screen's `···` menu.
 *
 * The key is typed by the person and kept only in this browser: the current
 * tab (sessionStorage) by default, or this device (localStorage) when they tick
 * "Remember on this device". It is never part of the app bundle.
 *
 * Monochrome, one bordered card, no colored side stripes.
 *
 * @module components/uno2/BotAccessKey
 */
import { KeyRoundIcon } from "lucide-react";
import { type FormEvent, useId, useState } from "react";

import { isFluidBotsApiKeyRemembered } from "../../uno2/fluidBotsClient";
import { useFluidBotsAccessKey } from "../../uno2/useUno2Data";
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
import {
  CALM_SWITCH_CLASS,
  PrimaryButton,
  QuietButton,
  TextAction,
  Uno2IconTile,
} from "./uno2Layout";

/** `https://uno-fluid-bot.spark.uno4.me/` → `uno-fluid-bot.spark.uno4.me`. */
export function botServiceHost(baseUrl: string | null): string {
  if (!baseUrl) return "Your bot service";
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

function KeyFields(props: {
  readonly formId: string;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly remember: boolean;
  readonly onRememberChange: (remember: boolean) => void;
  readonly rejected: boolean;
  readonly autoFocus?: boolean;
}) {
  const inputId = `${props.formId}-key`;
  const rememberId = `${props.formId}-remember`;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={inputId} className="text-xs font-medium text-foreground">
          Access key
        </label>
        <Input
          id={inputId}
          type="password"
          autoComplete="off"
          spellCheck={false}
          autoFocus={props.autoFocus}
          value={props.value}
          onChange={(event) => props.onValueChange(event.target.value)}
          placeholder="Paste the bot access key"
          aria-invalid={props.rejected || undefined}
          data-testid="bot-access-key-input"
        />
        {props.rejected ? (
          <p className="text-xs text-foreground/80" role="alert">
            That key didn't work. Check it and try again.
          </p>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={rememberId} className="flex flex-col text-[13px] text-foreground">
          Remember on this device
          <span className="text-xs text-muted-foreground">
            {props.remember
              ? "Kept in this browser until you forget it."
              : "Kept only until you close this tab."}
          </span>
        </label>
        <Switch
          id={rememberId}
          checked={props.remember}
          onCheckedChange={(checked) => props.onRememberChange(Boolean(checked))}
          className={CALM_SWITCH_CLASS}
          data-testid="bot-access-key-remember"
        />
      </div>
    </div>
  );
}

function useKeyForm(onSaved?: () => void) {
  const { saveKey } = useFluidBotsAccessKey();
  const [value, setValue] = useState("");
  const [remember, setRemember] = useState(() => isFluidBotsApiKeyRemembered());
  const [saving, setSaving] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const key = value.trim();
    if (!key || saving) return;
    setSaving(true);
    try {
      await saveKey(key, remember);
      setValue("");
      onSaved?.();
    } finally {
      setSaving(false);
    }
  };

  return { value, setValue, remember, setRemember, saving, submit };
}

/** Inline card shown in place of the conversation while the service wants a key. */
export function BotAccessKeyCard(props: {
  readonly baseUrl: string | null;
  readonly rejected: boolean;
}) {
  const formId = useId();
  const form = useKeyForm();
  return (
    <div className="mx-auto w-full max-w-[420px] pt-[14vh]" data-testid="bot-access-key-card">
      <form
        id={formId}
        onSubmit={(event) => void form.submit(event)}
        className="flex flex-col gap-5 rounded-2xl border border-border bg-card p-5"
      >
        <div className="flex items-start gap-3.5">
          <Uno2IconTile>
            <KeyRoundIcon />
          </Uno2IconTile>
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-foreground">Enter bot access key</h2>
            <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">
              {botServiceHost(props.baseUrl)} needs a key to show your bots.
            </p>
          </div>
        </div>
        <KeyFields
          formId={formId}
          value={form.value}
          onValueChange={form.setValue}
          remember={form.remember}
          onRememberChange={form.setRemember}
          rejected={props.rejected}
          autoFocus
        />
        <div className="flex justify-end">
          <PrimaryButton
            type="submit"
            disabled={form.saving || !form.value.trim()}
            data-testid="bot-access-key-submit"
          >
            {form.saving ? "Connecting…" : "Connect"}
          </PrimaryButton>
        </div>
      </form>
    </div>
  );
}

/** The same form in a dialog, from `···` → Access key: change or forget the key. */
export function BotAccessKeyDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly baseUrl: string | null;
  readonly hasKey: boolean;
}) {
  const formId = useId();
  const { forgetKey } = useFluidBotsAccessKey();
  const form = useKeyForm(() => props.onOpenChange(false));

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-[440px]" data-testid="bot-access-key-dialog">
        <DialogHeader>
          <DialogTitle>Bot access key</DialogTitle>
          <DialogDescription>
            {props.hasKey
              ? `Connected to ${botServiceHost(props.baseUrl)}. Paste a new key to replace it.`
              : `${botServiceHost(props.baseUrl)} needs a key to show your bots.`}
          </DialogDescription>
        </DialogHeader>
        <form id={formId} className="px-6 pb-5" onSubmit={(event) => void form.submit(event)}>
          <KeyFields
            formId={formId}
            value={form.value}
            onValueChange={form.setValue}
            remember={form.remember}
            onRememberChange={form.setRemember}
            rejected={false}
            autoFocus
          />
        </form>
        <DialogFooter className="sm:justify-between">
          {props.hasKey ? (
            <TextAction
              className="text-[13px]"
              onClick={() => {
                void forgetKey();
                props.onOpenChange(false);
              }}
              data-testid="bot-access-key-forget"
            >
              Forget key
            </TextAction>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <QuietButton onClick={() => props.onOpenChange(false)}>Cancel</QuietButton>
            <PrimaryButton type="submit" form={formId} disabled={form.saving || !form.value.trim()}>
              {form.saving ? "Saving…" : "Save key"}
            </PrimaryButton>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
