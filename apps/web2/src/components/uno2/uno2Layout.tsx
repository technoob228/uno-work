/**
 * Calm layout primitives shared by the Uno Work 2.0 screens (Bots, Apps, AI,
 * Computers). Modeled on the native Settings pages: one centered column, a
 * quiet uppercase section label, and ONE bordered card per section with
 * a hairline between rows — never cards inside cards, never colored side stripes.
 * The old Settings primitives (`SettingsSection`, `SettingsRow`) draw through
 * `Uno2Section` and `Uno2Row`, so every Settings page shares this look.
 *
 * Buttons: one solid `PrimaryButton` per view at most, filled with the
 * account's accent (`bg-primary`, follows Look → Accent; never a hardcoded
 * indigo and never black-on-white); everything else is `QuietButton`.
 *
 * @module components/uno2/uno2Layout
 */
import { QueryClientContext } from "@tanstack/react-query";
import { MoreHorizontalIcon } from "lucide-react";
import {
  type ButtonHTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useContext,
} from "react";

import { SIDEBAR_SECTION_LABEL_CLASS } from "../../blocks/sidebarRow";
import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import type { BotProfile } from "../../uno2/types";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import { AssistantAvatar } from "../assistants/AssistantAvatar";
import { useSidebarDRailVisible } from "../sidebar/sidebarDState";
import { SidebarShowButton } from "../sidebar/SidebarShowButton";
import { MenuTrigger } from "../ui/menu";
import { SidebarInset } from "../ui/sidebar";
import { BotAvatarArt } from "./BotAvatarArt";
import { type BotFace, botFace } from "./botProfile.logic";

/** Thin 48px top strip: window drag area + the "show sidebar" affordance. */
export function Uno2TopBar(props: {
  readonly children?: ReactNode;
  readonly actions?: ReactNode;
  readonly bordered?: boolean;
}) {
  const railVisible = useSidebarDRailVisible();
  return (
    <header
      className={cn(
        "@container/header-actions sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 bg-background/95 px-4 backdrop-blur-sm sm:px-5",
        props.bordered && "border-b border-border/80",
        isElectron && "drag-region",
        isElectron && railVisible && "pl-[36px] fullscreen:pl-4 sm:pl-[40px] sm:fullscreen:pl-5",
      )}
    >
      <div className="no-drag empty:hidden">
        <SidebarShowButton />
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-2.5">{props.children}</div>
      {props.actions ? (
        <div className="no-drag flex shrink-0 items-center gap-1">{props.actions}</div>
      ) : null}
    </header>
  );
}

/** Full-height screen shell with a scrolling centered column. */
export function Uno2Page(props: {
  readonly testId: string;
  readonly width?: "narrow" | "wide";
  readonly children: ReactNode;
  readonly overlay?: ReactNode;
  /** Right side of the top bar (the computer chip). */
  readonly actions?: ReactNode;
}) {
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden bg-background text-foreground">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid={props.testId}>
        <Uno2TopBar actions={props.actions} />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div
            className={cn(
              "mx-auto flex w-full flex-col gap-9 px-6 pt-4 pb-16",
              props.width === "wide" ? "max-w-[720px]" : "max-w-[680px]",
            )}
          >
            {props.children}
          </div>
        </div>
      </div>
      {props.overlay}
    </SidebarInset>
  );
}

/** Page title + one short muted line + (optional) one action on the right. */
export function Uno2PageHeader(props: {
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex items-end justify-between gap-6">
      <div className="min-w-0">
        <h1 className="text-lg font-semibold tracking-[-0.01em] text-foreground">{props.title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{props.description}</p>
      </div>
      {props.action ? <div className="shrink-0">{props.action}</div> : null}
    </div>
  );
}

/**
 * The section card body. Rows are split by a hairline on top of every row but
 * the first (not `divide-y`, which draws under the previous row): a row that
 * already draws its own top border (`SettingsRow`, older custom rows) then
 * lands on the same line instead of doubling it.
 */
export const UNO2_SECTION_BODY_CLASS =
  "overflow-hidden rounded-xl border border-border bg-card text-card-foreground [&>*+*]:border-t [&>*+*]:border-border";

/**
 * Quiet uppercase label + ONE `rounded-xl border bg-card` container with a
 * hairline between rows. `SettingsSection` draws through this, so a Settings
 * page and a 2.0 screen show the same section.
 */
export function Uno2Section(props: {
  readonly label: string;
  readonly aside?: ReactNode;
  readonly testId?: string;
  /** Small muted icon before the label (kept for the old Settings sections). */
  readonly icon?: ReactNode;
  /** Right after the label, usually an `<Explain />`. */
  readonly labelAddon?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2.5" data-testid={props.testId}>
      <div className="flex h-5 items-center justify-between gap-3 px-1">
        <h2
          className={cn(
            SIDEBAR_SECTION_LABEL_CLASS,
            "flex min-w-0 items-center gap-1.5 [&_svg]:shrink-0",
          )}
        >
          {props.icon}
          <span className="truncate">{props.label}</span>
          {props.labelAddon}
        </h2>
        {props.aside ? (
          <div className="flex min-w-0 shrink-0 items-center gap-2 text-xs text-muted-foreground">
            {props.aside}
          </div>
        ) : null}
      </div>
      <div data-slot="uno2-section-body" className={UNO2_SECTION_BODY_CLASS}>
        {props.children}
      </div>
    </section>
  );
}

/**
 * One row inside a section card: leading slot, title, one muted line, trailing controls.
 *
 * `variant="setting"` is the Settings form row (what `SettingsRow` draws): the
 * title is an `h3` that wraps instead of truncating, and on a narrow screen
 * the control drops under the text so a wide select or input keeps its width.
 */
export function Uno2Row(props: {
  readonly leading?: ReactNode;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly trailing?: ReactNode;
  readonly testId?: string;
  /** Right after the title, outside its truncation (reset, source icon). */
  readonly titleAddon?: ReactNode;
  readonly variant?: "list" | "setting";
  /** Allow long trailing text (e.g. model + subscription name) to take remaining width and wrap cleanly instead of truncating. */
  readonly wrapTrailing?: boolean;
  readonly onClick?: ((event: ReactMouseEvent<HTMLDivElement>) => void) | undefined;
  readonly className?: string | undefined;
  readonly children?: ReactNode;
}) {
  const setting = props.variant === "setting";
  const wrapTrailing = props.wrapTrailing === true;
  const TitleTag = setting ? "h3" : "div";
  return (
    <div
      data-testid={props.testId}
      onClick={props.onClick}
      className={cn("px-5 py-3.5", props.className)}
    >
      <div
        className={cn(
          "flex gap-3.5",
          setting
            ? "flex-col gap-3 sm:flex-row sm:items-center sm:gap-3.5"
            : // A phone: buttons that would squeeze the name go under it.
              cn("items-center", !wrapTrailing && "max-sm:flex-wrap max-sm:gap-y-2"),
        )}
      >
        {props.leading}
        <div
          className={
            wrapTrailing ? "shrink-0" : cn("min-w-0 flex-1", !setting && "max-sm:basis-40")
          }
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <TitleTag
              className={cn(
                "text-sm font-medium text-foreground",
                setting || wrapTrailing ? "min-w-0" : "min-w-0 max-sm:break-words sm:truncate",
              )}
            >
              {props.title}
            </TitleTag>
            {props.titleAddon}
          </div>
          {props.description ? (
            <div className="mt-0.5 text-[13px] leading-snug text-muted-foreground">
              {props.description}
            </div>
          ) : null}
        </div>
        {props.trailing ? (
          <div
            className={cn(
              "flex items-center gap-2",
              wrapTrailing ? "min-w-0 flex-1 justify-end" : "shrink-0",
              setting ? "w-full sm:w-auto sm:justify-end" : "max-sm:ml-auto",
            )}
          >
            {props.trailing}
          </div>
        ) : null}
      </div>
      {props.children}
    </div>
  );
}

/** Monochrome rounded tile for a Lucide icon (16px). */
export function Uno2IconTile(props: { readonly children: ReactNode }) {
  return (
    <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-background text-foreground/75 [&_svg]:size-4">
      {props.children}
    </span>
  );
}

// Color-coded letter faces: a category color per bot, not the accent.
const BOT_AVATAR_PALETTES = [
  // palette-ok: bot face category color
  "bg-indigo-500/15 text-indigo-700 ring-indigo-500/30 dark:bg-indigo-500/28 dark:text-indigo-200 dark:ring-indigo-400/45",
  "bg-emerald-500/15 text-emerald-700 ring-emerald-500/30 dark:bg-emerald-500/28 dark:text-emerald-200 dark:ring-emerald-400/45",
  "bg-amber-500/15 text-amber-800 ring-amber-500/30 dark:bg-amber-500/26 dark:text-amber-200 dark:ring-amber-400/45",
  // palette-ok: bot face category color
  "bg-sky-500/15 text-sky-700 ring-sky-500/30 dark:bg-sky-500/28 dark:text-sky-200 dark:ring-sky-400/45",
  "bg-rose-500/15 text-rose-700 ring-rose-500/30 dark:bg-rose-500/28 dark:text-rose-200 dark:ring-rose-400/45",
  // palette-ok: bot face category color
  "bg-violet-500/15 text-violet-700 ring-violet-500/30 dark:bg-violet-500/28 dark:text-violet-200 dark:ring-violet-400/45",
] as const;

function botPaletteFor(name: string): string {
  const clean = name.trim().toLowerCase();
  if (clean.startsWith("cooper")) return BOT_AVATAR_PALETTES[0];
  if (clean.startsWith("uno")) return BOT_AVATAR_PALETTES[1];
  if (clean.startsWith("seer")) return BOT_AVATAR_PALETTES[2];
  let hash = 0;
  for (let i = 0; i < clean.length; i += 1) {
    hash = (hash * 31 + clean.charCodeAt(i)) >>> 0;
  }
  return BOT_AVATAR_PALETTES[hash % BOT_AVATAR_PALETTES.length]!;
}

const FACE_SIZE = { sm: "size-5", md: "size-7", lg: "size-14" } as const;
const FACE_EMOJI_SIZE = { sm: "text-[11px]", md: "text-sm", lg: "text-3xl" } as const;

/** A face already worked out (`botFace`): the drawn avatar or the emoji on its tone. */
export function BotFaceView(props: {
  readonly face: BotFace;
  readonly size?: "sm" | "md" | "lg" | undefined;
  readonly className?: string | undefined;
}) {
  const size = FACE_SIZE[props.size ?? "sm"];
  if (props.face.kind === "avatar") {
    return <BotAvatarArt name={props.face.avatar} className={cn(size, props.className)} />;
  }
  return (
    <AssistantAvatar
      emoji={props.face.emoji}
      tone={props.face.tone}
      className={cn(size, props.className)}
      emojiClassName={FACE_EMOJI_SIZE[props.size ?? "sm"]}
    />
  );
}

/**
 * A bot's face, the same everywhere (sidebar, Home's chips, the
 * conversation's header, its settings): the drawn avatar or emoji it picked,
 * else a drawn avatar from its id that no other loaded bot shows
 * (`botFace`). Callers that only know the name get the face of the loaded bot
 * with that name; anything that is not a bot keeps the color-coded letter.
 */
export function BotMonogram(props: {
  readonly name: string;
  /** `lg` is the big face on top of the bot's Settings. */
  readonly size?: "sm" | "md" | "lg";
  readonly className?: string;
  /** The bot itself, when the caller has it; else it is looked up by name. */
  readonly bot?: { readonly id: string; readonly emoji?: string | null } | null;
}) {
  const queryClient = useContext(QueryClientContext);
  const loaded = queryClient?.getQueryData<readonly BotProfile[]>(uno2QueryKeys.bots) ?? [];
  const bot = props.bot ?? loaded.find((item) => item.name === props.name) ?? null;
  if (bot) {
    return (
      <BotFaceView face={botFace(bot, loaded)} size={props.size} className={props.className} />
    );
  }
  const letter = props.name.trim().charAt(0).toUpperCase() || "B";
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-full font-semibold ring-1 ring-inset",
        botPaletteFor(props.name),
        props.size === "lg"
          ? "size-12 text-lg"
          : props.size === "md"
            ? "size-7 text-xs"
            : "size-5 text-[10px]",
        props.className,
      )}
    >
      {letter}
    </span>
  );
}

export const PRIMARY_BUTTON_CLASS =
  "inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-primary px-3 text-[13px] font-medium text-primary-foreground shadow-xs transition-colors hover:bg-primary/90 disabled:cursor-default disabled:opacity-40 [&_svg]:size-3.5";

export const QUIET_BUTTON_CLASS =
  "inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border bg-transparent px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/60 disabled:cursor-default disabled:opacity-40 [&_svg]:size-3.5";

export function PrimaryButton({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...props} className={cn(PRIMARY_BUTTON_CLASS, className)} />;
}

export function QuietButton({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...props} className={cn(QUIET_BUTTON_CLASS, className)} />;
}

/** Borderless text action (`Steer`, `Regenerate`). */
export function TextAction({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:cursor-default disabled:opacity-50 [&_svg]:size-3",
        className,
      )}
    />
  );
}

/** Subtle `···` trigger for a `<Menu>`. */
export function MoreMenuTrigger(props: { readonly label: string; readonly testId?: string }) {
  return (
    <MenuTrigger
      aria-label={props.label}
      data-testid={props.testId}
      className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground data-[popup-open]:bg-muted/60"
    >
      <MoreHorizontalIcon className="size-4" />
    </MenuTrigger>
  );
}

/** A small status dot: green for good, amber for attention, grey for off. */
export function StatusDot(props: { readonly tone: "ok" | "attention" | "off" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-1.5 shrink-0 rounded-full",
        props.tone === "ok"
          ? "bg-success"
          : props.tone === "attention"
            ? "bg-warning"
            : "bg-muted-foreground/40",
      )}
    />
  );
}
