/**
 * The bot's face, alive: the avatar it has everywhere, in its own color, with
 * one small sign of what the bot is doing. The face never changes its size, so
 * nothing round it moves. How each state looks and that it all stands still
 * for a person who asked for less motion is in `botAnswer.css`.
 *
 * @module components/uno2/BotLivingFace
 */
import "./botAnswer.css";

import { CheckIcon } from "lucide-react";
import type { CSSProperties } from "react";

import { cn } from "../../lib/utils";
import type { BotFace } from "./botProfile.logic";
import { botTone } from "./botTone.logic";
import { BotFaceView } from "./uno2Layout";

export type BotFaceState = "rest" | "thinking" | "writing" | "working" | "needs_you" | "done";

const STATE_WORDS: Readonly<Record<BotFaceState, string>> = {
  rest: "",
  thinking: "Thinking",
  writing: "Writing",
  working: "Working",
  needs_you: "Needs you",
  done: "Ready",
};

/** Who speaks in a chat: the same object for every answer of the bot. */
export interface BotSpeaker {
  readonly name: string;
  readonly face: BotFace;
}

/** The bot's color for everything inside: `var(--bot-tone)` in an element with the class `bot-tone`. */
export function botToneStyle(face: BotFace): CSSProperties {
  const tone = botTone(face);
  return { "--bot-tone-light": tone.light, "--bot-tone-dark": tone.dark } as CSSProperties;
}

export function BotLivingFace(props: {
  readonly face: BotFace;
  readonly state: BotFaceState;
  /** In words what the state is about: `Needs you: Allow commands`. */
  readonly title?: string | undefined;
  readonly className?: string | undefined;
}) {
  const { state } = props;
  const words = props.title ?? STATE_WORDS[state];
  return (
    <span
      className={cn("bot-face", props.className)}
      data-state={state}
      data-testid="bot-face"
      title={words || undefined}
    >
      <BotFaceView face={props.face} size="md" />
      {state === "needs_you" || state === "done" ? (
        <span aria-hidden className="bot-face-mark">
          {state === "done" ? <CheckIcon strokeWidth={4} /> : null}
        </span>
      ) : null}
    </span>
  );
}

/**
 * The face where the bot begins to speak: in the margin beside the first line,
 * or over the answer together with the name when there is no margin.
 */
export function BotTurnFace(props: {
  readonly speaker: BotSpeaker;
  readonly state?: BotFaceState | undefined;
}) {
  return (
    <div className="bot-turn-face">
      <BotLivingFace face={props.speaker.face} state={props.state ?? "rest"} />
      <span className="bot-turn-name">{props.speaker.name}</span>
    </div>
  );
}
