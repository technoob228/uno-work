/**
 * Advanced (folded) of a bot's Settings: everything typed by hand rather than
 * picked — its instructions as text (role, character, duties), the folders of
 * its projects on a computer, the routing rules it had before the three rows
 * of "How it works" ("Extra rules": kept as they are, they win for matching
 * tasks; effort can be changed or a rule removed; a model outside the three
 * choices is shown as it is, flagged), the way it goes online (its computer's
 * own way, or Uno's in Uno cloud — the bot's own AI plan pick waits behind
 * `BOT_OWN_AI_CONNECTION`), Import and Delete (asks first).
 *
 * @module components/uno2/BotSettingsAdvanced
 */
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronRightIcon, PlusIcon, XIcon } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";

import {
  BOT_OWN_AI_CONNECTION,
  buildRoutingRules,
  describeExtraRule,
  EFFORT_WORDS,
  parseBotRouting,
  withBotConnection,
} from "../../uno2/botRouting.logic";
import { type BotConnectionChoice, botConnectionValue } from "../../uno2/connectionExits.logic";
import type { BotProfile, BotRoutingEffort, BotRoutingRule } from "../../uno2/types";
import { useBotMutations, useConnectedComputers } from "../../uno2/useUno2Data";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { friendlyModelLabel } from "./BotTaskTrace";
import { ImportHermesDialog } from "./BotDialogs";
import {
  botComputer,
  ExitPicker,
  pickConnectionExit,
  useBotConnectionExit,
} from "./NetworkConnectionRows";
import { useAiPlans } from "./BotSettingsChoices";
import { PrimaryButton, QuietButton, TextAction, Uno2Row, Uno2Section } from "./uno2Layout";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const splitLines = (text: string) =>
  text
    .split("\n")
    .map((item) => item.trim())
    .filter(Boolean);

const EFFORTS: readonly BotRoutingEffort[] = ["low", "medium", "high", "max"];

function InstructionsForm(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const { updateBot } = useBotMutations();
  const [role, setRole] = useState(bot.role);
  const [character, setCharacter] = useState(bot.character ?? "");
  const [duties, setDuties] = useState((bot.duties ?? []).join("\n"));

  const savedDuties = (bot.duties ?? []).join("\n");
  // Only a change on the service resets the fields (not every refetch).
  useEffect(() => {
    setRole(bot.role);
    setCharacter(bot.character ?? "");
    setDuties(savedDuties);
  }, [bot.role, bot.character, savedDuties]);

  const dirty = role !== bot.role || character !== (bot.character ?? "") || duties !== savedDuties;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!role.trim()) return;
    try {
      await updateBot.mutateAsync({
        botId: bot.id,
        patch: { role: role.trim(), character: character.trim(), duties: splitLines(duties) },
      });
      toastManager.add({ type: "success", title: "Saved" });
    } catch (error) {
      toastManager.add({ type: "error", title: "Not saved", description: errorText(error) });
    }
  };

  return (
    <form
      onSubmit={(event) => void save(event)}
      className="flex flex-col gap-4 p-5"
      data-testid="bot-advanced-instructions"
    >
      <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
        What it does
        <Textarea value={role} onChange={(event) => setRole(event.target.value)} rows={3} />
      </label>
      <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
        <span>
          Character <span className="font-normal text-muted-foreground">how it talks</span>
        </span>
        <Input
          value={character}
          onChange={(event) => setCharacter(event.target.value)}
          placeholder="Direct · Brief"
        />
      </label>
      <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
        <span>
          Duties <span className="font-normal text-muted-foreground">one per line</span>
        </span>
        <Textarea value={duties} onChange={(event) => setDuties(event.target.value)} rows={3} />
      </label>
      <div className="flex justify-end">
        <PrimaryButton type="submit" disabled={updateBot.isPending || !dirty || !role.trim()}>
          {updateBot.isPending ? "Saving…" : "Save"}
        </PrimaryButton>
      </div>
    </form>
  );
}

type FolderRow = { readonly key: number; readonly project: string; readonly path: string };

const foldersOf = (paths: BotProfile["workspace_paths"]): FolderRow[] =>
  Object.entries(paths ?? {}).map(([project, path], index) => ({ key: index, project, path }));

function FoldersForm(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const { updateBot } = useBotMutations();
  const [rows, setRows] = useState<FolderRow[]>(() => foldersOf(bot.workspace_paths));
  const [nextKey, setNextKey] = useState(() => rows.length);

  const savedFolders = JSON.stringify(bot.workspace_paths ?? {});
  useEffect(() => {
    setRows(foldersOf(JSON.parse(savedFolders) as BotProfile["workspace_paths"]));
  }, [savedFolders]);

  const typedFolders = (list: readonly FolderRow[]) =>
    JSON.stringify(
      Object.fromEntries(
        list
          .map((row) => [row.project.trim(), row.path.trim()] as const)
          .filter(([project, path]) => project && path),
      ),
    );
  // Bright only with something to save: an untouched list is not a call to action.
  const dirty = typedFolders(rows) !== savedFolders;

  const edit = (key: number, change: Partial<Omit<FolderRow, "key">>) =>
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...change } : row)));

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const workspace_paths = Object.fromEntries(
      rows
        .map((row) => [row.project.trim(), row.path.trim()] as const)
        .filter(([project, path]) => project && path),
    );
    try {
      await updateBot.mutateAsync({ botId: bot.id, patch: { workspace_paths } });
      toastManager.add({ type: "success", title: "Saved" });
    } catch (error) {
      toastManager.add({ type: "error", title: "Not saved", description: errorText(error) });
    }
  };

  return (
    <form
      onSubmit={(event) => void save(event)}
      className="flex flex-col gap-2.5 p-5"
      data-testid="bot-advanced-folders"
    >
      {rows.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">
          No folders. The bot finds a project's folder by itself.
        </p>
      ) : null}
      {rows.map((row) => (
        <div key={row.key} className="flex items-center gap-2">
          <Input
            aria-label="Project"
            value={row.project}
            onChange={(event) => edit(row.key, { project: event.target.value })}
            placeholder="Project"
            className="w-36 shrink-0"
          />
          <Input
            aria-label="Folder"
            value={row.path}
            onChange={(event) => edit(row.key, { path: event.target.value })}
            placeholder="~/projects/…"
            className="min-w-0 flex-1 font-mono"
          />
          <TextAction
            aria-label="Remove folder"
            onClick={() => setRows((prev) => prev.filter((item) => item.key !== row.key))}
          >
            <XIcon />
          </TextAction>
        </div>
      ))}
      <div className="flex items-center justify-between gap-3">
        <TextAction
          onClick={() => {
            setRows((prev) => [...prev, { key: nextKey, project: "", path: "" }]);
            setNextKey((key) => key + 1);
          }}
        >
          <PlusIcon />
          Add folder
        </TextAction>
        {dirty ? (
          <PrimaryButton
            type="submit"
            disabled={updateBot.isPending}
            data-testid="bot-folders-save"
          >
            {updateBot.isPending ? "Saving…" : "Save folders"}
          </PrimaryButton>
        ) : (
          <QuietButton type="submit" disabled data-testid="bot-folders-save">
            Save folders
          </QuietButton>
        )}
      </div>
    </form>
  );
}

const EFFORT_VALUES = ["", ...EFFORTS] as const;

function EffortSelect(props: {
  readonly rule: BotRoutingRule;
  readonly disabled: boolean;
  readonly onChange: (effort: BotRoutingEffort | "") => void;
}) {
  return (
    <Select
      value={props.rule.effort ?? ""}
      disabled={props.disabled}
      onValueChange={(value) => {
        if (value !== null) props.onChange(value as BotRoutingEffort | "");
      }}
    >
      <SelectTrigger size="sm" aria-label={`Effort for ${props.rule.task_type}`} className="w-36">
        <SelectValue>
          {(value: BotRoutingEffort | "") => `Effort · ${EFFORT_WORDS[value ?? ""]}`}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {EFFORT_VALUES.map((effort) => (
          <SelectItem key={effort || "auto"} value={effort}>
            {EFFORT_WORDS[effort]}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function CustomRules(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const { updateBot } = useBotMutations();
  const plans = useAiPlans();
  const parsed = useMemo(() => parseBotRouting(bot.routing_rules), [bot.routing_rules]);

  const saveExtras = async (extras: readonly BotRoutingRule[]) => {
    try {
      await updateBot.mutateAsync({
        botId: bot.id,
        patch: {
          routing_rules: buildRoutingRules(parsed.choice, extras, plans, parsed.connections),
        },
      });
    } catch (error) {
      toastManager.add({ type: "error", title: "Not saved", description: errorText(error) });
    }
  };

  if (parsed.extras.length === 0) {
    return (
      <p className="px-5 py-3.5 text-[13px] text-muted-foreground" data-testid="bot-custom-rules">
        No extra rules. The three choices in "How it works" decide.
      </p>
    );
  }
  return (
    <div className="divide-y divide-border" data-testid="bot-custom-rules">
      <p className="px-5 py-3 text-xs text-muted-foreground">
        Extra rules for specific kinds of tasks. The three choices above cover everything else.
      </p>
      {parsed.extras.map((rule, index) => {
        const described = describeExtraRule(rule, friendlyModelLabel);
        return (
          <Uno2Row
            key={`${rule.task_type}|${rule.tier}|${rule.model ?? ""}|${rule.note ?? ""}`}
            testId={`bot-custom-rule-${index}`}
            title={rule.task_type}
            description={
              <>
                {described.line}
                {described.outsideChoices ? (
                  <span className="text-muted-foreground/70" data-testid="bot-rule-outside">
                    {" "}
                    · Not in your three choices
                  </span>
                ) : null}
              </>
            }
            trailing={
              <>
                <EffortSelect
                  rule={rule}
                  disabled={updateBot.isPending}
                  onChange={(value) => {
                    const { effort: _drop, ...rest } = rule;
                    const changed: BotRoutingRule = value ? { ...rest, effort: value } : rest;
                    void saveExtras(
                      parsed.extras.map((item, at) => (at === index ? changed : item)),
                    );
                  }}
                />
                <TextAction
                  aria-label={`Remove rule ${rule.task_type}`}
                  disabled={updateBot.isPending}
                  onClick={() => void saveExtras(parsed.extras.filter((_, at) => at !== index))}
                >
                  Remove
                </TextAction>
              </>
            }
          />
        );
      })}
    </div>
  );
}

/**
 * The exit the bot's AI goes out through on the computer it works on: the
 * connection it uses there. With more than one plan of the same kind signed
 * in there, the bot can take its own (one per bot, for all three rows of "How
 * it works"), so two bots on one computer can go out differently. Nothing to
 * pick when it works in Uno cloud or the computer isn't connected to this app.
 */
function BotNetwork(props: { readonly bot: BotProfile }) {
  return BOT_OWN_AI_CONNECTION ? (
    <BotOwnConnectionNetwork bot={props.bot} />
  ) : (
    <BotComputerNetwork bot={props.bot} />
  );
}

/**
 * What is true today: the bot's tasks on a computer run there through the
 * computer's own way online; in Uno cloud, through Uno. Nothing to pick on
 * the bot — the computer's exit is changed in Settings → Network.
 */
function BotComputerNetwork(props: { readonly bot: BotProfile }) {
  const navigate = useNavigate();
  const computers = useConnectedComputers();
  const computer = botComputer(props.bot, computers);
  if (!computer) {
    return (
      <Uno2Row
        title="Uno cloud"
        description="It works in Uno cloud and goes online through Uno."
        testId="bot-network-cloud"
      />
    );
  }
  return (
    <Uno2Row
      title={computer.name}
      description={`It works on ${computer.name} and goes online the way ${computer.name} does.`}
      testId="bot-network-computer"
      trailing={
        <TextAction
          onClick={() => void navigate({ to: "/settings/network" })}
          data-testid="bot-network-open"
        >
          Network
        </TextAction>
      }
    />
  );
}

function BotOwnConnectionNetwork(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const computers = useConnectedComputers();
  const { computer, exits, choices } = useBotConnectionExit(bot, computers);
  const { updateBot } = useBotMutations();
  const plans = useAiPlans();
  if (!computer) {
    return (
      <Uno2Row
        title="Automatic"
        description="It works in Uno cloud and goes out the way Uno decides."
        testId="bot-network-cloud"
      />
    );
  }
  if (choices.length === 0) {
    return (
      <Uno2Row
        title={`Same as ${computer.name}`}
        description={
          exits.reachable
            ? `No AI is signed in on ${computer.name} yet.`
            : `Open ${computer.name} in Uno Work to change it.`
        }
        testId="bot-network-computer"
      />
    );
  }

  const pickPlan = (choice: BotConnectionChoice, instanceId: string) => {
    const row = choice.candidates.find((item) => item.instanceId === instanceId);
    if (!row || row.instanceId === choice.selected?.instanceId) return;
    void updateBot
      .mutateAsync({
        botId: bot.id,
        patch: {
          routing_rules: withBotConnection(
            bot.routing_rules,
            choice.harness,
            botConnectionValue(row),
            plans,
          ),
        },
      })
      .catch((error: unknown) =>
        toastManager.add({ type: "error", title: "Not saved", description: errorText(error) }),
      );
  };

  return (
    <>
      {choices.map((choice) => {
        const row = choice.selected;
        const canPick = choice.pickable && (choice.candidates.length > 1 || choice.missing);
        return (
          <Uno2Row
            key={choice.harness}
            title={row ? `${row.name} on ${computer.name}` : `AI on ${computer.name}`}
            description={
              choice.missing
                ? "Its plan is gone from there. Pick another one."
                : canPick
                  ? "The exit goes with the plan and is shared with all that use it."
                  : "Shared with everything that uses it there."
            }
            testId={`bot-network-${choice.harness}`}
            trailing={
              <>
                {canPick ? (
                  <ExitPicker
                    value={row?.instanceId ?? ""}
                    valueLabel={row ? row.name : choice.missing ? "Plan removed" : "Pick a plan"}
                    options={choice.candidates.map((item) => ({
                      value: item.instanceId,
                      label: item.name,
                    }))}
                    disabled={updateBot.isPending}
                    warn={choice.missing}
                    label={`AI plan for ${bot.name} on ${computer.name}`}
                    testId={`bot-network-plan-${choice.harness}`}
                    onPick={(value) => pickPlan(choice, value)}
                  />
                ) : null}
                {row ? (
                  <ExitPicker
                    value={row.value}
                    valueLabel={row.valueLabel}
                    options={exits.options}
                    disabled={!exits.canChange || exits.pending}
                    warn={row.state === "missing"}
                    label={`Exit for ${row.name} on ${computer.name}`}
                    testId={`bot-network-pick-${row.instanceId}`}
                    onPick={(value) => pickConnectionExit(exits, row, value)}
                  />
                ) : null}
              </>
            }
          />
        );
      })}
    </>
  );
}

function DeleteBot(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const navigate = useNavigate();
  const { deleteBot } = useBotMutations();
  const [confirm, setConfirm] = useState(false);

  const remove = async () => {
    try {
      await deleteBot.mutateAsync(bot.id);
      setConfirm(false);
      toastManager.add({ type: "success", title: `${bot.name} deleted` });
      void navigate({ to: "/bots" });
    } catch (error) {
      toastManager.add({ type: "error", title: "Not deleted", description: errorText(error) });
    }
  };

  return (
    <div className="flex items-center justify-between gap-4 px-5 py-3.5">
      <p className="text-[13px] text-muted-foreground">
        Deleting removes the conversation and memory.
      </p>
      <TextAction
        disabled={deleteBot.isPending}
        onClick={() => setConfirm(true)}
        data-testid="bot-settings-delete"
      >
        Delete bot
      </TextAction>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogPopup data-testid="bot-delete-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {bot.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its conversation and memory are deleted too. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              variant="destructive"
              disabled={deleteBot.isPending}
              data-testid="bot-delete-confirm-btn"
              onClick={() => void remove()}
            >
              {deleteBot.isPending ? "Deleting…" : "Delete bot"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

export function BotAdvancedSection(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  return (
    <div className="flex flex-col gap-9" data-testid="bot-settings-advanced">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        data-testid="bot-settings-advanced-toggle"
        className="inline-flex w-fit cursor-pointer items-center gap-1 px-1 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        {open ? (
          <ChevronDownIcon className="size-3.5" />
        ) : (
          <ChevronRightIcon className="size-3.5" />
        )}
        Advanced
      </button>
      {open ? (
        <>
          <Uno2Section label="Instructions">
            <InstructionsForm bot={bot} />
          </Uno2Section>
          <Uno2Section label="Folders">
            <FoldersForm bot={bot} />
          </Uno2Section>
          <Uno2Section label="Extra rules">
            <CustomRules bot={bot} />
          </Uno2Section>
          <Uno2Section label="Goes online through" testId="bot-settings-network">
            <BotNetwork bot={bot} />
          </Uno2Section>
          <Uno2Section label="More">
            <Uno2Row
              title="Import an assistant"
              description="Bring another assistant over as a new bot, with its role and memory."
              trailing={
                <TextAction onClick={() => setImportOpen(true)} data-testid="bot-advanced-import">
                  Import
                </TextAction>
              }
            />
            <DeleteBot bot={bot} />
          </Uno2Section>
        </>
      ) : null}
      <ImportHermesDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={(botId) => void navigate({ to: "/bots/$botId", params: { botId } })}
      />
    </div>
  );
}
