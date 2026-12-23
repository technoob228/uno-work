/**
 * The bots are in: two keys to learn by pressing them, then straight to work.
 * First the bots' own keys, then (desktop app) the one that calls Uno from any
 * app. That press is not an exercise: it opens the chat with Uno listening.
 * Pure view: `useCanonKeys` listens and decides what comes next.
 *
 * @module components/onboarding/canon/CanonKeysStep
 */
import type { KeyBot } from "../../../uno2/onboarding/canon/canonKeys";
import { cn } from "../../../lib/utils";
import { Kbd } from "../../ui/kbd";
import { BotMonogram, QuietButton } from "../../uno2/uno2Layout";
import { CanonFaceRow, CanonScreen, CanonTitle, faceEntrance } from "./CanonShell";

export type CanonKeysStepProps =
  | {
      readonly kind: "bots";
      readonly bots: readonly KeyBot[];
      /** The one just pressed: it lights up, then the setup goes on. */
      readonly litId: string | null;
      /** The key lesson for Uno comes after this one: a press here opens nothing yet. */
      readonly more: boolean;
      readonly onPick: (botId: string) => void;
    }
  | {
      readonly kind: "summon";
      readonly keyLabel: string;
      /** Pressed in another app: Uno came there. */
      readonly pressed: boolean;
      /** macOS has to let Uno Work notice the key first. */
      readonly needsPermission: boolean;
      readonly onAllow: () => void;
    };

function Keycap(props: { readonly label: string; readonly pressed: boolean }) {
  return (
    <span
      className={cn(
        "inline-grid h-20 min-w-32 place-items-center rounded-2xl border px-8 text-2xl font-semibold transition-[translate,background-color,color,box-shadow,border-color] duration-200",
        props.pressed
          ? "translate-y-1 border-primary bg-primary text-primary-foreground"
          : "border-border bg-card text-foreground shadow-[0_4px_0_var(--border)]",
      )}
      data-testid="canon-keycap"
      data-pressed={props.pressed ? "true" : undefined}
    >
      {props.label}
    </span>
  );
}

function botKeysLead(bots: readonly KeyBot[], more: boolean): string | null {
  const [first] = bots;
  if (!first) return null;
  if (first.anywhere) return `Press it in any app and talk. Try ${first.keyLabel}.`;
  return more
    ? `Try ${first.keyLabel}. That’s ${first.name}.`
    : `Try ${first.keyLabel}. It opens ${first.name}.`;
}

function BotKeys(props: Extract<CanonKeysStepProps, { readonly kind: "bots" }>) {
  return (
    <CanonScreen testId="canon-keys-bots">
      <CanonTitle
        title={props.bots.length > 1 ? "Every bot has its key." : "Your bot has its key."}
        lead={botKeysLead(props.bots, props.more)}
      />
      <CanonFaceRow count={props.bots.length}>
        {props.bots.map((bot, idx) => {
          const lit = props.litId === bot.id;
          return (
            <button
              key={bot.id}
              type="button"
              onClick={() => props.onPick(bot.id)}
              data-testid={`canon-key-${bot.id}`}
              data-lit={lit ? "true" : undefined}
              style={faceEntrance(idx, props.bots.length)}
              className={cn(
                "uno-onb-face group flex w-36 cursor-pointer flex-col items-center gap-3 rounded-2xl px-1 py-3 transition-opacity duration-300 max-md:w-28 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                props.litId !== null && !lit && "opacity-35",
              )}
            >
              <BotMonogram
                name={bot.name}
                bot={{ id: bot.id, emoji: bot.emoji ?? null }}
                size="lg"
                className={cn(
                  "size-16 transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-105",
                  lit && "scale-115 group-hover:scale-115",
                )}
              />
              <span className="max-w-28 truncate text-sm font-medium text-foreground">
                {bot.name}
              </span>
              <Kbd
                className={cn(
                  "h-7 min-w-9 rounded-lg px-2 text-sm transition-colors duration-200",
                  lit && "bg-primary text-primary-foreground",
                )}
              >
                {bot.keyLabel}
              </Kbd>
            </button>
          );
        })}
      </CanonFaceRow>
    </CanonScreen>
  );
}

function SummonKey(props: Extract<CanonKeysStepProps, { readonly kind: "summon" }>) {
  const { keyLabel, pressed } = props;
  const asks = props.needsPermission && !pressed;
  return (
    <CanonScreen testId="canon-keys-summon">
      <CanonTitle
        title={
          pressed ? "That’s it." : asks ? "Talk to Uno in any app." : `Press ${keyLabel} and talk.`
        }
        lead={
          asks
            ? `It takes one key, ${keyLabel}. macOS asks you to allow it first.`
            : "Uno hears you in any app. Press again to send, Esc to cancel."
        }
      />
      <div className="flex justify-center py-4">
        <Keycap label={keyLabel} pressed={pressed} />
      </div>
      {asks ? (
        <QuietButton
          onClick={props.onAllow}
          className="mx-auto h-10 rounded-xl px-4 text-sm"
          data-testid="canon-key-permission"
        >
          Allow in Settings
        </QuietButton>
      ) : null}
    </CanonScreen>
  );
}

export function CanonKeysStep(props: CanonKeysStepProps) {
  return props.kind === "bots" ? <BotKeys {...props} /> : <SummonKey {...props} />;
}
