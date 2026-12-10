/**
 * Schedules (`/automations` in Work 2.0) — everything bots start by
 * themselves, grouped by bot, with Run now and an on/off switch. Older
 * automations that live on a computer fold into one collapsed section at the
 * bottom; the full old screen stays reachable at `/automations?legacy=1`.
 *
 * @module components/uno2/Uno2SchedulesView
 */
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import { useAssistantTeam } from "../assistants/useAssistantTeam";
import { useAutomationsAcross } from "../automations/useAutomations";
import type { BotProfile } from "../../uno2/types";
import { useAllBotSchedules, useFluidBots } from "../../uno2/useUno2Data";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { NewScheduleDialog, ScheduleRow } from "./BotSchedules";
import { BotMonogram, TextAction, Uno2Page, Uno2PageHeader, Uno2Section } from "./uno2Layout";

function LegacyAutomations() {
  const [open, setOpen] = useState(false);
  const team = useAssistantTeam();
  const members = useMemo(() => team.filter((member) => !member.revoked), [team]);
  const environmentIds = useMemo(
    () => [...new Set(members.map((member) => member.environmentId))].toSorted(),
    [members],
  );
  const perComputer = useAutomationsAcross(environmentIds);
  const automations = useMemo(
    () =>
      perComputer.flatMap((entry) =>
        (entry.data?.available ? entry.data.automations : []).map((automation) => ({
          automation,
          computer:
            members.find((member) => member.environmentId === entry.environmentId)?.computerLabel ??
            "Computer",
        })),
      ),
    [members, perComputer],
  );
  if (automations.length === 0) return null;

  return (
    <section className="flex flex-col gap-2.5" data-testid="schedules-legacy">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="flex h-5 cursor-pointer items-center gap-1.5 px-1 text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronRightIcon className={cn("size-3 transition-transform", open && "rotate-90")} />
        On your computers · {automations.length}
      </button>
      {open ? (
        <>
          <div className="overflow-hidden rounded-xl border border-border bg-card divide-y divide-border">
            {automations.map(({ automation, computer }) => (
              <div
                key={`${automation.boxId}:${automation.id}`}
                className="flex items-center gap-3 px-5 py-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-foreground">{automation.name}</p>
                  <p className="truncate text-[13px] text-muted-foreground">
                    {automation.assistantName} · {computer}
                    {automation.enabled ? "" : " · paused"}
                  </p>
                </div>
              </div>
            ))}
          </div>
          <Link
            to="/automations"
            search={{ legacy: "1" }}
            className="px-1 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
          >
            Manage these on the computers screen
          </Link>
        </>
      ) : null}
    </section>
  );
}

export function Uno2SchedulesView() {
  const navigate = useNavigate();
  const { bots, isLoading } = useFluidBots();
  const groupsQuery = useAllBotSchedules(bots);
  const [dialogBot, setDialogBot] = useState<BotProfile | null>(null);
  const groups = groupsQuery.data ?? [];
  const withSchedules = groups.filter((group) => group.schedules.length > 0);

  const newSchedule =
    bots.length > 0 ? (
      <Menu>
        <MenuTrigger
          data-testid="schedules-new"
          className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-foreground px-3 text-[13px] font-medium text-background transition-colors hover:bg-foreground/90 [&_svg]:size-3.5"
        >
          <PlusIcon />
          New schedule
        </MenuTrigger>
        <MenuPopup align="end" side="bottom" className="min-w-44">
          {bots.map((bot) => (
            <MenuItem key={bot.id} onClick={() => setDialogBot(bot)}>
              <BotMonogram name={bot.name} />
              {bot.name}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
    ) : null;

  return (
    <Uno2Page
      testId="uno2-schedules-view"
      width="wide"
      overlay={
        dialogBot ? (
          <NewScheduleDialog
            open
            onOpenChange={(open) => {
              if (!open) setDialogBot(null);
            }}
            bot={dialogBot}
          />
        ) : null
      }
    >
      <Uno2PageHeader
        title="Schedules"
        description="What your bots start by themselves."
        action={newSchedule}
      />
      {isLoading || groupsQuery.isLoading ? null : withSchedules.length === 0 ? (
        <p
          className="pt-[6vh] text-center text-[15px] text-muted-foreground"
          data-testid="schedules-empty"
        >
          Nothing scheduled yet. Ask a bot: “every Friday, send me the digest”.
        </p>
      ) : (
        withSchedules.map((group) => (
          <Uno2Section
            key={group.bot.id}
            label={group.bot.name}
            testId={`schedules-bot-${group.bot.id}`}
            aside={
              <TextAction
                onClick={() =>
                  void navigate({
                    to: "/bots/$botId/settings",
                    params: { botId: group.bot.id },
                    search: { tab: "schedules" },
                  })
                }
              >
                Bot settings
              </TextAction>
            }
          >
            {group.schedules.map((schedule) => (
              <ScheduleRow key={schedule.id} schedule={schedule} botId={group.bot.id} />
            ))}
          </Uno2Section>
        ))
      )}
      <LegacyAutomations />
    </Uno2Page>
  );
}
