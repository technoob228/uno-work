/**
 * Dialogs for creating a new bot and bringing over an existing assistant
 * (from this computer in one click, or by pasting `SOUL.md` / memory files)
 * into the cloud bot service.
 *
 * New bot is three picks (Misha 14.12): a name (one is suggested), a role and
 * its projects. Its face and how it works come by default — a persona face,
 * Opus to chat and work, Fable for hard problems — and every connected
 * computer is open to it; all of that changes in the bot's Settings.
 *
 * @module components/uno2/BotDialogs
 */
import { type FormEvent, type ReactNode, useState } from "react";

import { cn } from "../../lib/utils";
import { botRulesFromSetup } from "../../uno2/aiSetup.logic";
import type { ImportHermesInput } from "../../uno2/types";
import { useAccountAiSetup } from "../../uno2/useAiSetup";
import { useBotMutations, useFluidBots } from "../../uno2/useUno2Data";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { ProjectChips, RoleChips } from "./BotSettingsChoices";
import {
  type BotRoleChoice,
  type BotRoleId,
  botRolePatch,
  botFace,
  DEFAULT_BOT_ROLE,
  newBotEmoji,
  suggestBotName,
} from "./botProfile.logic";
import { ImportFromComputer } from "./ImportFromComputer";
import { PrimaryButton, QuietButton } from "./uno2Layout";

function Field(props: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-xs font-medium text-foreground" htmlFor={props.id}>
        {props.label}
        {props.hint ? (
          <span className="ms-1.5 font-normal text-muted-foreground">{props.hint}</span>
        ) : null}
      </label>
      {props.children}
    </div>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function CreateBotDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (botId: string) => void;
}) {
  const { createBot } = useBotMutations();
  const { bots } = useFluidBots({ enabled: props.open });
  const ai = useAccountAiSetup();
  const [role, setRole] = useState<BotRoleId>(DEFAULT_BOT_ROLE);
  // null: the suggested name for the picked role is filled in until the person types.
  const [name, setName] = useState<string | null>(null);
  const [projects, setProjects] = useState<readonly string[]>([]);

  const suggested = suggestBotName(
    role,
    bots.map((bot) => bot.name),
  );
  const finalName = (name ?? suggested).trim();

  const reset = () => {
    setName(null);
    setRole(DEFAULT_BOT_ROLE);
    setProjects([]);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!finalName) return;
    try {
      const created = await createBot.mutateAsync({
        name: finalName,
        emoji: newBotEmoji(
          Math.random,
          bots.map((bot) => botFace(bot).emoji),
        ),
        ...botRolePatch(role),
        projects,
        allowed_computers: ["*"],
        worker_tier: "coder",
        // A new bot follows the account's setup (Settings → AI).
        routing_rules: botRulesFromSetup(ai.setup, ai.plans, { followsAccount: true }),
      });
      toastManager.add({ type: "success", title: `${created.name} is ready` });
      props.onOpenChange(false);
      reset();
      props.onCreated?.(created.id);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't create the bot",
        description: errorText(error),
      });
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-[480px]" data-testid="create-bot-dialog">
        <DialogHeader>
          <DialogTitle>New bot</DialogTitle>
          <DialogDescription>
            It knows your projects' history from day one. Everything else can change later.
          </DialogDescription>
        </DialogHeader>
        <form
          id="uno2-create-bot-form"
          className="flex flex-col gap-4 px-6 pb-5"
          onSubmit={(event) => void handleSubmit(event)}
        >
          <Field id="uno2-bot-name" label="Name">
            <Input
              id="uno2-bot-name"
              value={name ?? suggested}
              onChange={(event) => setName(event.target.value)}
              placeholder="Name"
              data-testid="create-bot-name"
            />
          </Field>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-foreground">Role</span>
            <RoleChips
              value={role}
              onPick={(next: BotRoleChoice) => {
                if (next !== "custom") setRole(next);
              }}
              showCustom={false}
              testIdPrefix="create-bot-role"
            />
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-foreground">Projects</span>
            <ProjectChips
              selected={projects}
              onChange={setProjects}
              testIdPrefix="create-bot-project"
            />
          </div>
        </form>
        <DialogFooter>
          <QuietButton onClick={() => props.onOpenChange(false)} disabled={createBot.isPending}>
            Cancel
          </QuietButton>
          <PrimaryButton
            type="submit"
            form="uno2-create-bot-form"
            disabled={createBot.isPending || !finalName}
          >
            {createBot.isPending ? "Creating…" : "Create bot"}
          </PrimaryButton>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

type ImportSource = "computer" | "paste";

export function ImportHermesDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onImported?: (botId: string) => void;
}) {
  const { importHermes } = useBotMutations();
  const [source, setSource] = useState<ImportSource>("computer");
  const [name, setName] = useState("");
  const [soulMd, setSoulMd] = useState("");
  const [memoryMd, setMemoryMd] = useState("");
  const [dailyLogs, setDailyLogs] = useState("");

  const runImport = async (input: ImportHermesInput) => {
    try {
      const imported = await importHermes.mutateAsync(input);
      toastManager.add({
        type: "success",
        title: `${imported.name} moved over`,
        description: "Its role and memory came along. The original stays as it is.",
      });
      props.onOpenChange(false);
      setName("");
      setSoulMd("");
      setMemoryMd("");
      setDailyLogs("");
      props.onImported?.(imported.id);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't import the assistant",
        description: errorText(error),
      });
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !soulMd.trim()) return;
    void runImport({
      name: name.trim(),
      soul_md: soulMd,
      ...(memoryMd.trim() ? { memory_md: memoryMd } : {}),
      ...(dailyLogs.trim() ? { daily_logs: dailyLogs } : {}),
    });
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-[480px]" data-testid="import-hermes-dialog">
        <DialogHeader>
          <DialogTitle>Import existing assistant</DialogTitle>
          <DialogDescription>
            Bring an assistant over with its role and memory. The original stays as it is.
          </DialogDescription>
        </DialogHeader>
        <div className="px-6 pb-4">
          <div
            className="grid grid-cols-2 gap-1 rounded-lg border border-border p-0.5"
            role="tablist"
          >
            {(
              [
                { id: "computer", label: "From a computer" },
                { id: "paste", label: "Paste files" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={source === tab.id}
                onClick={() => setSource(tab.id)}
                data-testid={`import-source-${tab.id}`}
                className={cn(
                  "h-7 cursor-pointer rounded-md text-[13px] transition-colors",
                  source === tab.id
                    ? "bg-muted font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
        {source === "computer" ? (
          <ImportFromComputer busy={importHermes.isPending} onImport={runImport} />
        ) : (
          <>
            <form
              id="uno2-import-hermes-form"
              className="flex flex-col gap-4 px-6 pb-5"
              onSubmit={handleSubmit}
            >
              <Field id="hermes-name" label="Name">
                <Input
                  id="hermes-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Seersite"
                  required
                />
              </Field>
              <Field id="hermes-soul" label="Role" hint="SOUL.md or AGENTS.md">
                <Textarea
                  id="hermes-soul"
                  value={soulMd}
                  onChange={(event) => setSoulMd(event.target.value)}
                  placeholder="Paste who it is and how it works"
                  rows={4}
                  required
                />
              </Field>
              <Field id="hermes-memory" label="Memory" hint="MEMORY.md or NOTES.md, optional">
                <Textarea
                  id="hermes-memory"
                  value={memoryMd}
                  onChange={(event) => setMemoryMd(event.target.value)}
                  placeholder="Paste what it should remember"
                  rows={3}
                />
              </Field>
              <Field id="hermes-daily" label="Recent notes" hint="optional">
                <Textarea
                  id="hermes-daily"
                  value={dailyLogs}
                  onChange={(event) => setDailyLogs(event.target.value)}
                  placeholder="Recent daily notes worth keeping"
                  rows={2}
                />
              </Field>
            </form>
            <DialogFooter>
              <QuietButton
                onClick={() => props.onOpenChange(false)}
                disabled={importHermes.isPending}
              >
                Cancel
              </QuietButton>
              <PrimaryButton
                type="submit"
                form="uno2-import-hermes-form"
                disabled={importHermes.isPending || !name.trim() || !soulMd.trim()}
              >
                {importHermes.isPending ? "Importing…" : "Import"}
              </PrimaryButton>
            </DialogFooter>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}
