/**
 * Dialogs for creating a new bot and bringing over an existing assistant
 * (from this computer in one click, or by pasting `SOUL.md` / memory files)
 * into the cloud bot service.
 *
 * Kept deliberately short: a name, what the bot does, its projects and how
 * thorough its background tasks should be. Every bot may use every connected
 * computer by default; narrower access lives in the bot's settings.
 *
 * @module components/uno2/BotDialogs
 */
import { CheckIcon, SparklesIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";

import { cn } from "../../lib/utils";
import type { ImportHermesInput } from "../../uno2/types";
import { useBotMutations, useKnowledgeProjects } from "../../uno2/useUno2Data";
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
import { ImportFromComputer } from "./ImportFromComputer";
import { PrimaryButton, QuietButton } from "./uno2Layout";

/** The API still stores an icon; the UI shows a monogram instead. */
const DEFAULT_BOT_EMOJI = "🤖";

const WORKER_TIERS = [
  { id: "coder", title: "Fast", desc: "Quick, focused changes" },
  { id: "deep", title: "Thorough", desc: "Careful analysis and planning" },
] as const;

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
  const knowledgeProjects = useKnowledgeProjects(true);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [selectedProjects, setSelectedProjects] = useState<readonly string[]>([]);
  const [customProjectsText, setCustomProjectsText] = useState("");
  const [workerTier, setWorkerTier] = useState<"coder" | "deep">("coder");

  const discoveredProjects = (knowledgeProjects.data?.projects ?? []).slice(0, 10);

  const toggleProject = (slug: string) => {
    setSelectedProjects((prev) =>
      prev.includes(slug) ? prev.filter((item) => item !== slug) : [...prev, slug],
    );
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !role.trim()) return;
    try {
      const custom = customProjectsText
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      const projects = [...new Set([...selectedProjects, ...custom])];
      const created = await createBot.mutateAsync({
        name: name.trim(),
        emoji: DEFAULT_BOT_EMOJI,
        role: role.trim(),
        projects,
        allowed_computers: ["*"],
        worker_tier: workerTier,
      });
      toastManager.add({ type: "success", title: `${created.name} is ready` });
      props.onOpenChange(false);
      setName("");
      setRole("");
      setSelectedProjects([]);
      setCustomProjectsText("");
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
            Give it a role and project — it immediately knows your history from Claude, Codex,
            Gemini &amp; git.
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
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Backend Lead, Growth Analyst..."
              required
            />
          </Field>

          <Field id="uno2-bot-role" label="Role & autonomy">
            <Textarea
              id="uno2-bot-role"
              value={role}
              onChange={(event) => setRole(event.target.value)}
              placeholder="What it owns, what it can decide on its own, and when to check with you"
              rows={3}
              className="resize-none"
              required
            />
          </Field>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">Projects &amp; memory</span>
              <span className="inline-flex items-center gap-1 text-[11px] text-primary">
                <SparklesIcon className="size-3" />
                Auto-synced 365d
              </span>
            </div>
            {discoveredProjects.length > 0 ? (
              <div className="flex flex-wrap gap-1.5" data-testid="create-bot-project-chips">
                <button
                  type="button"
                  onClick={() => setSelectedProjects([])}
                  aria-pressed={selectedProjects.length === 0}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors",
                    selectedProjects.length === 0
                      ? "border-primary bg-primary/12 text-primary"
                      : "border-border bg-background text-muted-foreground hover:text-foreground",
                  )}
                >
                  All projects
                </button>
                {discoveredProjects.map((project) => {
                  const picked = selectedProjects.includes(project.slug);
                  return (
                    <button
                      key={project.slug}
                      type="button"
                      onClick={() => toggleProject(project.slug)}
                      aria-pressed={picked}
                      title={project.summary || project.label}
                      data-testid={`create-bot-project-${project.slug}`}
                      className={cn(
                        "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors",
                        picked
                          ? "border-primary bg-primary/12 text-primary"
                          : "border-border bg-background text-foreground/85 hover:bg-muted/60",
                      )}
                    >
                      {picked ? <CheckIcon className="size-3" /> : null}
                      <span>{project.slug}</span>
                      {project.session_count > 0 ? (
                        <span className="text-[10.5px] opacity-65">
                          {project.session_count} chats
                        </span>
                      ) : project.commit_count > 0 ? (
                        <span className="text-[10.5px] opacity-65">
                          {project.commit_count} commits
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : (
              <Input
                id="uno2-bot-projects"
                value={customProjectsText}
                onChange={(event) => setCustomProjectsText(event.target.value)}
                placeholder="Leave empty for all projects, or comma-separated names"
              />
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">Background tasks</span>
            <div className="grid grid-cols-2 gap-2">
              {WORKER_TIERS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={workerTier === option.id}
                  onClick={() => setWorkerTier(option.id)}
                  className={cn(
                    "flex cursor-pointer flex-col rounded-lg border px-3 py-2 text-left transition-colors",
                    workerTier === option.id
                      ? "border-primary/45 bg-primary/8"
                      : "border-border bg-background hover:bg-muted/40",
                  )}
                >
                  <span className="text-[13px] font-medium text-foreground">{option.title}</span>
                  <span className="text-xs text-muted-foreground">{option.desc}</span>
                </button>
              ))}
            </div>
          </div>
        </form>
        <DialogFooter>
          <QuietButton onClick={() => props.onOpenChange(false)} disabled={createBot.isPending}>
            Cancel
          </QuietButton>
          <PrimaryButton
            type="submit"
            form="uno2-create-bot-form"
            disabled={createBot.isPending || !name.trim() || !role.trim()}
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
                { id: "computer", label: "From this computer" },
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
