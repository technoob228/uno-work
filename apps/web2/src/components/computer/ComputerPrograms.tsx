/**
 * The desktop's programs: a grid of icons, like a phone's home screen or
 * macOS Launchpad. Built-in programs first (Uno, Files, Terminal, App Store),
 * then everything on the computer — apps the person made or installed, and
 * whatever the daemon found running (a VPN in docker, a service, a web page on
 * a port).
 *
 * A click opens the program: its address in a new tab when it has one the
 * browser can reach, otherwise its details, where "Show on the internet",
 * Start and Stop live.
 *
 * Found programs the person hid ("Hide from Home") are listed under the grid,
 * each with "Show on Home" to put it back.
 */
import type { UnoMachineApp, UnoMachineApps } from "@t3tools/contracts";
import { usePins } from "../../navigation/usePins";
import {
  AudioLinesIcon,
  BarChart3Icon,
  CalendarIcon,
  DatabaseIcon,
  FolderIcon,
  FolderOpenIcon,
  GlobeIcon,
  HardDriveIcon,
  ListChecksIcon,
  MessageSquareIcon,
  NotebookPenIcon,
  PinIcon,
  PinOffIcon,
  SettingsIcon,
  LayoutGridIcon,
  ShoppingBagIcon,
  SparklesIcon,
  SquareTerminalIcon,
  TriangleAlertIcon,
  WalletIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { appPrimaryAction, type AppPrimaryAction } from "./appPrimaryAction";
import { logoSources } from "./appStoreModel";
import { useStartingAppId } from "./useAppPrimaryAction";
import type { ProgramStatus, ProgramTile } from "./programModel";
import { isNotetakerTile, NOTETAKER_NAME } from "./notetakerApp";
import type { NotetakerBuiltIn } from "./NotetakerBuiltIn";

/** A tile's tooltip: "Open Files & documents (Nextcloud)", "Fix Chat with Uno"… */
export function primaryActionTitle(tile: ProgramTile, action: AppPrimaryAction): string {
  const name = tile.product ? `${tile.name} (${tile.product})` : tile.name;
  switch (action.kind) {
    case "open":
      return `Open ${name}`;
    case "openOnComputer":
      return `Open ${name} — in the computer's browser`;
    case "settings":
      return `${name} — runs without a window. Click for its settings`;
    case "telegram":
      return `Open ${name} in Telegram`;
    case "token":
      return `${name} — waiting for its Telegram token`;
    case "start":
      return `Start ${name}`;
    case "fix":
      return `Fix ${name} with Uno`;
    case "installing":
      return `${name} — installing…`;
    case "asleep":
      return `${name} — asleep with the computer`;
  }
}

/**
 * What an app's caption says about its state — only when it isn't simply
 * there to use. Misha 16.10: dots and badges on the icons looked dirty, so the
 * icon stays clean like on a PC and the state is a word under the name.
 */
export const STATUS_NOTE: Record<ProgramStatus, { text: string; className: string } | null> = {
  running: null,
  unknown: null,
  stopped: { text: "Stopped", className: "text-muted-foreground" },
  installing: { text: "Installing…", className: "text-muted-foreground" },
  failed: { text: "Didn't start", className: "text-destructive-foreground" },
  asleep: { text: "Asleep", className: "text-muted-foreground" },
};

/** Chips under a tile: only what a click can't say — a token to add, a fix, an install, a start under way. */
const CHIP_KINDS: ReadonlySet<AppPrimaryAction["kind"]> = new Set(["token", "fix", "installing"]);

const TILE_COLORS = [
  "from-sky-500 to-indigo-600",
  "from-emerald-500 to-teal-600",
  "from-amber-400 to-orange-500",
  "from-rose-500 to-pink-600",
  "from-violet-500 to-purple-600",
  "from-cyan-500 to-blue-600",
];

function colorFor(name: string): string {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return TILE_COLORS[hash % TILE_COLORS.length]!;
}

const APP_TYPE_VISUALS: ReadonlyArray<{
  readonly match: RegExp;
  readonly icon: typeof GlobeIcon;
  readonly gradient: string;
}> = [
  {
    match: /\b(bench|metric|analytic|monitor|grafana|status|dashboard|chart|stats|report)\b|бенчмарк|метрик|отч[её]т|монитор/i,
    icon: BarChart3Icon,
    gradient: "from-sky-500 to-blue-600",
  },
  {
    match: /\b(task|board|kanban|tracker|todo|linear|issue|sprint|plan)\b|задач|трекер|доск/i,
    icon: ListChecksIcon,
    gradient: "from-emerald-500 to-teal-600",
  },
  {
    match: /\b(note|notetaker|doc|wiki|notebook|journal|memo|reader|book)\b|заметк|док/i,
    icon: NotebookPenIcon,
    gradient: "from-amber-400 to-orange-500",
  },
  {
    match: /\b(chat|bot|mail|inbox|telegram|slack|messenger|support|forum)\b|чат|бот|почт/i,
    icon: MessageSquareIcon,
    gradient: "from-violet-500 to-purple-600",
  },
  {
    match: /\b(audio|voice|video|media|stream|camera|music|call|record|podcast)\b|голос|звонк|видео/i,
    icon: AudioLinesIcon,
    gradient: "from-rose-500 to-pink-600",
  },
  {
    match: /\b(db|database|postgres|sql|redis|storage|drive|vault|backup|files?)\b|баз|диск|файл/i,
    icon: DatabaseIcon,
    gradient: "from-indigo-500 to-blue-600",
  },
  {
    match: /\b(calendar|schedule|time|clock|cron|timer|agenda)\b|календар|расписан/i,
    icon: CalendarIcon,
    gradient: "from-orange-500 to-rose-500",
  },
  {
    match: /\b(finance|billing|pay|shop|store|wallet|crm|invoice|sales)\b|финанс|оплат/i,
    icon: WalletIcon,
    gradient: "from-teal-500 to-emerald-600",
  },
  {
    match: /\b(term|terminal|shell|code|ide|git|dev|api|sdk|cli|proxy|server|studio)\b|терминал|код/i,
    icon: SquareTerminalIcon,
    gradient: "from-slate-700 to-zinc-900",
  },
  {
    match: /\b(hub|portal|web|site|browser|net|search|landing)\b|сайт|хаб|портал/i,
    icon: GlobeIcon,
    gradient: "from-cyan-500 to-sky-600",
  },
];

function appTypeVisual(name: string) {
  return APP_TYPE_VISUALS.find((entry) => entry.match.test(name)) ?? null;
}

function appMonogram(name: string): string {
  const words = name
    .trim()
    .split(/[\s·\-_/]+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
  if (words.length >= 2) {
    const first = Array.from(words[0]!)[0] ?? "";
    const second = Array.from(words[1]!)[0] ?? "";
    return `${first}${second}`.toUpperCase();
  }
  return Array.from(name.trim())[0]?.toUpperCase() ?? "?";
}

export function ProgramIcon({
  name,
  icon,
  iconImage,
  templateId = null,
  className,
}: {
  name: string;
  icon: string | null;
  iconImage: string | null;
  /**
   * The App Store catalog id: when the address the computer passed on is
   * missing or doesn't load, try the console's logo by id (svg, png) — as in
   * the App Store — before the emoji.
   */
  templateId?: string | null | undefined;
  className?: string;
}) {
  const sources = templateId
    ? logoSources({ id: templateId, iconUrl: iconImage })
    : iconImage
      ? [iconImage]
      : [];
  const key = sources.join(" ");
  // Which source failed last, per source list: a new list starts over.
  const [failed, setFailed] = useState<{ key: string; count: number }>({ key, count: 0 });
  const attempt = failed.key === key ? failed.count : 0;
  const src = sources[attempt];
  // The caller's className goes last so a small icon (sidebar rows, the app
  // bar) can shrink the glyph too, not only the box.
  const base =
    "flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl shadow-sm ring-1 ring-black/5 dark:ring-white/10";
  if (src) {
    // App Store logos (served by Uno) are brand marks: whole, on white, with air.
    // The air is the logo's own size, not padding: a percentage padding counts
    // from the PARENT's width, so in a wide bar (the app's header) the 28 px
    // icon grew into a white box half the screen wide (Misha 17.10, Notetaker).
    const logo = src.includes("/api/v1/apps/icons/");
    return (
      <span className={cn(base, logo ? "bg-white" : "bg-card", className)}>
        <img
          key={src}
          src={src}
          alt=""
          className={cn(logo ? "size-[64%] object-contain" : "size-full object-cover")}
          draggable={false}
          onError={() => setFailed({ key, count: attempt + 1 })}
        />
      </span>
    );
  }
  if (icon) {
    return (
      <span
        className={cn(
          base,
          "bg-gradient-to-br from-muted/60 to-card text-[1.75rem] leading-none",
          className,
        )}
      >
        {icon}
      </span>
    );
  }
  const visual = appTypeVisual(name);
  if (visual) {
    const Glyph = visual.icon;
    return (
      <span
        className={cn(
          base,
          "bg-gradient-to-br text-white",
          visual.gradient,
          className,
        )}
      >
        <Glyph aria-hidden className="size-[56%] stroke-[2]" />
      </span>
    );
  }
  const monogram = appMonogram(name);
  return (
    <span
      className={cn(
        base,
        "bg-gradient-to-br font-semibold tracking-tight text-white",
        monogram.length > 1 ? "text-base" : "text-xl",
        colorFor(name),
        className,
      )}
    >
      {monogram}
    </span>
  );
}

/** Soft colours of the primary-action chip, by what it does. */
const ACTION_CHIP: Record<AppPrimaryAction["kind"], string> = {
  open: "bg-primary/10 text-primary",
  openOnComputer: "bg-primary/10 text-primary",
  settings: "bg-muted text-muted-foreground",
  telegram: "bg-sky-500/10 text-sky-600 dark:text-sky-400",
  token: "bg-warning/10 text-warning-foreground",
  start: "bg-primary/10 text-primary",
  fix: "bg-destructive/10 text-destructive-foreground",
  installing: "bg-muted text-muted-foreground",
  asleep: "bg-muted text-muted-foreground",
};

/**
 * The app's one primary action, spelled under its tile ("Start", "Fix with
 * Uno"). The tile itself is the button; "Open" goes without saying — tapping
 * an app opens it, like on a phone — so only the other actions show a chip.
 */
export function ActionChip({
  action,
  busy = false,
  className,
}: {
  action: AppPrimaryAction;
  busy?: boolean;
  className?: string;
}) {
  // A click opens it (starts it, opens its settings, Telegram): nothing to
  // spell under the tile — the caption says "Stopped" when it is.
  if (!CHIP_KINDS.has(action.kind) && !(busy && action.kind === "start")) return null;
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1 truncate rounded-full px-2 py-0.5 text-[10.5px] leading-tight font-medium",
        ACTION_CHIP[action.kind],
        className,
      )}
      data-testid="program-primary-action"
      data-action={action.kind}
    >
      {busy || action.kind === "installing" ? <Spinner className="size-2.5 shrink-0" /> : null}
      <span className="truncate">
        {busy && action.kind === "start" ? "Starting…" : action.label}
      </span>
    </span>
  );
}

/**
 * A chip that isn't one of an app's primary actions — a built-in that installs
 * from the store ("Add", "Installing…", "Retry", Uno Notetaker). Same look.
 */
export function TileChip({
  label,
  busy,
  className,
}: {
  label: string;
  busy: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1 truncate rounded-full px-2 py-0.5 text-[10.5px] leading-tight font-medium",
        busy ? ACTION_CHIP.installing : ACTION_CHIP.open,
        className,
      )}
      data-testid="program-tile-chip"
    >
      {busy ? <Spinner className="size-2.5 shrink-0" /> : null}
      <span className="truncate">{label}</span>
    </span>
  );
}

export function TileShell({
  label,
  caption,
  icon,
  status,
  online,
  disabled,
  onClick,
  onDetails,
  title,
  aiNote = null,
  aiWarning = null,
  small = false,
  action = null,
  actionBusy = false,
  chip = null,
  problem = false,
  pin,
  menu,
  captionWithStatus = false,
}: {
  /** Work 2.0: a status word ("Stopped") keeps the caption beside it ("Stopped · MacBook Pro"). */
  captionWithStatus?: boolean;
  /** An app's ⋯ (Work 2.0's Launchpad), on hover in place of the ⚙. */
  menu?: ReactNode;
  /** Pin to the sidebar's icon row, on hover like Settings. */
  pin?: { readonly pinned: boolean; readonly onToggle: () => void };
  /** The app's one primary action: a chip under the name (except "Open"). */
  action?: AppPrimaryAction | null;
  /** A built-in's own chip ("Add"), when it has no primary action of an app. */
  chip?: { readonly label: string; readonly busy: boolean } | null;
  /** The caption says something went wrong (red). */
  problem?: boolean;
  /** Its action is under way (starting). */
  actionBusy?: boolean;
  /** "Anyone with the link can use this app's AI — add sign-in": an amber mark. */
  aiWarning?: string | null;
  /** "Uses AI for answers · Uno AI · $0.40 of $10" — a small mark and a tooltip line. */
  aiNote?: string | null;
  /** Home's Apps widget: tighter, no caption. */
  small?: boolean;
  label: string;
  caption: string | null;
  icon: ReactNode;
  status?: ProgramStatus;
  online?: boolean;
  disabled?: boolean;
  onClick: () => void;
  onDetails?: () => void;
  title?: string;
}) {
  const note = status ? STATUS_NOTE[status] : null;
  return (
    <li className="group relative">
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        onContextMenu={
          onDetails
            ? (event) => {
                event.preventDefault();
                onDetails();
              }
            : undefined
        }
        title={[title ?? label, aiNote, aiWarning ? `⚠ ${aiWarning} (Settings → Apps)` : null]
          .filter(Boolean)
          .join("\n")}
        className={cn(
          "flex w-full flex-col items-center rounded-2xl px-1 text-center outline-hidden transition-colors",
          // Room above the icon for the "on the internet" badge, so a card edge
          // never cuts it.
          small ? "gap-1.5 pt-2.5 pb-1.5" : "gap-2 pt-3 pb-2",
          "hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring",
          "disabled:cursor-default disabled:opacity-55 disabled:hover:bg-transparent",
        )}
      >
        <span className="relative transition-transform duration-150 group-hover:-translate-y-0.5">
          {icon}
          {aiWarning ? (
            <span
              className="absolute -top-1 -left-1 flex size-4 items-center justify-center rounded-full bg-amber-500 text-white shadow-sm ring-1 ring-background"
              aria-label={aiWarning}
              data-testid="program-ai-warning"
            >
              <TriangleAlertIcon className="size-2.5" />
            </span>
          ) : null}
        </span>
        <span
          className={cn(
            "w-full truncate text-foreground",
            small ? "text-[11.5px]" : "text-xs font-medium",
          )}
        >
          {label}
        </span>
        {(caption || note) && !small ? (
          <span
            className={cn(
              "-mt-1.5 inline-flex w-full items-center justify-center gap-1 truncate text-[11px]",
              note
                ? note.className
                : problem
                  ? "text-destructive-foreground"
                  : "text-muted-foreground",
            )}
            data-testid={online ? "program-online-badge" : undefined}
          >
            {online ? <GlobeIcon className="size-3 shrink-0" aria-label="On the internet" /> : null}
            <span className="truncate">
              {note
                ? captionWithStatus && caption
                  ? `${note.text} · ${caption}`
                  : note.text
                : caption}
            </span>
          </span>
        ) : null}
        {action ? <ActionChip action={action} busy={actionBusy} className="-mt-0.5" /> : null}
        {chip ? <TileChip label={chip.label} busy={chip.busy} className="-mt-0.5" /> : null}
      </button>
      {menu ? (
        <span
          className="absolute top-1 right-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 has-[[data-popup-open]]:opacity-100 max-md:opacity-100"
          data-testid="program-menu"
        >
          {menu}
        </span>
      ) : onDetails ? (
        <Button
          size="icon-xs"
          variant="ghost"
          className="absolute top-1 right-1 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100"
          aria-label={`${label} settings`}
          title="Settings"
          onClick={onDetails}
          data-testid="program-settings"
        >
          <SettingsIcon />
        </Button>
      ) : null}
      {pin ? (
        <Button
          size="icon-xs"
          variant="ghost"
          className={cn(
            "absolute top-1 left-1 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100",
            pin.pinned ? "opacity-100" : "opacity-0",
          )}
          aria-label={`${pin.pinned ? "Unpin" : "Pin"} ${label}`}
          aria-pressed={pin.pinned}
          title={pin.pinned ? "Unpin from the sidebar" : "Pin to the sidebar"}
          onClick={pin.onToggle}
          data-testid="program-pin"
        >
          {pin.pinned ? <PinOffIcon /> : <PinIcon />}
        </Button>
      ) : null}
    </li>
  );
}

export function BuiltInIcon({
  children,
  className,
  small = false,
}: {
  children: ReactNode;
  className: string;
  small?: boolean;
}) {
  return (
    <span
      className={cn(
        "flex items-center justify-center text-white shadow-sm ring-1 ring-black/5 dark:ring-white/10",
        small ? "size-11 rounded-[14px] [&_svg]:size-5" : "size-14 rounded-2xl [&_svg]:size-7",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Uno Notetaker's icon among the built-ins (a sound wave, like a call). */
export function NotetakerBuiltInIcon({ small = false }: { small?: boolean }) {
  return (
    <BuiltInIcon small={small} className="bg-gradient-to-br from-rose-400 to-orange-500">
      <AudioLinesIcon />
    </BuiltInIcon>
  );
}

/** Uno Notetaker among the built-ins: Add, its progress, then the app itself. */
export function NotetakerTile({
  notetaker,
  small = false,
}: {
  notetaker: NotetakerBuiltIn;
  /** Home's Apps widget. */
  small?: boolean;
}) {
  const { view } = notetaker;
  const installed = notetaker.state.kind === "installed" ? notetaker.state.tile : null;
  return (
    <TileShell
      small={small}
      label={NOTETAKER_NAME}
      caption={installed && installed.status !== "running" ? null : view.caption}
      {...(installed ? { status: installed.status, online: installed.online } : {})}
      problem={view.problem}
      title={view.title}
      disabled={view.disabled}
      chip={view.chip}
      icon={<NotetakerBuiltInIcon small={small} />}
      onClick={notetaker.onClick}
      {...(notetaker.onDetails ? { onDetails: notetaker.onDetails } : {})}
    />
  );
}

/** The computer's apps without the ones a built-in tile already stands for. */
export function withoutBuiltInTiles(
  tiles: ReadonlyArray<ProgramTile>,
  builtIns: Pick<BuiltInPrograms, "notetaker">,
): ReadonlyArray<ProgramTile> {
  return builtIns.notetaker ? tiles.filter((tile) => !isNotetakerTile(tile)) : tiles;
}

export interface BuiltInPrograms {
  readonly onNewChat: () => void;
  readonly onChatInFolder: () => void;
  /** Null until the Files app ships in this build. */
  readonly onFiles: (() => void) | null;
  /** Uno Drive (Made by Uno); null when this computer isn't on an Uno account. */
  readonly onDrive?: (() => void) | null | undefined;
  /** Uno Notetaker (Made by Uno, from the store); absent where it isn't offered. */
  readonly notetaker?: NotetakerBuiltIn | undefined;
  readonly onTerminal: () => void;
  readonly onAppStore: (() => void) | null;
  readonly appStoreHint: string | null;
}

export function ComputerPrograms({
  builtIns,
  showBuiltIns,
  tiles,
  machineApps,
  loading,
  onOpenTile,
  onTileDetails,
  hidden = [],
  unhidingId = null,
  onUnhide,
}: {
  builtIns: BuiltInPrograms;
  /** False when looking at another cloud computer: the launchers act on this machine. */
  showBuiltIns: boolean;
  tiles: ReadonlyArray<ProgramTile>;
  machineApps: UnoMachineApps | undefined;
  loading: boolean;
  onOpenTile: (tile: ProgramTile) => void;
  onTileDetails: (tile: ProgramTile) => void;
  /** Found programs hidden from the home screen. */
  hidden?: ReadonlyArray<UnoMachineApp>;
  unhidingId?: string | null;
  onUnhide?: (appId: string) => void;
}) {
  const startingId = useStartingAppId();
  const pins = usePins();
  return (
    <section className="flex flex-col gap-3" aria-labelledby="programs-heading">
      <header className="flex flex-wrap items-center gap-2">
        <h2 id="programs-heading" className="text-sm font-semibold text-foreground">
          Programs
        </h2>
        {showBuiltIns ? (
          <div className="ml-auto flex items-center gap-1">
            <Button size="xs" variant="outline" onClick={builtIns.onChatInFolder}>
              <FolderOpenIcon />
              Start a chat in a folder…
            </Button>
          </div>
        ) : null}
      </header>

      <ul className="grid grid-cols-3 gap-1 sm:grid-cols-4 md:grid-cols-6" aria-label="Programs">
        {showBuiltIns ? (
          <>
            <TileShell
              label="Uno"
              caption="New chat"
              title="Start a new chat with Uno"
              icon={
                <BuiltInIcon className="bg-gradient-to-br from-primary to-primary/70">
                  <SparklesIcon />
                </BuiltInIcon>
              }
              onClick={builtIns.onNewChat}
            />
            <TileShell
              label="Files"
              caption={builtIns.onFiles ? "Your folders" : "Coming soon"}
              disabled={builtIns.onFiles === null}
              icon={
                <BuiltInIcon className="bg-gradient-to-br from-sky-400 to-blue-600">
                  <FolderIcon />
                </BuiltInIcon>
              }
              onClick={() => builtIns.onFiles?.()}
            />
            {builtIns.onDrive !== undefined ? (
              <TileShell
                label="Uno Drive"
                caption={builtIns.onDrive ? "Cloud storage" : "Needs your Uno account"}
                title="Uno Drive — your Cloud storage, also from Telegram. Made by Uno."
                disabled={builtIns.onDrive === null}
                icon={
                  <BuiltInIcon className="bg-gradient-to-br from-sky-400 to-indigo-600">
                    <HardDriveIcon />
                  </BuiltInIcon>
                }
                onClick={() => builtIns.onDrive?.()}
              />
            ) : null}
            {builtIns.notetaker ? <NotetakerTile notetaker={builtIns.notetaker} /> : null}
            <TileShell
              label="Terminal"
              caption="Command line"
              icon={
                <BuiltInIcon className="bg-gradient-to-br from-zinc-700 to-zinc-900">
                  <SquareTerminalIcon />
                </BuiltInIcon>
              }
              onClick={builtIns.onTerminal}
            />
            <TileShell
              label="App Store"
              caption={builtIns.appStoreHint ?? "Add apps"}
              disabled={builtIns.onAppStore === null}
              icon={
                <BuiltInIcon className="bg-gradient-to-br from-fuchsia-500 to-violet-600">
                  <ShoppingBagIcon />
                </BuiltInIcon>
              }
              onClick={() => builtIns.onAppStore?.()}
            />
          </>
        ) : null}

        {(showBuiltIns ? withoutBuiltInTiles(tiles, builtIns) : tiles).map((tile) => {
          const action = appPrimaryAction(tile);
          return (
            <TileShell
              key={tile.key}
              label={tile.name}
              caption={tile.caption}
              status={tile.status}
              online={tile.online}
              title={primaryActionTitle(tile, action)}
              action={action}
              actionBusy={startingId !== null && startingId === tile.machineApp?.id}
              aiNote={tile.aiNote ?? null}
              aiWarning={tile.aiWarning ?? null}
              icon={
                <ProgramIcon
                  name={tile.name}
                  icon={tile.icon}
                  iconImage={tile.iconImage}
                  templateId={tile.templateId}
                />
              }
              onClick={() => onOpenTile(tile)}
              onDetails={() => onTileDetails(tile)}
              {...(tile.openUrl
                ? {
                    pin: {
                      pinned: pins.isPinned("app", tile.openUrl),
                      onToggle: () =>
                        pins.toggle({
                          kind: "app",
                          title: tile.name,
                          target: tile.openUrl!,
                          icon: tile.icon,
                        }),
                    },
                  }
                : {})}
            />
          );
        })}

        {loading && !machineApps
          ? [0, 1].map((i) => (
              <li key={`skeleton-${i}`} className="flex flex-col items-center gap-2 pt-3">
                <Skeleton className="size-14 rounded-2xl" />
                <Skeleton className="h-3 w-12" />
              </li>
            ))
          : null}
      </ul>

      <ProgramsFootnote
        machineApps={machineApps}
        empty={tiles.length === 0}
        hidden={hidden}
        unhidingId={unhidingId}
        onUnhide={onUnhide}
      />
    </section>
  );
}

function ProgramsFootnote({
  machineApps,
  empty,
  hidden,
  unhidingId,
  onUnhide,
}: {
  machineApps: UnoMachineApps | undefined;
  empty: boolean;
  hidden: ReadonlyArray<UnoMachineApp>;
  unhidingId: string | null;
  onUnhide: ((appId: string) => void) | undefined;
}) {
  if (!machineApps) return null;
  return (
    <div className="flex flex-col gap-1.5 rounded-2xl bg-muted/30 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
      <p className="flex items-start gap-2">
        <LayoutGridIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
        <span>
          {empty && hidden.length === 0
            ? "Nothing else runs here yet. "
            : "Everything that runs on the computer shows up here by itself — a VPN, a bot, a site. "}
          Ask Uno to make you an app and it appears here too; apps can also be registered in{" "}
          <code className="rounded bg-muted px-1 font-mono text-[11px]">
            {machineApps.manifestDir}
          </code>
          .
        </span>
      </p>
      {onUnhide ? (
        <HiddenPrograms
          hidden={hidden}
          unhidingId={unhidingId}
          onUnhide={onUnhide}
          className="pl-5.5"
        />
      ) : null}
      {machineApps.warnings.length > 0 ? (
        <details className="pl-5.5">
          <summary className="cursor-pointer select-none">
            {machineApps.warnings.length === 1
              ? "1 app file couldn't be read"
              : `${machineApps.warnings.length} app files couldn't be read`}
          </summary>
          <ul className="mt-1 list-disc pl-4 font-mono text-[11px]">
            {machineApps.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/**
 * Found programs the person hid ("Hide from Home"), each with "Show on Home" —
 * under the Programs grid and under Home's Apps widget.
 */
export function HiddenPrograms({
  hidden,
  unhidingId,
  onUnhide,
  className,
  appWords = false,
}: {
  hidden: ReadonlyArray<UnoMachineApp>;
  unhidingId: string | null;
  onUnhide: (appId: string) => void;
  className?: string;
  /** Work 2.0: "Hidden apps" / "Show again", the same words as the sidebar's Hide. */
  appWords?: boolean;
}) {
  if (hidden.length === 0) return null;
  return (
    <details className={className} data-testid="hidden-programs">
      <summary className="cursor-pointer select-none">
        {appWords
          ? `Hidden apps · ${hidden.length}`
          : hidden.length === 1
            ? "1 program is hidden from Home"
            : `${hidden.length} programs are hidden from Home`}
      </summary>
      <ul className="mt-1.5 flex flex-col gap-1" aria-label="Hidden programs">
        {hidden.map((app) => (
          <li key={app.id} className="flex items-center gap-2">
            <ProgramIcon
              name={app.name}
              icon={app.icon}
              iconImage={app.iconImage}
              className="size-6 rounded-md text-sm shadow-none"
            />
            <span className="min-w-0 flex-1 truncate text-foreground">{app.name}</span>
            <span className="truncate text-[11px]">{app.detail}</span>
            <Button
              size="xs"
              variant="outline"
              disabled={unhidingId !== null}
              onClick={() => onUnhide(app.id)}
            >
              {unhidingId === app.id ? <Spinner className="size-3" /> : null}
              {appWords ? "Show again" : "Show on Home"}
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}
