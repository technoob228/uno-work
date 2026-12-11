/**
 * Assistants — every assistant on the account.
 *
 * "New assistant" makes one in a click and opens its page
 * (`useQuickCreateAssistant.tsx`, Misha 23.10). By default (decision 02.10 evening)
 * it lives on THIS computer, next to the others (`LocalAssistantPage.tsx`);
 * "Give it its own computer" makes it a Work computer of role `assistant`
 * (`AssistantPage.tsx`). Both pages have access, schedule, memory, models,
 * channels and chat.
 *
 * The assistant of the computer the app is looking at (the 01.10 one: the
 * computer's Hermes assistant, see `assistantEntity.ts`) stays in the list
 * with its card; "here" is the old two-step setup for it, used where there
 * is no Uno account to make computers with:
 *
 *   1. a name and "what it does" (one line, can be skipped);
 *   2. where it answers: Telegram (a bot of its own, BotFather), Slack, or
 *      "Only here".
 */
import { ASSISTANT_PROJECT_ID, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  BotIcon,
  CheckIcon,
  ChevronRightIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  MonitorIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  Settings2Icon,
  Trash2Icon,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import { useAssistantChat } from "../../assistant/useAssistantChat";
import { useAssistantConversations } from "../../assistant/useAssistantConversations";
import { useDevMode } from "../../devMode";
import {
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "../../environments/settings/serverSettings";
import { useActiveMachine } from "../../hooks/useActiveMachine";
import { useMachineRows } from "../../hooks/useMachineRows";
import {
  getAssistant,
  readAssistantFile,
  saveAssistantSlack,
  saveAssistantTelegram,
  writeAssistantFile,
} from "../../lib/managerApi";
import {
  keptUntilText,
  restoreAssistantComputer,
  type AssistantComputer,
} from "../../lib/assistantsConsoleApi";
import { restoreLocalAssistant } from "../../lib/managerApi";
import type { ManagerAssistantSummary, ManagerDeletedAssistant } from "@t3tools/contracts";
import { getSlackInstall, removeSlackInstall } from "../../lib/setupApi";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { ConnectChannelDialog, type ConnectChannel } from "../assistant/ConnectChannelDialog";
import { openInstallDocs } from "../onboarding/harnessInstallLinks";
import { SlackBrandMark, TelegramMark } from "../setup/brandMarks";
import { EMPTY_SETUP_PROGRESS } from "../setup/setupModel";
import { AssistantSlackPanel, AssistantTelegramPanel } from "../setup/steps/ChannelsStep";
import { SidebarShowButton } from "../sidebar/SidebarShowButton";
import { EmojiAvatar, StatusPill } from "./AssistantBits";
import { AssistantPage } from "./AssistantPage";
import { AssistantProfilePage } from "./AssistantProfilePage";
import { findTemplate } from "./assistantTemplates";
import { LocalAssistantPage } from "./LocalAssistantPage";
import { QuickCreateAssistantView } from "./useQuickCreateAssistant";
import { PersonaCreatorPage } from "./PersonaCreator";
import { UnoSetupPage } from "./UnoSetupPage";
import { AssistantAiChoice } from "./AssistantAiChoice";
import { AssistantPowerPicker } from "../assistant/AssistantPowerPicker";
import { useAssistantTeam, useTeamShown } from "./useAssistantTeam";
import { type AssistantProfileTab, memberOfLegacyView } from "./assistantSettingsNav.logic";
import { AssistantsTeamList } from "./AssistantsTeamList";
import {
  ASSISTANT_COMPUTERS_KEY,
  LOCAL_ASSISTANTS_KEY,
  useAssistantComputers,
  useAssistantList,
  useAssistantsAvailability,
  useDeletedAssistants,
  useDeletedLocalAssistants,
  useBoxIdOfEnvironment,
  useLocalAssistants,
  type AssistantListItem,
} from "./useAssistants";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import {
  ASSISTANT_ABOUT_MAX,
  ASSISTANT_NAME_KEY,
  ASSISTANT_ABOUT_KEY,
  ASSISTANT_NAME_MAX,
  DEFAULT_ASSISTANT_NAME,
  ONE_ASSISTANT_NOTE,
  assistantEntity,
  assistantWhereLine,
  withAgentsProfile,
  withAssistantProfile,
  withAssistantWhere,
  withoutAssistant,
  type AssistantEntity,
  type AssistantWhere,
} from "./assistantEntity";

export interface AssistantsRouteSearch {
  /**
   * "new" — New assistant; "here" — the two-step setup of this computer's
   * default assistant; "card" — that assistant's card; "assistant" — the
   * page of the assistant on its own computer `box`; "local" — the page of
   * assistant `project` that lives on this computer; "profile" — the team
   * page of assistant `project` on computer `env` (w0138 p7); "uno-setup" —
   * Uno's first-run screen on computer `env` (AI, mode, apps; assistants D).
   */
  readonly view?: "new" | "here" | "card" | "assistant" | "local" | "profile" | "uno-setup";
  readonly box?: number;
  readonly project?: string;
  readonly env?: string;
  /** The tab of an assistant's page (`view=profile`); none = General. */
  readonly tab?: AssistantProfileTab;
}

const SUMMARY_KEY = ["uno-assistant", "summary"] as const;

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

/** The computer's assistant, its connectors, and the person's name for it. */
function useAssistantModel(environmentId: EnvironmentId | null) {
  const settings = useEnvironmentSettings(environmentId);
  const { updateSettings } = useUpdateEnvironmentSettings(environmentId);
  const progress = settings?.setup ?? EMPTY_SETUP_PROGRESS;
  const summary = useQuery({
    queryKey: [...SUMMARY_KEY, environmentId],
    queryFn: () => getAssistant({ environmentId: environmentId!, projectId: ASSISTANT_PROJECT_ID }),
    enabled: environmentId !== null,
    refetchInterval: 10_000,
    retry: false,
  });
  const entity = useMemo(
    () =>
      assistantEntity(progress, {
        telegram: summary.data?.telegram ?? null,
        slack: summary.data?.slack ?? null,
      }),
    [progress, summary.data],
  );
  const saveProgress = (next: typeof progress) =>
    next === progress ? Promise.resolve() : updateSettings({ setup: next });
  return { progress, summary, entity, saveProgress, loading: settings === null };
}

function useMachineLabel(environmentId: EnvironmentId | null): string {
  const rows = useMachineRows();
  return rows.find((row) => row.environmentId === environmentId)?.label ?? "this computer";
}

/**
 * The new assistants (New assistant, several per computer, their own
 * computers, Memory & models) show only where the account has them switched
 * on (the console's ASSISTANTS_MVP, `/auth/me` features). Everywhere else —
 * the flag is off, or there is no account session here — the screen stays
 * exactly the 0.0.105 one: this computer's one assistant.
 */
export function AssistantsView() {
  const search = useSearch({ strict: false }) as AssistantsRouteSearch;
  const availability = useAssistantsAvailability();
  // The assistants update on the account, or the 16.10 mock (useAssistantsUpdate).
  const teamShown = useTeamShown();
  // The team page (w0138 p7): with the assistants update on the account, and in the mock.
  if (teamShown && search.view === "profile" && search.env && search.project) {
    return <AssistantProfilePage environmentId={search.env} projectId={search.project} />;
  }
  // Variant D: Uno's first click when it isn't set up — AI, mode, apps, then its chat.
  if (teamShown && search.view === "uno-setup") {
    return <UnoSetupPage environmentId={search.env} />;
  }
  // Variant D: a new assistant is a persona from the gallery (Grok-style), next to Uno.
  if (teamShown && search.view === "new") {
    return <PersonaCreatorPage />;
  }
  // One page per assistant (29.10): the list opens it, old links to Uno's
  // 0.0.105 card and a helper's 0.0.106 page land on it too.
  if (teamShown && search.view === undefined) return <AssistantsTeamList />;
  if (teamShown && (search.view === "card" || search.view === "local")) {
    return <LegacyAssistantLink view={search.view} project={search.project} />;
  }
  if (availability === "on") return <AssistantsViewMvp />;
  return <AssistantsViewClassic checking={availability === "loading"} />;
}

function AssistantsViewClassic({ checking }: { checking: boolean }) {
  const search = useSearch({ strict: false }) as AssistantsRouteSearch;
  const navigate = useNavigate();
  const { environmentId } = useActiveMachine();
  const model = useAssistantModel(environmentId);
  const machineLabel = useMachineLabel(environmentId);
  const setView = (view: AssistantsRouteSearch["view"]) =>
    void navigate({ to: "/assistants", search: view ? { view } : {} });

  const creating = search.view === "new" || search.view === "here";
  const showCard = search.view === "card" && model.entity !== null;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <header className="border-b border-border px-3 py-2 sm:px-5 sm:py-3">
          <div className="flex min-h-8 items-center gap-2">
            <SidebarShowButton />
            {creating || showCard ? (
              <Button size="xs" variant="ghost" onClick={() => setView(undefined)}>
                <ArrowLeftIcon className="size-3.5" />
                <span className="hidden sm:inline">Bots</span>
              </Button>
            ) : (
              <>
                <BotIcon className="size-4 text-muted-foreground" />
                <span className="text-sm font-medium text-foreground">Bots</span>
              </>
            )}
          </div>
        </header>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div
            className="mx-auto flex w-full max-w-2xl flex-col gap-5 pt-2 sm:pt-6"
            data-testid="assistants-classic"
          >
            {environmentId === null ? (
              <p className="text-sm text-muted-foreground">No computer is connected.</p>
            ) : checking ? null : creating && model.loading ? null : creating ? (
              <CreateAssistant
                environmentId={environmentId}
                machineLabel={machineLabel}
                model={model}
                onDone={() => setView("card")}
              />
            ) : showCard ? (
              <AssistantCard
                classic
                environmentId={environmentId}
                machineLabel={machineLabel}
                entity={model.entity!}
                model={model}
                onDeleted={() => setView(undefined)}
              />
            ) : model.entity ? (
              <>
                <AssistantRow
                  entity={model.entity}
                  machineLabel={machineLabel}
                  onOpen={() => setView("card")}
                />
                <p className="px-1 text-xs text-muted-foreground" data-testid="assistants-one-note">
                  {ONE_ASSISTANT_NOTE}
                </p>
              </>
            ) : (
              <ClassicEmptyAssistants
                machineLabel={machineLabel}
                loading={model.loading}
                onCreate={() => setView("new")}
              />
            )}
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}

function ClassicEmptyAssistants({
  machineLabel,
  loading,
  onCreate,
}: {
  machineLabel: string;
  loading: boolean;
  onCreate: () => void;
}) {
  return (
    <section
      className="flex flex-col items-center gap-4 rounded-3xl border border-dashed border-border px-6 py-12 text-center"
      data-testid="assistants-empty"
    >
      <span className="flex size-14 items-center justify-center rounded-2xl bg-sky-500/10 text-sky-500">
        <TelegramMark className="size-7" />
      </span>
      <div className="flex max-w-md flex-col gap-1.5">
        <h1 className="text-xl font-semibold tracking-tight">
          Create an assistant that answers in Telegram 24/7
        </h1>
        <p className="text-sm text-muted-foreground">
          Write to it like to a colleague: it answers questions, does tasks on {machineLabel} and
          remembers what you told it.
        </p>
      </div>
      <Button onClick={onCreate} disabled={loading} data-testid="assistants-empty-create">
        <PlusIcon className="size-4" />
        Create an assistant
      </Button>
    </section>
  );
}

function LegacyAssistantLink(props: { view: "card" | "local"; project: string | undefined }) {
  const team = useAssistantTeam();
  const { environmentId } = useActiveMachine();
  const member = memberOfLegacyView(team, props, environmentId);
  if (member) {
    return (
      <AssistantProfilePage environmentId={member.environmentId} projectId={member.projectId} />
    );
  }
  return <AssistantsViewMvp />;
}

function AssistantsViewMvp() {
  const search = useSearch({ strict: false }) as AssistantsRouteSearch;
  const navigate = useNavigate();
  const { environmentId } = useActiveMachine();
  const model = useAssistantModel(environmentId);
  const machineLabel = useMachineLabel(environmentId);
  const assistants = useAssistantList(environmentId);
  const deleted = useDeletedAssistants();
  const computers = useAssistantComputers();
  const activeBoxId = useBoxIdOfEnvironment(environmentId);
  const localAssistants = useLocalAssistants(environmentId);
  const deletedLocal = useDeletedLocalAssistants(environmentId).data ?? [];
  const local = localAssistants.data ?? [];
  const setView = (view: AssistantsRouteSearch["view"], box?: number, project?: string) =>
    void navigate({
      to: "/assistants",
      search: view
        ? {
            view,
            ...(box !== undefined ? { box } : {}),
            ...(project !== undefined ? { project } : {}),
          }
        : {},
    });

  // The assistant of the computer the app is looking at — unless that
  // computer is itself one of the assistants' own (then it is listed there).
  const activeIsAssistantComputer =
    activeBoxId !== null && assistants.some((item) => item.computer.boxId === activeBoxId);
  const localEntity = activeIsAssistantComputer ? null : model.entity;

  const creating = search.view === "new";
  const settingUpHere = search.view === "here";
  const showCard = search.view === "card" && model.entity !== null;
  const pageItem =
    search.view === "assistant"
      ? (assistants.find((item) => item.computer.boxId === search.box) ?? null)
      : null;
  const localItem =
    search.view === "local"
      ? (local.find((item) => item.projectId === search.project) ?? null)
      : null;
  const inside =
    creating || settingUpHere || showCard || search.view === "assistant" || search.view === "local";

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <header className="border-b border-border px-3 py-2 sm:px-5 sm:py-3">
          <div className="flex min-h-8 items-center gap-2">
            <SidebarShowButton />
            {inside ? (
              <Button size="xs" variant="ghost" onClick={() => setView(undefined)}>
                <ArrowLeftIcon className="size-3.5" />
                <span className="hidden sm:inline">Bots</span>
              </Button>
            ) : (
              <>
                <BotIcon className="size-4 text-muted-foreground" />
                <span className="text-sm font-medium text-foreground">Bots</span>
              </>
            )}
          </div>
        </header>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 pt-2 sm:pt-6">
            {environmentId === null ? (
              <p className="text-sm text-muted-foreground">No computer is connected.</p>
            ) : creating ? (
              // One click (Misha 23.10): made at once, then its page.
              <QuickCreateAssistantView />
            ) : settingUpHere && model.loading ? null : settingUpHere ? (
              <CreateAssistant
                environmentId={environmentId}
                machineLabel={machineLabel}
                model={model}
                onDone={() => setView("card")}
              />
            ) : showCard ? (
              <AssistantCard
                environmentId={environmentId}
                machineLabel={machineLabel}
                entity={model.entity!}
                model={model}
                onDeleted={() => setView(undefined)}
              />
            ) : search.view === "local" ? (
              localItem ? (
                <LocalAssistantPage
                  key={localItem.projectId}
                  summary={localItem}
                  environmentId={environmentId}
                  machineLabel={machineLabel}
                  boxId={activeBoxId}
                  onDeleted={() => setView(undefined)}
                  onMoved={(box) => setView("assistant", box)}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  {localAssistants.isLoading
                    ? "Loading…"
                    : "This assistant isn't on this computer any more."}
                </p>
              )
            ) : search.view === "assistant" ? (
              pageItem ? (
                <AssistantPage
                  key={pageItem.computer.boxId}
                  item={pageItem}
                  accountEnvironmentId={environmentId}
                  onDeleted={() => setView(undefined)}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  {computers.isLoading
                    ? "Loading…"
                    : "This assistant isn't on your account any more."}
                </p>
              )
            ) : localEntity ||
              assistants.length > 0 ||
              local.length > 0 ||
              deleted.length > 0 ||
              deletedLocal.length > 0 ? (
              <>
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-0 flex-1">
                    <h1 className="text-xl font-semibold tracking-tight">Bots</h1>
                    <p className="text-sm text-muted-foreground">
                      Microthread bots with durable memory and focused background tasks. They open
                      only the apps you allow; give one its own computer when it reads other
                      people&apos;s emails or sites.
                    </p>
                  </div>
                  <Button onClick={() => setView("new")} data-testid="assistants-new">
                    <PlusIcon className="size-4" />
                    New bot
                  </Button>
                </div>
                <div className="flex flex-col gap-2" data-testid="assistants-list">
                  {assistants.map((item) => (
                    <MachineAssistantRow
                      key={item.computer.boxId}
                      item={item}
                      onOpen={() => setView("assistant", item.computer.boxId)}
                    />
                  ))}
                  {localEntity ? (
                    <AssistantRow
                      entity={localEntity}
                      machineLabel={machineLabel}
                      onOpen={() => setView("card")}
                    />
                  ) : null}
                  {local.map((item) => (
                    <LocalAssistantRow
                      key={item.projectId}
                      summary={item}
                      machineLabel={machineLabel}
                      onOpen={() => setView("local", undefined, item.projectId)}
                    />
                  ))}
                </div>
                {deleted.length > 0 || deletedLocal.length > 0 ? (
                  <DeletedAssistants
                    computers={deleted}
                    local={deletedLocal}
                    environmentId={environmentId}
                  />
                ) : null}
              </>
            ) : (
              <EmptyAssistants
                loading={model.loading || computers.isLoading}
                onCreate={() => setView("new")}
              />
            )}
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}

function EmptyAssistants({ loading, onCreate }: { loading: boolean; onCreate: () => void }) {
  return (
    <section
      className="flex flex-col items-center gap-4 rounded-3xl border border-dashed border-border px-6 py-12 text-center"
      data-testid="assistants-empty"
    >
      <span className="flex size-14 items-center justify-center rounded-2xl bg-primary/10 text-2xl">
        🤖
      </span>
      <div className="flex max-w-md flex-col gap-1.5">
        <h1 className="text-xl font-semibold tracking-tight">
          An assistant that works while you don't
        </h1>
        <p className="text-sm text-muted-foreground">
          Describe it in one sentence: it keeps your inbox in order, tracks your invoices or
          prepares your next video. It lives on this computer, or on its own, and opens only the
          apps you allow.
        </p>
      </div>
      <Button onClick={onCreate} disabled={loading} data-testid="assistants-empty-create">
        <PlusIcon className="size-4" />
        New bot
      </Button>
    </section>
  );
}

/** Deleted assistants kept for 7 days (by the console, or by this computer), with Restore. */
function DeletedAssistants({
  computers,
  local,
  environmentId,
}: {
  computers: ReadonlyArray<AssistantComputer>;
  local: ReadonlyArray<ManagerDeletedAssistant>;
  environmentId: EnvironmentId;
}) {
  const queryClient = useQueryClient();
  const [restoring, setRestoring] = useState<number | string | null>(null);
  const restoreHere = async (assistant: ManagerDeletedAssistant) => {
    setRestoring(assistant.projectId);
    try {
      await restoreLocalAssistant({ environmentId, projectId: assistant.projectId });
      toastManager.add({ type: "success", title: `${assistant.title} is back` });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: `Couldn't restore ${assistant.title}`,
        description: errorText(cause, "This computer didn't answer."),
      });
    } finally {
      setRestoring(null);
      void queryClient.invalidateQueries({ queryKey: LOCAL_ASSISTANTS_KEY });
    }
  };
  const restore = async (computer: AssistantComputer) => {
    setRestoring(computer.boxId);
    try {
      await restoreAssistantComputer(computer.boxId);
      toastManager.add({ type: "success", title: `${computer.label.name} is back` });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: `Couldn't restore ${computer.label.name}`,
        description: errorText(cause, "Uno didn't answer. Try again in a minute."),
      });
    } finally {
      setRestoring(null);
      void queryClient.invalidateQueries({ queryKey: ASSISTANT_COMPUTERS_KEY });
    }
  };
  return (
    <section className="flex flex-col gap-2" data-testid="assistants-deleted">
      <h2 className="text-sm font-medium text-muted-foreground">Recently deleted</h2>
      {computers.map((computer) => (
        <div
          key={computer.boxId}
          data-testid="assistants-deleted-row"
          className="flex items-center gap-3 rounded-2xl border border-dashed border-border px-4 py-3"
        >
          <EmojiAvatar emoji={computer.label.emoji} className="opacity-60" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-muted-foreground">
              {computer.label.name}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {keptUntilText(computer.purgeAt)}
            </span>
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={restoring !== null}
            onClick={() => void restore(computer)}
            data-testid="assistants-restore"
          >
            {restoring === computer.boxId ? (
              <LoaderCircleIcon className="size-3.5 animate-spin" />
            ) : null}
            Restore
          </Button>
        </div>
      ))}
      {local.map((assistant) => (
        <div
          key={assistant.projectId}
          data-testid="assistants-deleted-local-row"
          className="flex items-center gap-3 rounded-2xl border border-dashed border-border px-4 py-3"
        >
          <EmojiAvatar emoji={assistant.emoji ?? "🤖"} className="opacity-60" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-muted-foreground">
              {assistant.title}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {keptUntilText(assistant.keepUntil)}
            </span>
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={restoring !== null}
            onClick={() => void restoreHere(assistant)}
            data-testid="assistants-restore-local"
          >
            {restoring === assistant.projectId ? (
              <LoaderCircleIcon className="size-3.5 animate-spin" />
            ) : null}
            Restore
          </Button>
        </div>
      ))}
    </section>
  );
}

function LocalAssistantRow({
  summary,
  machineLabel,
  onOpen,
}: {
  summary: ManagerAssistantSummary;
  machineLabel: string;
  onOpen: () => void;
}) {
  const template = findTemplate(summary.profile?.template ?? null);
  const channels = [
    summary.telegram.configured && summary.telegram.allowedChatIds.length > 0 ? "Telegram" : null,
    summary.slack.configured && summary.slack.allowedChannelIds.length > 0 ? "Slack" : null,
  ].filter((entry): entry is string => entry !== null);
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="assistants-local-row"
      className="flex w-full cursor-pointer items-center gap-3 rounded-2xl border border-border/70 bg-card/40 px-4 py-3.5 text-left transition-colors hover:bg-accent/40"
    >
      <EmojiAvatar emoji={summary.profile?.emoji ?? template?.emoji ?? "🤖"} />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-semibold">{summary.title}</span>
          {template ? (
            <span className="text-xs text-muted-foreground">{template.title}</span>
          ) : null}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {channels.length > 0 ? `${channels.join(" · ")} · ` : ""}On this computer · {machineLabel}
        </span>
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

function MachineAssistantRow({ item, onOpen }: { item: AssistantListItem; onOpen: () => void }) {
  const { label } = item.computer;
  const template = findTemplate(label.template);
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="assistants-machine-row"
      className="flex w-full cursor-pointer items-center gap-3 rounded-2xl border border-border/70 bg-card/40 px-4 py-3.5 text-left transition-colors hover:bg-accent/40"
    >
      <EmojiAvatar emoji={label.emoji} />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-semibold">{label.name}</span>
          {template ? (
            <span className="text-xs text-muted-foreground">{template.title}</span>
          ) : null}
          <StatusPill status={item.status} />
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          Its own computer · {item.computer.boxName}
        </span>
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

function AssistantAvatar({ name, className }: { name: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-10 shrink-0 place-items-center rounded-xl bg-primary font-semibold text-primary-foreground",
        className,
      )}
    >
      {(name.trim()[0] ?? "A").toUpperCase()}
    </span>
  );
}

function StatusDot({ entity }: { entity: AssistantEntity }) {
  const on = entity.telegramOn || entity.slackOn;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span
        className={cn(
          "size-1.5 rounded-full",
          on ? "bg-success" : entity.paused ? "bg-warning" : "bg-muted-foreground/40",
        )}
        aria-hidden
      />
      {on ? "Connected" : entity.paused ? "Paused" : "Not connected yet"}
    </span>
  );
}

function AssistantRow({
  entity,
  machineLabel,
  onOpen,
}: {
  entity: AssistantEntity;
  machineLabel: string;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="assistants-row"
      className="flex w-full cursor-pointer items-center gap-3 rounded-2xl border border-border/70 bg-card/40 px-4 py-3.5 text-left transition-colors hover:bg-accent/40"
    >
      <AssistantAvatar name={entity.name} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-sm font-semibold">{entity.name}</span>
          <StatusDot entity={entity} />
        </span>
        {entity.about ? (
          <span className="block truncate text-xs text-muted-foreground">{entity.about}</span>
        ) : null}
        <span className="block truncate text-xs text-muted-foreground">
          {assistantWhereLine(entity)} · on {machineLabel}
        </span>
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

type Model = ReturnType<typeof useAssistantModel>;

// ── Create: two steps ────────────────────────────────────────────────

const WHERE_OPTIONS: ReadonlyArray<{
  readonly id: AssistantWhere;
  readonly title: string;
  readonly body: string;
  readonly icon: ReactNode;
}> = [
  // One Telegram: a bot of its own from @BotFather (decision 05.10 — Uno's
  // shared bot also carries payments, the course and support).
  {
    id: "telegram",
    title: "Telegram",
    body: "Its own bot, made in @BotFather.",
    icon: <TelegramMark className="size-5" />,
  },
  {
    id: "slack",
    title: "Slack",
    body: "In your team's channels.",
    icon: <SlackBrandMark className="size-5" />,
  },
  {
    id: "here",
    title: "Only here",
    body: "Talk to it in Uno Work. Add Telegram later.",
    icon: <MessageSquareIcon className="size-4 text-muted-foreground" />,
  },
];

function CreateAssistant({
  environmentId,
  machineLabel,
  model,
  onDone,
}: {
  environmentId: EnvironmentId;
  machineLabel: string;
  model: Model;
  onDone: () => void;
}) {
  const answers = model.progress.answers;
  const [step, setStep] = useState<1 | 2>(1);
  const [name, setName] = useState(answers[ASSISTANT_NAME_KEY] ?? "");
  const [about, setAbout] = useState(answers[ASSISTANT_ABOUT_KEY] ?? "");
  const [where, setWhere] = useState<AssistantWhere>("telegram");
  const [saving, setSaving] = useState(false);
  const assistantChat = useAssistantChat();
  const connected = model.entity?.telegramOn === true || model.entity?.slackOn === true;
  // Without the assistants update: the 0.0.156 words and AI picker.
  const teamShown = useTeamShown();

  const saveProfile = async () => {
    setSaving(true);
    try {
      await model.saveProgress(
        withAssistantProfile(model.progress, { name, about, now: new Date().toISOString() }),
      );
      // Its name and job go into its instructions, between markers (best effort:
      // an older daemon without the file API still gets the assistant).
      void readAssistantFile({ environmentId, projectId: ASSISTANT_PROJECT_ID, name: "AGENTS.md" })
        .then(({ content }) =>
          writeAssistantFile({
            environmentId,
            projectId: ASSISTANT_PROJECT_ID,
            name: "AGENTS.md",
            content: withAgentsProfile(content, { name, about }),
          }),
        )
        .catch(() => undefined);
      setStep(2);
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: "Couldn't create the assistant",
        description: errorText(cause, "This computer didn't answer."),
      });
    } finally {
      setSaving(false);
    }
  };

  const pick = (next: AssistantWhere) => {
    setWhere(next);
    void model.saveProgress(withAssistantWhere(model.progress, next)).catch(() => undefined);
  };

  const finish = async () => {
    await model.saveProgress(withAssistantWhere(model.progress, where)).catch(() => undefined);
    if (where === "here") {
      await assistantChat.open();
      return;
    }
    onDone();
  };

  return (
    <section className="flex flex-col gap-5" data-testid="assistants-create-flow">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className={cn("font-medium", step === 1 && "text-foreground")}>1. About it</span>
        <ChevronRightIcon className="size-3" />
        <span className={cn("font-medium", step === 2 && "text-foreground")}>
          2. Where it answers
        </span>
      </div>

      {step === 1 ? (
        <>
          <div className="flex flex-col gap-1">
            <h1 className="text-xl font-semibold tracking-tight">New bot</h1>
            <p className="text-sm text-muted-foreground">
              It lives on {machineLabel} and answers while the computer is on.
            </p>
          </div>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">Name</span>
            <Input
              autoFocus
              value={name}
              maxLength={ASSISTANT_NAME_MAX}
              placeholder={DEFAULT_ASSISTANT_NAME}
              onChange={(event) => setName(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void saveProfile();
                }
              }}
              data-testid="assistants-name"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">
              What it does <span className="font-normal text-muted-foreground">(optional)</span>
            </span>
            <Textarea
              value={about}
              maxLength={ASSISTANT_ABOUT_MAX}
              rows={2}
              placeholder={
                teamShown
                  ? "For example: keeps my calendar and sends me a plan for the day"
                  : "For example: answers my customers' questions about prices and opening hours"
              }
              onChange={(event) => setAbout(event.currentTarget.value)}
              data-testid="assistants-about"
            />
          </label>
          <div className="flex justify-end">
            <Button onClick={() => void saveProfile()} disabled={saving}>
              Next
              <ChevronRightIcon className="size-4" />
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="flex flex-col gap-1">
            <h1 className="text-xl font-semibold tracking-tight">
              Where should {name.trim() || DEFAULT_ASSISTANT_NAME} answer?
            </h1>
            <p className="text-sm text-muted-foreground">
              It answers while {machineLabel} is on. To answer around the clock, keep it awake in
              Settings → Computer.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup">
            {WHERE_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={where === option.id}
                onClick={() => pick(option.id)}
                data-testid={`assistants-where-${option.id}`}
                className={cn(
                  "flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-left transition-colors",
                  where === option.id
                    ? "border-primary/60 bg-primary/[0.04] ring-1 ring-primary/30"
                    : "border-border/70 hover:bg-accent/40",
                )}
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-background">
                  {option.icon}
                </span>
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    {option.title}
                    {option.id === "telegram" ? (
                      <span className="rounded-full bg-primary/10 px-1.5 py-px text-[10px] font-medium text-primary">
                        Recommended
                      </span>
                    ) : null}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {option.id === "telegram" && !teamShown
                      ? "Its own bot: about a minute in @BotFather."
                      : option.body}
                  </span>
                </span>
              </button>
            ))}
          </div>
          <div
            className="rounded-2xl border border-border p-4"
            data-testid="assistants-where-panel"
          >
            {where === "telegram" ? (
              <AssistantTelegramPanel key="own" environmentId={environmentId} initialMode="own" />
            ) : where === "slack" ? (
              <AssistantSlackPanel environmentId={environmentId} />
            ) : (
              <p className="text-sm text-muted-foreground">
                Talk to it in Uno Work. Telegram and Slack can be added later from its card.
              </p>
            )}
          </div>
          {teamShown ? (
            <AssistantAiChoice
              environmentId={environmentId}
              name={name.trim() || DEFAULT_ASSISTANT_NAME}
              computer={machineLabel}
              className="rounded-2xl border border-border p-4"
            />
          ) : (
            <AssistantPowerPicker
              environmentId={environmentId}
              heading={`What powers ${name.trim() || DEFAULT_ASSISTANT_NAME}`}
              className="rounded-2xl border border-border p-4"
            />
          )}
          <div className="flex items-center justify-between gap-2">
            <Button variant="ghost" onClick={() => setStep(1)}>
              Back
            </Button>
            <Button
              variant={where === "here" || connected ? "default" : "outline"}
              onClick={() => void finish()}
              data-testid="assistants-finish"
            >
              {where === "here" ? (
                <>
                  <MessageSquareIcon className="size-4" />
                  Talk to it
                </>
              ) : connected ? (
                <>
                  <CheckIcon className="size-4" />
                  Done
                </>
              ) : (
                "Finish later"
              )}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

// ── The assistant's card ─────────────────────────────────────────────

function AssistantCard({
  classic = false,
  environmentId,
  machineLabel,
  entity,
  model,
  onDeleted,
}: {
  /** The 0.0.105 card: the account has no new assistants (see AssistantsView). */
  classic?: boolean;
  environmentId: EnvironmentId;
  machineLabel: string;
  entity: AssistantEntity;
  model: Model;
  onDeleted: () => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const devMode = useDevMode();
  const assistantChat = useAssistantChat();
  const { conversations, openConversation } = useAssistantConversations();
  const [connecting, setConnecting] = useState<ConnectChannel | null>(null);
  const [busy, setBusy] = useState(false);
  const summary = model.summary.data ?? null;
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["uno-assistant"] });

  const setPaused = async (paused: boolean) => {
    if (!summary) return;
    setBusy(true);
    try {
      const tg = summary.telegram;
      if (tg.configured && tg.allowedChatIds.length > 0) {
        await saveAssistantTelegram({
          environmentId,
          projectId: summary.projectId,
          allowedChatIds: tg.allowedChatIds,
          enabled: !paused,
          defaultModelSelection: tg.defaultModelSelection,
          addressing: tg.addressing,
        });
      }
      const sl = summary.slack;
      if (sl.configured) {
        await saveAssistantSlack({
          environmentId,
          projectId: summary.projectId,
          allowedChannelIds: sl.allowedChannelIds,
          enabled: !paused,
        });
      }
      toastManager.add({
        type: "success",
        title: paused ? `${entity.name} is paused` : `${entity.name} answers again`,
      });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: paused ? "Couldn't pause" : "Couldn't turn it back on",
        description: errorText(cause, "This computer didn't answer."),
      });
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const remove = async () => {
    const api = readLocalApi();
    const confirmed = api
      ? await api.dialogs.confirm(
          [
            `Delete ${entity.name}?`,
            "It stops answering in Telegram and Slack. Its conversations stay in Uno Work.",
          ].join("\n"),
        )
      : window.confirm(`Delete ${entity.name}?`);
    if (!confirmed) return;
    setBusy(true);
    try {
      if (summary) {
        const tg = summary.telegram;
        if (tg.configured) {
          await saveAssistantTelegram({
            environmentId,
            projectId: summary.projectId,
            allowedChatIds: [],
            enabled: false,
            defaultModelSelection: tg.defaultModelSelection,
            addressing: tg.addressing,
          });
        }
        if (summary.slack.configured) {
          const install = await getSlackInstall({
            environmentId,
            projectId: ASSISTANT_PROJECT_ID,
          }).catch(() => null);
          if (install?.installed) {
            await removeSlackInstall({ environmentId, projectId: ASSISTANT_PROJECT_ID });
          } else {
            await saveAssistantSlack({
              environmentId,
              projectId: summary.projectId,
              allowedChannelIds: summary.slack.allowedChannelIds,
              enabled: false,
            });
          }
        }
      }
      await model.saveProgress(withoutAssistant(model.progress));
      onDeleted();
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: "Couldn't delete the assistant",
        description: errorText(cause, "This computer didn't answer."),
      });
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const channelRow = (channel: ConnectChannel) => {
    const isTelegram = channel === "telegram";
    const on = isTelegram ? entity.telegramOn : entity.slackOn;
    const paused = isTelegram ? entity.telegramPaused : entity.slackPaused;
    return (
      <div className="flex items-center gap-3 py-2.5" key={channel}>
        <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-background">
          {isTelegram ? <TelegramMark className="size-4" /> : <SlackBrandMark className="size-4" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{isTelegram ? "Telegram" : "Slack"}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {on
              ? isTelegram && entity.telegramBot
                ? `Connected · @${entity.telegramBot}`
                : "Connected"
              : paused
                ? "Paused"
                : "Not connected"}
          </span>
        </span>
        {on && isTelegram && entity.telegramBot ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => openInstallDocs(`https://t.me/${entity.telegramBot}`)}
          >
            Open Telegram
          </Button>
        ) : !on && !paused ? (
          <Button
            size="xs"
            variant={isTelegram ? "default" : "outline"}
            onClick={() => setConnecting(channel)}
            data-testid={`assistants-connect-${channel}`}
          >
            Connect
          </Button>
        ) : null}
      </div>
    );
  };

  return (
    <section className="flex flex-col gap-5" data-testid="assistants-card">
      <div className="flex items-start gap-3">
        <AssistantAvatar name={entity.name} className="size-12 text-lg" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-xl font-semibold tracking-tight">{entity.name}</h1>
            <StatusDot entity={entity} />
          </div>
          {entity.about ? (
            <p className="mt-0.5 text-sm text-muted-foreground">{entity.about}</p>
          ) : null}
        </div>
        <Button
          size="sm"
          onClick={() => void assistantChat.open()}
          disabled={assistantChat.opening}
        >
          <MessageSquareIcon className="size-4" />
          Talk here
        </Button>
      </div>

      <Block title="Answers in">
        <div className="divide-y divide-border/60">
          {channelRow("telegram")}
          {channelRow("slack")}
        </div>
      </Block>

      <Block title="Lives on">
        <div className="flex items-center gap-3 py-1">
          <MonitorIcon className="size-4 text-muted-foreground" />
          <span className="text-sm">{machineLabel}</span>
          {classic ? (
            <span className="ml-auto text-xs text-muted-foreground">{ONE_ASSISTANT_NOTE}</span>
          ) : null}
        </div>
      </Block>

      <Block title="Last conversations">
        {conversations.length === 0 ? (
          <p className="py-1 text-sm text-muted-foreground">No conversations yet.</p>
        ) : (
          <ul className="flex flex-col">
            {conversations.slice(0, 5).map((thread) => (
              <li key={thread.id}>
                <button
                  type="button"
                  onClick={() => void openConversation(thread.id as ThreadId)}
                  className="-mx-2 flex w-[calc(100%+1rem)] cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-accent/50"
                >
                  <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{thread.title}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatRelativeTimeLabel(thread.updatedAt ?? thread.createdAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Block>

      <div className="flex flex-wrap items-center gap-2">
        {entity.telegramOn || entity.slackOn ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void setPaused(true)}>
            <PauseIcon className="size-3.5" />
            Pause
          </Button>
        ) : entity.paused ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void setPaused(false)}>
            <PlayIcon className="size-3.5" />
            Resume
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          className="text-destructive hover:text-destructive"
          disabled={busy}
          onClick={() => void remove()}
          data-testid="assistants-delete"
        >
          <Trash2Icon className="size-3.5" />
          Delete
        </Button>
        {devMode ? (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            onClick={() =>
              void navigate({
                to: "/settings/environment/$environmentId/assistants",
                params: { environmentId },
              })
            }
          >
            <Settings2Icon className="size-3.5" />
            Advanced settings
          </Button>
        ) : null}
      </div>

      <ConnectChannelDialog
        {...(classic ? {} : { telegramMode: "own" as const })}
        environmentId={environmentId}
        channel={connecting}
        onClose={() => {
          setConnecting(null);
          refresh();
        }}
      />
    </section>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-border/70 px-4 py-3">
      <h2 className="pb-1 text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
        {title}
      </h2>
      {children}
    </section>
  );
}
