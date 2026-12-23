/**
 * Cloud bot schedules: the `New schedule` dialog (Daily / Weekdays / Weekly at
 * a local time, or a custom cron) and the per-bot list with Run now, an
 * on/off switch and Delete. The service runs a UTC cron; the dialog shows the
 * UTC preview in one quiet line so nothing is a surprise.
 *
 * @module components/uno2/BotSchedules
 */
import { PlayIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import { botErrorText as errorText } from "../../uno2/botErrorText";
import {
  cronForTiming,
  describeCron,
  formatRelativeTime,
  formatScheduleTimezone,
  labelForTiming,
  type SchedulePreset,
  type ScheduleDraftTiming,
  scheduleWhen,
  WEEKDAY_NAMES,
} from "../../uno2/botSchedules.logic";
import type { BotProfile, BotSchedule } from "../../uno2/types";
import { useBotScheduleMutations } from "../../uno2/useUno2Data";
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
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { PrimaryButton, QuietButton } from "./uno2Layout";

const PRESETS: readonly { readonly id: SchedulePreset; readonly label: string }[] = [
  { id: "daily", label: "Daily" },
  { id: "weekdays", label: "Weekdays" },
  { id: "weekly", label: "Weekly" },
  { id: "custom", label: "Custom" },
];

const SELECT_CLASS =
  "h-9 rounded-lg border border-input bg-background px-2.5 text-sm text-foreground outline-none focus:border-foreground/25";

function localZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function NewScheduleDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly bot: Pick<BotProfile, "id" | "name" | "projects">;
}) {
  const { create } = useBotScheduleMutations(props.bot.id);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [project, setProject] = useState("");
  const [timing, setTiming] = useState<ScheduleDraftTiming>({
    preset: "weekdays",
    time: "09:00",
    weekday: 1,
    customCron: "0 9 * * 1-5",
  });

  const cron = useMemo(() => cronForTiming(timing), [timing]);
  const valid = Boolean(name.trim() && prompt.trim() && cron);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid || !cron) return;
    try {
      await create.mutateAsync({
        name: name.trim(),
        prompt: prompt.trim(),
        cron,
        timezone: localZone(),
        label: timing.preset === "custom" ? describeCron(cron) : labelForTiming(timing),
        enabled: true,
        ...(project ? { project } : {}),
      });
      toastManager.add({ type: "success", title: `“${name.trim()}” will repeat` });
      props.onOpenChange(false);
      setName("");
      setPrompt("");
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Recurring task not saved",
        description: errorText(error),
      });
    }
  };

  const patch = (next: Partial<ScheduleDraftTiming>) => setTiming((prev) => ({ ...prev, ...next }));

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-[480px]" data-testid="new-schedule-dialog">
        <DialogHeader>
          <DialogTitle>New recurring task</DialogTitle>
          <DialogDescription>
            {props.bot.name} starts this task on its own, at the time you pick.
          </DialogDescription>
        </DialogHeader>
        <form
          id="uno2-new-schedule-form"
          className="flex flex-col gap-4 px-6 pb-5"
          onSubmit={(event) => void submit(event)}
        >
          <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
            Name
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Weekly digest"
              data-testid="schedule-name"
            />
          </label>
          <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
            What to do
            <Textarea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="Collect what shipped this week and draft the digest"
              rows={3}
              data-testid="schedule-prompt"
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">When</span>
            <div className="grid grid-cols-4 gap-1 rounded-lg border border-border p-0.5">
              {PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={timing.preset === preset.id}
                  onClick={() => patch({ preset: preset.id })}
                  data-testid={`schedule-preset-${preset.id}`}
                  className={cn(
                    "h-7 cursor-pointer rounded-md text-[13px] transition-colors",
                    timing.preset === preset.id
                      ? "bg-muted font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            {timing.preset === "custom" ? (
              <Input
                value={timing.customCron}
                onChange={(event) => patch({ customCron: event.target.value })}
                placeholder="0 9 * * 1-5"
                aria-label="Cron, UTC"
                className="font-mono"
                data-testid="schedule-cron"
              />
            ) : (
              <div className="flex items-center gap-2">
                {timing.preset === "weekly" ? (
                  <select
                    aria-label="Day"
                    value={timing.weekday}
                    onChange={(event) => patch({ weekday: Number(event.target.value) })}
                    className={SELECT_CLASS}
                  >
                    {WEEKDAY_NAMES.map((day, index) => (
                      <option key={day} value={index}>
                        {day}
                      </option>
                    ))}
                  </select>
                ) : null}
                <input
                  type="time"
                  aria-label="Time"
                  value={timing.time}
                  onChange={(event) => patch({ time: event.target.value })}
                  className={SELECT_CLASS}
                  data-testid="schedule-time"
                />
              </div>
            )}
            <p className="text-xs text-muted-foreground" data-testid="schedule-preview">
              {cron
                ? timing.preset === "custom"
                  ? `Runs ${describeCron(cron).replace(/^Custom · /, "on cron ")}`
                  : `Runs ${labelForTiming(timing).replace(/^(Daily|Weekdays)/, (word) => word.toLowerCase())} (your local time)`
                : "Check the time"}
            </p>
          </div>

          {props.bot.projects.some((slug) => slug !== "*") ? (
            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              Project
              <select
                value={project}
                onChange={(event) => setProject(event.target.value)}
                className={SELECT_CLASS}
              >
                <option value="">Any project</option>
                {props.bot.projects
                  .filter((slug) => slug !== "*")
                  .map((slug) => (
                    <option key={slug} value={slug}>
                      {slug}
                    </option>
                  ))}
              </select>
            </label>
          ) : null}
        </form>
        <DialogFooter>
          <QuietButton onClick={() => props.onOpenChange(false)} disabled={create.isPending}>
            Cancel
          </QuietButton>
          <PrimaryButton
            type="submit"
            form="uno2-new-schedule-form"
            disabled={create.isPending || !valid}
            data-testid="schedule-save"
          >
            {create.isPending ? "Saving…" : "Save"}
          </PrimaryButton>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** One schedule row: name, when, what it does, last run; Run now, switch, delete. */
export function ScheduleRow(props: {
  readonly schedule: BotSchedule;
  readonly botId: string;
  readonly caption?: string;
}) {
  const { schedule } = props;
  const { update, remove, runNow } = useBotScheduleMutations(props.botId);
  const busy = update.isPending || remove.isPending || runNow.isPending;

  const run = async () => {
    try {
      await runNow.mutateAsync({ scheduleId: schedule.id, botId: props.botId });
      toastManager.add({ type: "success", title: `Started “${schedule.name}”` });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't start it",
        description: errorText(error),
      });
    }
  };

  const lastRun = formatRelativeTime(schedule.last_run_at, Date.now());
  const when = scheduleWhen(schedule);
  const remoteZone = formatScheduleTimezone(schedule.timezone);
  const whenLine = [
    when || null,
    remoteZone && !when.toLowerCase().includes(remoteZone.toLowerCase()) ? remoteZone : null,
    lastRun ? `last run ${lastRun}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      className="group flex items-start gap-3 px-5 py-3.5"
      data-testid={`schedule-row-${schedule.id}`}
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground">
          {schedule.name}
          {props.caption ? (
            <span className="font-normal text-muted-foreground"> · {props.caption}</span>
          ) : null}
        </p>
        {whenLine ? <p className="mt-0.5 text-[13px] text-muted-foreground">{whenLine}</p> : null}
        <p className="mt-1 line-clamp-2 text-[13px] leading-snug text-foreground/75">
          {schedule.prompt}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => void run()}
          data-testid={`schedule-run-${schedule.id}`}
          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:cursor-default [&_svg]:size-3"
        >
          <PlayIcon />
          Run now
        </button>
        <button
          type="button"
          aria-label={`Delete ${schedule.name}`}
          disabled={busy}
          onClick={() => void remove.mutateAsync({ scheduleId: schedule.id, botId: props.botId })}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground opacity-0 transition hover:bg-muted/60 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
        >
          <Trash2Icon className="size-3.5" />
        </button>
        <Switch
          checked={schedule.enabled}
          aria-label={schedule.enabled ? `Pause ${schedule.name}` : `Resume ${schedule.name}`}
          disabled={busy}
          onCheckedChange={(checked) =>
            void update.mutateAsync({
              scheduleId: schedule.id,
              botId: props.botId,
              patch: { enabled: Boolean(checked) },
            })
          }
          data-testid={`schedule-toggle-${schedule.id}`}
        />
      </div>
    </div>
  );
}
