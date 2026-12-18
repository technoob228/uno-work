/**
 * Proactive Settings Panel (`ProactivitySettingsSection`) mounted inside
 * Settings → App → General, only with the `proactivity` feature flag on
 * (off by default: the uno-proactive service is not live yet).
 *
 * Clean, calm controls for:
 *   - Morning Brief hour (or Off)
 *   - Quiet Hours window
 *   - Primary Bot for Morning Brief & cross-bot digest
 *   - Telegram digest toggle
 *   - Clear reassurance badge stating that background proactivity runs strictly
 *     on a dedicated fast Uno AI model and NEVER consumes Claude / ChatGPT /
 *     Antigravity subscription limits.
 *
 * Zero colored side stripes; uses standard `Select` and `Switch` primitives.
 *
 * @module components/uno2/ProactivitySettingsSection
 */
import { ShieldCheckIcon } from "lucide-react";

import {
  useProactiveSettings,
  useUpdateProactiveSettings,
} from "../../uno2/proactive/useProactive";
import { useFluidBots } from "../../uno2/useUno2Data";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { Uno2Row, Uno2Section } from "./uno2Layout";

const BRIEF_HOUR_OPTIONS = [
  { value: "off", label: "Off" },
  { value: "7", label: "07:00" },
  { value: "8", label: "08:00" },
  { value: "9", label: "09:00" },
  { value: "10", label: "10:00" },
  { value: "11", label: "11:00" },
  { value: "12", label: "12:00" },
] as const;

const QUIET_HOURS_OPTIONS = [
  { value: "22:30-08:30", label: "22:30 – 08:30" },
  { value: "23:00-08:00", label: "23:00 – 08:00" },
  { value: "21:00-09:00", label: "21:00 – 09:00" },
  { value: "00:00-00:00", label: "Off" },
] as const;

export const PROACTIVE_REASSURANCE_TEXT =
  "Runs on a separate fast Uno AI model and never uses your Claude, ChatGPT or Antigravity limits";

export function ProactivitySettingsSection() {
  const settingsQuery = useProactiveSettings();
  const update = useUpdateProactiveSettings();
  const { data: botsData } = useFluidBots();
  const bots = botsData ?? [];
  const settings = settingsQuery.data?.settings;

  const briefValue = !settings || !settings.enabled ? "off" : String(settings.morning_brief_hour);
  const briefLabel =
    BRIEF_HOUR_OPTIONS.find((opt) => opt.value === briefValue)?.label ?? `${briefValue}:00`;

  const quietKey = settings
    ? `${settings.quiet_hours.start}-${settings.quiet_hours.end}`
    : "22:30-08:30";
  const quietLabel =
    QUIET_HOURS_OPTIONS.find((opt) => opt.value === quietKey)?.label ??
    `${settings?.quiet_hours.start ?? "22:30"} – ${settings?.quiet_hours.end ?? "08:30"}`;

  const primaryBotId = settings?.primary_bot_id || bots[0]?.id || "";
  const primaryBotLabel =
    bots.find((b) => b.id === primaryBotId)?.name ?? (bots[0]?.name || "Main bot");

  const save = (patch: Parameters<typeof update.mutateAsync>[0]) => {
    void update.mutateAsync(patch).catch(() => {
      toastManager.add({ type: "error", title: "Couldn't save proactivity settings" });
    });
  };

  return (
    <Uno2Section label="Proactivity" testId="settings-proactivity-section">
      <Uno2Row
        variant="setting"
        title="Morning brief"
        description="One short summary across your bots when something important came in overnight."
        trailing={
          <Select
            value={briefValue}
            disabled={update.isPending}
            onValueChange={(value) => {
              if (!value) return;
              if (value === "off") {
                save({ enabled: false });
              } else {
                const hour = Number.parseInt(value, 10);
                if (Number.isFinite(hour)) {
                  save({ enabled: true, morning_brief_hour: hour, morning_brief_minute: 0 });
                }
              }
            }}
          >
            <SelectTrigger
              className="w-full sm:w-44"
              aria-label="Morning brief time"
              data-testid="proactivity-brief-hour"
            >
              <SelectValue>{briefLabel}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {BRIEF_HOUR_OPTIONS.map((opt) => (
                <SelectItem hideIndicator key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />

      <Uno2Row
        variant="setting"
        title="Quiet hours"
        description="Non-urgent bot messages wait in Review instead of pinging you."
        trailing={
          <Select
            value={quietKey}
            disabled={update.isPending}
            onValueChange={(value) => {
              if (!value) return;
              const [start, end] = value.split("-");
              if (start && end) save({ quiet_hours: { start, end } });
            }}
          >
            <SelectTrigger
              className="w-full sm:w-44"
              aria-label="Quiet hours"
              data-testid="proactivity-quiet-hours"
            >
              <SelectValue>{quietLabel}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {QUIET_HOURS_OPTIONS.map((opt) => (
                <SelectItem hideIndicator key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />

      {bots.length > 0 ? (
        <Uno2Row
          variant="setting"
          title="Main bot for summaries"
          description="The morning brief and the daily digest go to this bot's chat."
          trailing={
            <Select
              value={primaryBotId}
              disabled={update.isPending}
              onValueChange={(value) => {
                if (value) save({ primary_bot_id: value });
              }}
            >
              <SelectTrigger
                className="w-full sm:w-44"
                aria-label="Main bot"
                data-testid="proactivity-primary-bot"
              >
                <SelectValue>{primaryBotLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {bots.map((bot) => (
                  <SelectItem hideIndicator key={bot.id} value={bot.id}>
                    {bot.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      ) : null}

      <Uno2Row
        variant="setting"
        title="Also send the brief to Telegram"
        description="A short copy goes to the main bot's Telegram."
        trailing={
          <Switch
            checked={Boolean(settings?.telegram_brief_enabled)}
            disabled={update.isPending}
            aria-label="Also send the brief to Telegram"
            data-testid="proactivity-telegram-digest"
            onCheckedChange={(checked) => save({ telegram_brief_enabled: Boolean(checked) })}
          />
        }
      />

      <div
        className="flex items-start gap-2.5 bg-muted/25 px-5 py-3 text-xs text-muted-foreground"
        data-testid="proactivity-reassurance-badge"
      >
        <ShieldCheckIcon className="mt-0.5 size-3.5 shrink-0 text-foreground/75" />
        <span>{PROACTIVE_REASSURANCE_TEXT}</span>
      </div>
    </Uno2Section>
  );
}
