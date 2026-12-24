/**
 * Whose model does the work, with a dot that says how it goes. A task that
 * never said which model it was shows only how it goes.
 *
 * @module components/uno2/tasks/ModelMark
 */
import {
  CheckIcon,
  CircleDashedIcon,
  HandIcon,
  type LucideIcon,
  MinusIcon,
  PauseIcon,
  XIcon,
} from "lucide-react";

import { cn } from "../../../lib/utils";
import type { WorkMark } from "../../../uno2/taskBoard.logic";
import type { ModelMaker } from "../../../uno2/taskWork.logic";
import { AntigravityIcon, ClaudeAI, GrokIcon, type Icon, OpenAI, UnoIcon } from "../../Icons";

const MAKER_ICON: Readonly<Record<ModelMaker, Icon>> = {
  claude: ClaudeAI,
  openai: OpenAI,
  gemini: AntigravityIcon,
  grok: GrokIcon,
  uno: UnoIcon,
};

const MARK_ICON: Readonly<Record<WorkMark, LucideIcon>> = {
  working: CircleDashedIcon,
  paused: PauseIcon,
  needs: HandIcon,
  ready: CheckIcon,
  failed: XIcon,
  off: MinusIcon,
};

const MARK_DOT: Readonly<Record<WorkMark, string>> = {
  working: "bg-primary",
  paused: "bg-muted-foreground/45",
  needs: "bg-warning",
  ready: "bg-success",
  failed: "bg-destructive",
  off: "bg-muted-foreground/45",
};

/** How it goes, in one dot; a slow breath while it goes on. */
export function WorkDot(props: { readonly mark: WorkMark; readonly className?: string }) {
  return (
    <span
      aria-hidden
      data-mark={props.mark}
      className={cn(
        "inline-block size-1.5 shrink-0 rounded-full",
        MARK_DOT[props.mark],
        props.mark === "working" && "motion-safe:animate-pulse",
        props.className,
      )}
    />
  );
}

const TILE =
  "grid size-7 place-items-center rounded-full border border-border bg-card text-muted-foreground";

export function ModelMark(props: {
  /** One, or two when the parts of a job went to different models. */
  readonly makers: readonly (ModelMaker | null)[];
  readonly mark: WorkMark;
  readonly className?: string;
}) {
  const known = props.makers.filter((maker): maker is ModelMaker => maker !== null).slice(0, 2);
  const Glyph = MARK_ICON[props.mark];
  return (
    <span aria-hidden className={cn("relative inline-flex shrink-0", props.className)}>
      {known.length === 0 ? (
        <span className={TILE}>
          <Glyph
            className={cn(
              "size-3.5",
              props.mark === "working" && "motion-safe:animate-[spin_3s_linear_infinite]",
            )}
          />
        </span>
      ) : (
        known.map((maker, index) => {
          const Logo = MAKER_ICON[maker];
          return (
            <span key={maker} className={cn(TILE, index > 0 && "-ml-4")}>
              <Logo className="size-3.5" />
            </span>
          );
        })
      )}
      {known.length > 0 ? (
        <WorkDot
          mark={props.mark}
          className="absolute -right-0.5 -bottom-0.5 size-2.5 border-2 border-background"
        />
      ) : null}
    </span>
  );
}

/** Whose models work on several tasks at once: small pictures over each other, nothing if unknown. */
export function MakerStack(props: { readonly makers: readonly (ModelMaker | null)[] }) {
  const known = [...new Set(props.makers)].filter((maker) => maker !== null).slice(0, 3);
  if (known.length === 0) return null;
  return (
    <span aria-hidden className="inline-flex shrink-0">
      {known.map((maker, index) => {
        const Logo = MAKER_ICON[maker];
        return (
          <span
            key={maker}
            className={cn(
              "grid size-4.5 place-items-center rounded-full border border-border bg-card",
              index > 0 && "-ml-1.5",
            )}
          >
            <Logo className="size-2.5" />
          </span>
        );
      })}
    </span>
  );
}
