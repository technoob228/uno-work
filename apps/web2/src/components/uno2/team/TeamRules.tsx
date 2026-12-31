/**
 * Access of a bot, seen from two sides: when its owner asks, and when the team
 * does. The second is there only where the bot service keeps such rules.
 *
 * @module components/uno2/team/TeamRules
 */
import {
  CableIcon,
  CalendarIcon,
  CloudIcon,
  FileTextIcon,
  GitPullRequestIcon,
  HardDriveIcon,
  HashIcon,
  LaptopIcon,
  MailIcon,
  SquareCheckBigIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { useSettings } from "../../../hooks/useSettings";
import { useVisibleComputers } from "../../../uno2/baseHosts";
import type { BotKnownPerson, BotProfile, BotTeam, BotTeamRule } from "../../../uno2/types";
import { botHandIdForComputer, classifyComputerForBot } from "../../../uno2/useUno2Computers";
import { useWorkConnectors } from "../../../uno2/useUno2Data";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import {
  buildBotConnectorChoices,
  isBotConnectorChoiceEnabled,
  ProjectChips,
  useSaveBot,
} from "../BotSettingsChoices";
import { computerAllowed } from "../botProfile.logic";
import { PlaceIcon } from "../talks/PlaceIcon";
import { talkPlaceKind } from "../talks/talks.logic";
import { useBotTalks } from "../talks/useBotTalks";
import { SegmentedTabs } from "../unifiedSettingsLayout";
import { Uno2IconTile, Uno2Row, Uno2Section } from "../uno2Layout";
import {
  NO_TEAM,
  parseTeamPersonId,
  RULE_WORDS,
  type RuleKind,
  ruleHint,
  ruleOf,
  RULES_OF,
  teamPeople,
  teamPersonDescription,
  teamServiceIconKind,
  teamServiceLabel,
  withPerson,
  withRule,
} from "./team.logic";

const SIDES = [
  { id: "me", label: "When I ask" },
  { id: "team", label: "When the team asks" },
] as const;

function ServiceIcon({ keyName, provider }: { readonly keyName: string; readonly provider: string }) {
  switch (teamServiceIconKind(keyName, provider)) {
    case "github":
      return <GitPullRequestIcon />;
    case "linear":
      return <SquareCheckBigIcon />;
    case "calendar":
      return <CalendarIcon />;
    case "mail":
      return <MailIcon />;
    case "drive":
      return <HardDriveIcon />;
    case "notion":
      return <FileTextIcon />;
    case "slack":
      return <HashIcon />;
    default:
      return <CableIcon />;
  }
}

/** `children`: what the bot may do for its owner. `team`: the person came for the other side. */
export function WhoAsks(props: {
  readonly bot: BotProfile;
  readonly team: boolean;
  readonly children: ReactNode;
}) {
  const { bot } = props;
  const talks = useBotTalks(bot.id, false).data;
  const known = talks?.team?.known;
  const available = known !== undefined || bot.team !== undefined;
  const [side, setSide] = useState<"me" | "team">(props.team ? "team" : "me");
  useEffect(() => {
    if (props.team) setSide("team");
  }, [props.team]);
  if (!available) return props.children;
  return (
    <>
      <SegmentedTabs
        label="Who asks"
        testId="bot-access-side"
        value={side}
        onChange={setSide}
        tabs={SIDES}
      />
      {side === "team" ? (
        <TeamRules
          bot={bot}
          known={known ?? []}
          inDoinc={(talks?.talks ?? []).some(
            (talk) => talkPlaceKind(talk.place, talk.id) === "doinc",
          )}
        />
      ) : props.children}
    </>
  );
}

function RuleRow(props: {
  readonly bot: BotProfile;
  readonly team: BotTeam;
  readonly ruleKey: string;
  readonly kind: RuleKind;
  readonly icon: ReactNode;
  readonly title: string;
  readonly account: string | null;
  readonly disabled: boolean;
  readonly onRule: (rule: BotTeamRule) => void;
}) {
  const { kind, title } = props;
  const rule = ruleOf(props.team, props.ruleKey, kind);
  return (
    <Uno2Row
      testId={`team-rule-${props.ruleKey}`}
      leading={<Uno2IconTile>{props.icon}</Uno2IconTile>}
      title={title}
      titleAddon={
        props.account ? (
          <span className="min-w-0 truncate text-xs text-muted-foreground">{props.account}</span>
        ) : null
      }
      description={ruleHint(kind, rule, props.bot.name)}
      trailing={
        <Select
          value={rule}
          disabled={props.disabled}
          onValueChange={(next) => next && next !== rule && props.onRule(next as BotTeamRule)}
        >
          <SelectTrigger
            size="sm"
            className="w-36 min-w-36"
            aria-label={`${title}: what the team may do`}
          >
            <SelectValue>{(value: BotTeamRule) => RULE_WORDS[value]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {RULES_OF[kind].map((option) => (
              <SelectItem key={option} value={option}>
                {RULE_WORDS[option]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

const Empty = ({ children }: { readonly children: ReactNode }) => (
  <p className="px-5 py-3.5 text-xs text-muted-foreground">{children}</p>
);

function TeamRules(props: {
  readonly bot: BotProfile;
  readonly known: readonly BotKnownPerson[];
  /** The bot is there already: only then is that messenger named. */
  readonly inDoinc: boolean;
}) {
  const { bot } = props;
  const team = bot.team ?? NO_TEAM;
  const { save, pending } = useSaveBot(bot.id);
  const set = (next: BotTeam) => void save({ team: next });
  const { connectors } = useWorkConnectors();
  const servers = useSettings().mcpServers;
  const enabled = new Set((bot.connectors ?? []).map((item) => item.toLowerCase()));
  const services = buildBotConnectorChoices(connectors, servers ?? [], bot.connectors ?? []).filter(
    (choice) => choice.connected && isBotConnectorChoiceEnabled(enabled, choice),
  );
  const computers = useVisibleComputers().flatMap((computer) => {
    const where = classifyComputerForBot(computer);
    const id = botHandIdForComputer(computer);
    if (!id || where === "local_only") return [];
    const own = where === "personal_mac";
    return computerAllowed(bot.allowed_computers, id, { personalMac: own })
      ? [{ id, name: computer.name, own }]
      : [];
  });
  const people = teamPeople(team, props.known);

  return (
    <div className="flex flex-col gap-7" data-testid="bot-team-rules">
      <Uno2Section label="Who is the team" testId="bot-team-people">
        {people.length === 0 ? (
          <Empty>
            Nobody else has written to {bot.name} yet. Add it to a Telegram group
            {props.inDoinc ? " or a DOINC channel" : ""}: whoever writes to it there shows up here.
          </Empty>
        ) : (
          people.map((person) => {
            const parsed = parseTeamPersonId(person.id);
            return (
              <Uno2Row
                key={person.id}
                testId={`team-person-${person.id}`}
                leading={
                  <Uno2IconTile>
                    <PlaceIcon place={parsed.place} />
                  </Uno2IconTile>
                }
                title={person.name}
                description={teamPersonDescription(person)}
                trailing={
                  <Switch
                    checked={person.on}
                    disabled={pending}
                    onCheckedChange={(on) => set(withPerson(team, person, on))}
                    aria-label={`${person.name} is in the team`}
                  />
                }
              />
            );
          })
        )}
      </Uno2Section>

      <Uno2Section label="Projects" testId="bot-team-projects">
        <div className="px-5 py-3.5">
          <ProjectChips
            selected={team.projects}
            byNameFrom={bot.projects}
            disabled={pending}
            onChange={(projects) => set({ ...team, projects })}
            testIdPrefix="team-project"
          />
        </div>
      </Uno2Section>

      <Uno2Section label={`What ${bot.name} does for them`} testId="bot-team-services">
        {services.length === 0 ? (
          <Empty>{bot.name} has no connectors of its own yet.</Empty>
        ) : (
          services.map((choice) => (
            <RuleRow
              key={choice.key}
              bot={bot}
              team={team}
              ruleKey={choice.key}
              kind="connector"
              icon={<ServiceIcon keyName={choice.key} provider={choice.provider} />}
              title={teamServiceLabel(choice.label)}
              account={choice.account || choice.displayLabel || null}
              disabled={pending}
              onRule={(rule) => set(withRule(team, choice.key, rule))}
            />
          ))
        )}
      </Uno2Section>

      {computers.length > 0 ? (
        <Uno2Section label="Computers" testId="bot-team-computers">
          {computers.map(({ id, name, own }) => (
            <RuleRow
              key={id}
              bot={bot}
              team={team}
              ruleKey={id}
              kind={own ? "own" : "cloud"}
              icon={own ? <LaptopIcon /> : <CloudIcon />}
              title={name}
              account={own ? "your computer" : null}
              disabled={pending}
              onRule={(rule) => set(withRule(team, id, rule))}
            />
          ))}
        </Uno2Section>
      ) : null}

      <p className="px-1 text-xs text-muted-foreground">
        Your chat with {bot.name}, its memory, your keys and whatever isn't opened here are never
        shown to the team. Their tasks use your AI plans.
      </p>
    </div>
  );
}
