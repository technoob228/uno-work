/**
 * "Which one do you like more?": the options of a question as pictures, side by
 * side. A press on one answers; the one picked stays marked where it stands,
 * also after a reload, and the rest step back.
 *
 * Only the person's press on our own buttons answers. They lie over the
 * previews, and a preview is a picture for looking (`BotPagePicture`): what a
 * page does or asks for inside of it goes nowhere.
 *
 * @module components/uno2/BotPreviewChoice
 */
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ImageOffIcon,
  Maximize2Icon,
  XIcon,
} from "lucide-react";
import { type KeyboardEvent, useId, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { type ChoicePreview, choicePreview, previewRatio } from "../../uno2/choicePreviews";
import { isAnswer } from "../../uno2/questionNumber";
import { useBotArtifactImageSrc } from "../../uno2/botArtifactImage";
import type { BotChoiceOption } from "../../uno2/types";
import { Button } from "../ui/button";
import { Dialog, DialogClose, DialogPopup, DialogTitle } from "../ui/dialog";
import { withContentKeys } from "./BotMessageContent";
import { BotPagePicture } from "./BotPagePicture";
import { useNearScreen } from "./useNearScreen";

/** A picture that did not load is said to be so: the option itself can still be picked. */
function Picture(props: { readonly url: string; readonly alt: string; readonly whole?: boolean }) {
  const { src, loading, error } = useBotArtifactImageSrc(props.url);
  const [broken, setBroken] = useState(false);
  const [cut, setCut] = useState(false);
  if (loading) return <div className="size-full min-h-24 animate-pulse bg-muted" />;
  if (error || broken || !src) {
    return (
      <div className="flex size-full min-h-24 flex-col items-center justify-center gap-1.5 text-xs text-muted-foreground">
        <ImageOffIcon aria-hidden className="size-4" />
        Picture didn't load
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={props.alt}
      referrerPolicy="no-referrer"
      draggable={false}
      onError={() => setBroken(true)}
      onLoad={({ currentTarget: image }) => {
        const box = image.clientWidth / Math.max(1, image.clientHeight);
        const own = image.naturalWidth / Math.max(1, image.naturalHeight);
        // A little off the edges is fine, a half of the picture is not.
        setCut(Math.max(box / own, own / box) > 1.35);
      }}
      className={
        props.whole
          ? "mx-auto block h-auto max-w-full"
          : cn("block size-full", cut ? "object-contain" : "object-cover")
      }
    />
  );
}

function Preview(props: {
  readonly preview: ChoicePreview;
  readonly label: string;
  readonly whole?: boolean;
}) {
  const { preview, whole } = props;
  return preview.kind === "page" ? (
    <BotPagePicture
      html={preview.html}
      title={props.label}
      width={preview.width}
      whole={whole ? { height: preview.height } : undefined}
    />
  ) : (
    <Picture url={preview.url} alt={preview.alt || props.label} whole={whole === true} />
  );
}

/** `2`, and a check once it is the answer: the person can also say "the second one". */
function OptionMark(props: { readonly number: number; readonly chosen: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-5 shrink-0 place-items-center rounded-full border text-2xs font-medium tabular-nums [&_svg]:size-3",
        props.chosen
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border text-muted-foreground",
      )}
    >
      {props.chosen ? <CheckIcon strokeWidth={3} /> : props.number}
    </span>
  );
}

type OptionState = "open" | "chosen" | "passed";

function OptionTile(props: {
  readonly option: BotChoiceOption;
  readonly preview: ChoicePreview | null;
  readonly number: number;
  readonly state: OptionState;
  readonly busy: boolean;
  readonly ratio: number;
  readonly onChoose: () => void;
  readonly onExpand: () => void;
}) {
  const { option, preview, state } = props;
  const id = useId();
  const [boxRef, near] = useNearScreen<HTMLDivElement>();
  const passed = state === "passed";
  return (
    <li
      data-state={state}
      className={cn(
        "relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card transition-[border-color,box-shadow] duration-150 motion-reduce:transition-none",
        "has-[[data-choose]:focus-visible]:ring-2 has-[[data-choose]:focus-visible]:ring-ring",
        state === "chosen"
          ? "border-primary ring-1 ring-primary"
          : "border-border has-[[data-choose]:enabled:hover]:border-foreground/35",
      )}
    >
      {/* Over the whole tile, before the small button in the corner. */}
      <button
        type="button"
        data-choose
        disabled={state !== "open" || props.busy}
        aria-labelledby={`${id}-label`}
        aria-describedby={option.description ? `${id}-description` : undefined}
        aria-pressed={state === "chosen"}
        onClick={props.onChoose}
        // ui-primitives-ok: a picture that is pressed
        className="absolute inset-0 z-10 cursor-pointer rounded-xl outline-none disabled:cursor-default"
      />
      {preview ? (
        <div
          ref={boxRef}
          className={cn(
            "relative w-full overflow-hidden border-b border-border bg-muted transition-opacity duration-200 motion-reduce:transition-none",
            passed && "opacity-45",
          )}
          style={{ aspectRatio: props.ratio }}
        >
          <div className="absolute inset-0">
            {near ? <Preview preview={preview} label={option.label} /> : null}
          </div>
        </div>
      ) : null}
      <div
        className={cn(
          "flex gap-2.5 px-3 py-2.5",
          !preview && "flex-1 items-center py-4",
          passed && "opacity-55",
        )}
      >
        <OptionMark number={props.number} chosen={state === "chosen"} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <p id={`${id}-label`} className="text-sm leading-5 font-medium text-foreground">
              {option.label}
            </p>
            {option.recommended && state === "open" ? (
              <span className="text-2xs font-medium text-primary">Recommended</span>
            ) : null}
          </div>
          {option.description ? (
            <p id={`${id}-description`} className="mt-0.5 text-xs text-muted-foreground">
              {option.description}
            </p>
          ) : null}
        </div>
      </div>
      {preview ? (
        <Button
          size="icon-xs"
          variant="outline"
          aria-label={`Expand: ${option.label}`}
          title="Expand"
          onClick={props.onExpand}
          // Seen on any page under it, a white one and a black one.
          className="absolute top-2 right-2 z-20 border-foreground/15 bg-background/90! hover:bg-background!"
        >
          <Maximize2Icon />
        </Button>
      ) : null}
    </li>
  );
}

const COLUMNS: Readonly<Record<number, string>> = {
  1: "max-w-md",
  2: "@lg/bot-stream:grid-cols-2",
  // Three in a row are small in the column of the chat: they take some of its margins.
  3: "@lg/bot-stream:grid-cols-2 @2xl/bot-stream:grid-cols-3 @[60rem]/bot-stream:-mx-24",
  4: "@lg/bot-stream:grid-cols-2",
};

/** ← and → go between the options, as in any set of buttons that belong together. */
function moveFocus(event: KeyboardEvent<HTMLUListElement>): void {
  const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
  if (!step) return;
  const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-choose]:enabled")];
  const next = buttons[buttons.indexOf(event.target as HTMLElement) + step];
  if (!buttons.includes(event.target as HTMLElement) || !next) return;
  event.preventDefault();
  next.focus();
}

export function BotPreviewChoice(props: {
  readonly question: string;
  readonly options: readonly BotChoiceOption[];
  /** The answer, if there is one. */
  readonly selected: string | null;
  /** The question is over without an answer. */
  readonly closed: boolean;
  readonly busy: boolean;
  /** The last press did not go out. */
  readonly failed: boolean;
  readonly onChoose: (option: BotChoiceOption) => void;
}) {
  const { options, selected } = props;
  const questionId = useId();
  const [openAt, setOpenAt] = useState<number | null>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  // In the bot's own order: its words may speak of the first and the second.
  const items = withContentKeys(options, (option) => `${option.label}|${option.value ?? ""}`).map(
    ({ key, item: option }) => ({
      key,
      option,
      preview: choicePreview(option),
      state: (selected !== null && isAnswer(option, selected)
        ? "chosen"
        : selected !== null || props.closed
          ? "passed"
          : "open") satisfies OptionState as OptionState,
    }),
  );
  const ratio = previewRatio(items.map(({ preview }) => preview));
  const seen = items.flatMap((item, index) => (item.preview ? [index] : []));
  const shown = openAt === null ? null : items[openAt];
  const place = openAt === null ? -1 : seen.indexOf(openAt);
  const turn = (step: number) =>
    setOpenAt(seen[(place + step + seen.length) % seen.length] ?? openAt);

  return (
    <section aria-labelledby={questionId}>
      <p
        id={questionId}
        className="text-[0.9375rem] leading-6 font-medium whitespace-pre-line text-foreground"
      >
        {props.question}
      </p>
      <ul
        className={cn("mt-3 grid gap-3", COLUMNS[items.length] ?? COLUMNS[3])}
        onKeyDown={moveFocus}
      >
        {items.map(({ key, option, preview, state }, index) => (
          <OptionTile
            key={key}
            option={option}
            preview={preview}
            number={index + 1}
            state={state}
            busy={props.busy}
            ratio={ratio}
            onChoose={() => props.onChoose(option)}
            onExpand={() => setOpenAt(index)}
          />
        ))}
      </ul>
      {props.failed ? (
        <p role="alert" className="mt-2.5 text-xs text-destructive-foreground">
          Not sent. Choose again.
        </p>
      ) : props.closed && selected === null ? (
        <p className="mt-2.5 text-xs text-muted-foreground" data-testid="bot-choice-closed">
          Closed
        </p>
      ) : null}

      <Dialog open={shown != null} onOpenChange={(open) => (open ? null : setOpenAt(null))}>
        {shown?.preview ? (
          <DialogPopup
            className="h-[min(86vh,54rem)] max-w-5xl"
            showCloseButton={false}
            initialFocus={chooseRef}
            data-testid="bot-preview-dialog"
            onKeyDown={(event) => {
              if (seen.length < 2) return;
              if (event.key === "ArrowLeft") turn(-1);
              else if (event.key === "ArrowRight") turn(1);
              else return;
              event.preventDefault();
            }}
          >
            <header className="flex items-center gap-2 border-b border-border py-2.5 pr-2.5 pl-4">
              <DialogTitle className="min-w-0 truncate text-sm font-medium">
                {shown.option.label}
              </DialogTitle>
              {seen.length > 1 ? (
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {place + 1} of {seen.length}
                </span>
              ) : null}
              <span className="flex-1" />
              {seen.length > 1 ? (
                <>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Previous option"
                    onClick={() => turn(-1)}
                  >
                    <ChevronLeftIcon />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Next option"
                    onClick={() => turn(1)}
                  >
                    <ChevronRightIcon />
                  </Button>
                </>
              ) : null}
              <DialogClose aria-label="Close" render={<Button size="icon-sm" variant="ghost" />}>
                <XIcon />
              </DialogClose>
            </header>
            <div className="flex min-h-0 flex-1 flex-col overflow-auto bg-background">
              <div className="my-auto shrink-0">
                <Preview key={shown.key} preview={shown.preview} label={shown.option.label} whole />
              </div>
            </div>
            <footer className="flex items-center gap-3 border-t border-border px-4 py-3">
              <p className="min-w-0 flex-1 text-sm text-muted-foreground">
                {shown.option.description}
              </p>
              {shown.state === "chosen" ? (
                <span className="flex h-7 shrink-0 items-center gap-1.5 text-sm font-medium text-foreground [&_svg]:size-4">
                  <CheckIcon className="text-primary" />
                  Chosen
                </span>
              ) : shown.state === "open" ? (
                <Button
                  ref={chooseRef}
                  size="sm"
                  disabled={props.busy}
                  onClick={() => {
                    setOpenAt(null);
                    props.onChoose(shown.option);
                  }}
                >
                  Choose this
                </Button>
              ) : null}
            </footer>
          </DialogPopup>
        ) : null}
      </Dialog>
    </section>
  );
}
