/**
 * Step 5 — tools the AI can work in.
 * - Google Drive, GitHub, Notion, Gmail & Calendar: the account's own OAuth
 *   grants, kept by the console; the computer's agents get their tools in the
 *   built-in uno-work MCP server (`/api/manager/connectors`). "Connect" opens
 *   the provider's consent in a small window; the row turns "Connected ·
 *   <account>" when the grant lands. A provider the console has no OAuth app
 *   for yet is shown, marked Soon, not clickable. A computer with neither a
 *   machine token nor an Uno account key says "Sign in to Uno to connect"
 *   instead (audit 27.10 #6). GitHub here is git access (clone and push),
 *   not a chat tool, unless the console offers its tools; it falls back to
 *   this computer's own `gh` sign-in.
 * - Every piece takes the computer it talks to (`environmentId`): an
 *   assistant's page connects through the Uno Work where the assistant works
 *   (decision 28.10, item 12), not the window's.
 * - Email for your AI (first, when the account has it): the computer's own
 *   address on uno4.me for sign-ups and mail the AI writes as itself, with
 *   Copy and "Change name" (`/api/manager/mail`, spec 20.10). Hidden
 *   entirely while the console doesn't report a mailbox.
 * - Your own tool: a remote MCP server by address, checked first (it must
 *   answer and list its tools), then handed to every agent in new chats
 *   (`settings.mcpServers`, see customMcpServers.ts on the daemon).
 * - `AssistantMcpForm`: the same, for ONE assistant (`/api/manager/assistant/mcp`):
 *   only its chats get the tools, also in its sandbox.
 * - The person's own computer, on top of the list in this step, for an account
 *   with the feature (`localComputer/`).
 */
import {
  type EnvironmentId,
  UNO_MCP_SERVER_NAME_PATTERN,
  type UnoMcpServer,
} from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  CheckIcon,
  Loader2Icon,
  MailIcon,
  PencilIcon,
  PlusIcon,
  ServerIcon,
  StarIcon,
  XIcon,
} from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";

import { accountTransport } from "../../../account/unoAccount";
import { usePrimaryEnvironmentId } from "../../../environments/primary";
import {
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "../../../environments/settings/serverSettings";
import { useSettings, useUpdateSettings } from "../../../hooks/useSettings";
import {
  addAssistantMcp,
  changeAgentMailAddress,
  connectGithubAccount,
  disconnectConnector,
  getAgentMail,
  getGithubAccount,
  listAssistantMcp,
  listConnectors,
  openAuthWindow,
  probeMcpServer,
  removeAssistantMcp,
  startConnector,
  updateConnectorById,
  type ConnectorProvider,
  type McpProbeResult,
  type SetupConnector,
} from "../../../lib/setupApi";
import { useSourceControlDiscovery } from "../../../lib/sourceControlDiscoveryState";
import { cn } from "../../../lib/utils";
import { useMyComputers } from "../../../localComputer/useMyComputers";
import { useConnectorSignInWatches } from "../../../uno2/useConnectorSignInWatch";
import { uno2QueryKeys } from "../../../uno2/useUno2Data";
import { GitHubIcon } from "../../Icons";
import { CopyButton } from "../../computer/computerUi";
import { LocalComputerConnector } from "../../localComputer/LocalComputerConnector";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";
import { toastManager } from "../../ui/toast";
import {
  GmailMark,
  GoogleCalendarMark,
  GoogleDriveMark,
  MicrosoftMark,
  NotionMark,
} from "../brandMarks";
import {
  connectorShown,
  connectorSignedIn,
  connectorsGate,
  GITHUB_FOR_GIT_LINE,
} from "../connectorSignIn.logic";
import {
  canAddAnotherAccount,
  connectorAccountCaption,
  isDefaultAccountRow,
} from "../multiAccountConnectors.logic";
import { ConnectedBadge, SetupHeading, SetupShell, SoonBadge } from "../SetupShell";
import { useSetupNavigation } from "../useSetupNavigation";
import { maskServerUrl } from "../../connectors/connectorsCatalog.logic";
import {
  AGENT_MAIL_NAME_HINT,
  agentMailChangeError,
  agentMailDomain,
  agentMailLocalProblem,
  agentMailPreview,
  agentMailRowVisible,
  normalizeAgentMailLocal,
} from "../agentMail.logic";

/** A short config name from the server's address: `mcp.context7.com` → `context7`. */
export function mcpServerNameFromUrl(url: string, taken: ReadonlyArray<string>): string | null {
  let host: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    host = parsed.hostname;
  } catch {
    return null;
  }
  const labels = host
    .toLowerCase()
    .split(".")
    .filter((label) => label && !["mcp", "www", "api"].includes(label));
  const base =
    (labels.length > 1 ? labels[labels.length - 2] : labels[0])
      ?.replace(/[^a-z0-9_-]/g, "-")
      .replace(/^-+/, "")
      .slice(0, 40) || "tool";
  let name = UNO_MCP_SERVER_NAME_PATTERN.test(base) ? base : "tool";
  for (let n = 2; taken.includes(name); n += 1) name = `${base}-${n}`.slice(0, 48);
  return name;
}

/** Plain words for a failed check of a server. */
export function mcpProbeProblem(result: McpProbeResult): string {
  if (result.needsAuth) {
    return "This server asks for a sign-in. Use an address that includes its key, or add it anyway and your AI will ask when it needs to.";
  }
  if (result.error) return `It didn't answer like a tool server: ${result.error}`;
  return "It didn't answer like a tool server.";
}

export interface ProviderMeta {
  readonly provider: ConnectorProvider;
  readonly name: string;
  readonly description: string;
  readonly logo: ReactNode;
}

/** The mockup's order and words; the console's list fills in the state. */
export const PROVIDERS: ReadonlyArray<ProviderMeta> = [
  {
    provider: "google-drive",
    name: "Google Drive",
    description: "Only files Uno created or you picked for it — not your whole Drive.",
    logo: <GoogleDriveMark className="size-5" />,
  },
  {
    provider: "github",
    name: "GitHub",
    description: "Reads and pushes to all your repos, private ones too; issues and PRs.",
    logo: <GitHubIcon className="size-5" />,
  },
  {
    provider: "notion",
    name: "Notion",
    description: "Only the pages you shared with Uno; reads and edits them.",
    logo: <NotionMark className="size-5 text-foreground" />,
  },
  {
    provider: "gmail",
    name: "Gmail & Calendar",
    description: "Reads, drafts and sends mail, can move it to Trash; reads your calendar.",
    logo: (
      <>
        <GmailMark className="size-4" />
        <GoogleCalendarMark className="size-3.5" />
      </>
    ),
  },
  // Only where the console offers it (`connectorShown`).
  {
    provider: "microsoft",
    name: "Outlook & Teams calendar",
    description: "Reads your Outlook calendar, Teams meetings too, for the Notetaker and your AI.",
    logo: <MicrosoftMark className="size-4.5" />,
  },
];

/** The rows a connectors list shows, given what the console listed. */
export function shownProviders(
  connectors: ReadonlyArray<SetupConnector> | undefined,
): ReadonlyArray<ProviderMeta> {
  return PROVIDERS.filter((meta) => connectorShown(meta.provider, connectors ?? []));
}

function Row({
  logo,
  name,
  description,
  side,
  muted = false,
  first = false,
  done = false,
  testId,
}: {
  logo: ReactNode;
  name: string;
  description: ReactNode;
  side: ReactNode;
  muted?: boolean;
  first?: boolean;
  done?: boolean;
  testId?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-4 px-4 py-3.5 max-sm:flex-wrap max-sm:gap-x-3 max-sm:gap-y-2.5 sm:px-5",
        !first && "border-t border-border",
        done && "bg-success/[0.03]",
      )}
      aria-disabled={muted || undefined}
      data-testid={testId}
    >
      <span
        className={cn(
          "flex size-10 shrink-0 items-center justify-center gap-0.5 rounded-xl border border-border bg-background",
          muted && "opacity-60",
        )}
      >
        {logo}
      </span>
      <div className={cn("min-w-0 flex-1 max-sm:basis-[70%]", muted && "opacity-60")}>
        <div className="font-medium">{name}</div>
        <div className="mt-0.5 text-sm text-muted-foreground">{description}</div>
      </div>
      {/* On a phone the button goes under the text: beside it the text had 90px. */}
      <div className="shrink-0 max-sm:max-w-full max-sm:ps-13">{side}</div>
    </div>
  );
}

export const CONNECTORS_KEY = ["uno-setup", "connectors"] as const;

export function useConnectors(environmentId: ReturnType<typeof usePrimaryEnvironmentId>) {
  return useQuery({
    queryKey: [...CONNECTORS_KEY, environmentId],
    queryFn: async () => {
      try {
        return await listConnectors({ environmentId: environmentId! });
      } catch {
        // An older daemon without the route, or the account out of reach:
        // the providers offer to try again, your own server still works.
        return { available: false, reason: "unavailable", connectors: [] };
      }
    },
    enabled: environmentId !== null,
    staleTime: 10_000,
  });
}

/**
 * Work 2.0 Settings → Connectors (Misha 14.12): the account's services only,
 * so the rows say nothing about computers. v1 and the setup keep their words.
 */
const AccountLevelCopy = createContext(false);

const GITHUB_ACCOUNT_KEY = ["uno-setup", "github-account"] as const;
/** How long to keep checking after GitHub's page opened. */
const GITHUB_WAIT_MS = 180_000;

/**
 * GitHub of the account (the Uno GitHub App): one Connect, the repositories
 * picked on GitHub's page, and git on every cloud computer signs in by itself.
 * Off a cloud computer (or an older console) it falls back to this
 * computer's own `gh` sign-in.
 */
function GitHubAccountRow({
  first,
  environmentId,
}: {
  first: boolean;
  environmentId: EnvironmentId | null;
}) {
  const accountLevel = useContext(AccountLevelCopy);
  const [waitingUntil, setWaitingUntil] = useState<number | null>(null);
  const account = useQuery({
    queryKey: [...GITHUB_ACCOUNT_KEY, environmentId],
    queryFn: () => getGithubAccount({ environmentId: environmentId! }),
    enabled: environmentId !== null,
    retry: false,
    refetchInterval: waitingUntil !== null ? 3000 : false,
  });
  const state = account.data;
  const connected = state?.connected === true;
  useEffect(() => {
    if (waitingUntil === null) return;
    if (connected) {
      setWaitingUntil(null);
      return;
    }
    const timer = window.setTimeout(() => setWaitingUntil(null), waitingUntil - Date.now());
    return () => window.clearTimeout(timer);
  }, [waitingUntil, connected]);

  if (account.isError || (state && !state.available)) {
    return <GitHubMachineRow first={first} environmentId={environmentId} />;
  }

  const open = async () => {
    if (!environmentId) return;
    try {
      const { authorizeUrl } = await connectGithubAccount({ environmentId });
      setWaitingUntil(Date.now() + GITHUB_WAIT_MS);
      await openAuthWindow(authorizeUrl, "uno-connector");
      await account.refetch();
    } catch (cause) {
      setWaitingUntil(null);
      toastManager.add({
        type: "error",
        title: "Couldn’t open GitHub",
        description: cause instanceof Error ? cause.message : undefined,
      });
    }
  };
  const waiting = waitingUntil !== null && !connected;
  return (
    <Row
      first={first}
      done={connected}
      logo={<GitHubIcon className="size-5" />}
      name="GitHub"
      testId="setup-connector-github"
      description={
        connected ? (
          <span className="flex min-w-0 flex-col gap-0.5">
            <ConnectedBadge>
              Connected{state.accounts.length > 0 ? ` · ${state.accounts.join(", ")}` : ""}
            </ConnectedBadge>
            <span>{GITHUB_FOR_GIT_LINE} Not a tool in chats.</span>
          </span>
        ) : accountLevel ? (
          `${GITHUB_FOR_GIT_LINE} You pick the repos on GitHub.`
        ) : (
          `${GITHUB_FOR_GIT_LINE} On every computer; you pick the repos on GitHub.`
        )
      }
      side={
        !state ? (
          <Loader2Icon className="size-4 animate-spin text-muted-foreground" />
        ) : (
          <Button
            size="sm"
            variant={connected ? "ghost" : "outline"}
            disabled={waiting}
            onClick={() => void open()}
            data-testid="setup-connect-github-account"
          >
            {waiting ? <Loader2Icon className="size-3.5 animate-spin" /> : null}
            {waiting ? "Waiting for GitHub" : connected ? "Choose repositories" : "Connect"}
          </Button>
        )
      }
    />
  );
}

/** This computer's own `gh` sign-in — GitHub's fallback while the connector isn't available. */
function GitHubMachineRow({
  first,
  environmentId,
}: {
  first: boolean;
  environmentId: EnvironmentId | null;
}) {
  const accountLevel = useContext(AccountLevelCopy);
  const discovery = useSourceControlDiscovery({ environmentId });
  const navigate = useNavigate();
  const line = accountLevel
    ? GITHUB_FOR_GIT_LINE
    : `${GITHUB_FOR_GIT_LINE} With the computer’s GitHub sign-in.`;
  const github = discovery.data?.sourceControlProviders.find((item) => item.kind === "github");
  const signedIn = github?.auth.status === "authenticated";
  const account = github?.auth.account._tag === "Some" ? github.auth.account.value : null;
  return (
    <Row
      first={first}
      done={signedIn}
      logo={<GitHubIcon className="size-5" />}
      name="GitHub"
      testId="setup-connector-github"
      description={
        signedIn ? (
          <span className="flex min-w-0 flex-col gap-0.5">
            <ConnectedBadge>Connected{account ? ` · ${account}` : ""}</ConnectedBadge>
            <span>{line}</span>
          </span>
        ) : (
          line
        )
      }
      side={
        discovery.isPending && !discovery.data ? (
          <Loader2Icon className="size-4 animate-spin text-muted-foreground" />
        ) : signedIn ? null : (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void navigate({ to: "/settings/source-control" })}
          >
            Connect
          </Button>
        )
      }
    />
  );
}

const AGENT_MAIL_KEY = ["uno-setup", "agent-mail"] as const;

/** The computer's own mailbox; undefined (row hidden) until the daemon answers, or on any error. */
function useAgentMail(environmentId: ReturnType<typeof usePrimaryEnvironmentId>) {
  return useQuery({
    queryKey: [...AGENT_MAIL_KEY, environmentId],
    queryFn: () => getAgentMail({ environmentId: environmentId! }),
    enabled: environmentId !== null,
    retry: false,
    staleTime: 30_000,
  });
}

/** "Email for your AI": the address, Copy, Change name. */
function AgentMailRow({
  environmentId,
  mailbox,
}: {
  environmentId: NonNullable<ReturnType<typeof usePrimaryEnvironmentId>>;
  mailbox: { readonly address: string; readonly local: string };
}) {
  const [renaming, setRenaming] = useState(false);
  return (
    <>
      <Row
        first
        logo={<MailIcon className="size-5 text-muted-foreground" />}
        name="Email for your AI"
        testId="setup-connector-agent-mail"
        description={
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-1">
              <span
                className="truncate font-mono text-sm text-foreground"
                data-testid="agent-mail-address"
              >
                {mailbox.address}
              </span>
              <CopyButton value={mailbox.address} label="email address" />
            </span>
            <span>
              Its own address for sign-ups and letters it writes. Your mail stays in Gmail.
            </span>
          </span>
        }
        side={
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setRenaming(true)}
            data-testid="agent-mail-change-name"
          >
            Change name
          </Button>
        }
      />
      <AgentMailRenameDialog
        open={renaming}
        onOpenChange={setRenaming}
        environmentId={environmentId}
        mailbox={mailbox}
      />
    </>
  );
}

function AgentMailRenameDialog({
  open,
  onOpenChange,
  environmentId,
  mailbox,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  environmentId: NonNullable<ReturnType<typeof usePrimaryEnvironmentId>>;
  mailbox: { readonly address: string; readonly local: string };
}) {
  const queryClient = useQueryClient();
  const domain = agentMailDomain(mailbox.address);
  const [value, setValue] = useState(mailbox.local);
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setValue(mailbox.local);
    setTouched(false);
    setServerError(null);
  }, [open, mailbox.local]);

  const local = normalizeAgentMailLocal(value);
  const problem = agentMailLocalProblem(value);
  const unchanged = local === mailbox.local;
  const shownProblem = serverError ?? (touched && !unchanged ? problem : null);

  const save = async () => {
    setTouched(true);
    if (problem !== null || unchanged || pending) return;
    setPending(true);
    setServerError(null);
    try {
      const { address } = await changeAgentMailAddress({ environmentId, local });
      await queryClient.invalidateQueries({ queryKey: AGENT_MAIL_KEY });
      onOpenChange(false);
      toastManager.add({
        type: "success",
        title: "Address changed",
        description: `Your AI now gets mail at ${address}. Mail to the old address still arrives for 30 days.`,
      });
    } catch (cause) {
      setServerError(agentMailChangeError(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>Change the email name</DialogTitle>
          <DialogDescription>
            Pick the name before @{domain}. Mail to {mailbox.address} keeps arriving for 30 days.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex items-center gap-2">
            <Input
              className="min-w-0 flex-1 font-mono"
              value={value}
              autoFocus
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              maxLength={40}
              aria-label="Email name"
              aria-invalid={shownProblem !== null || undefined}
              onChange={(event) => {
                setValue(event.target.value);
                setTouched(true);
                setServerError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") void save();
              }}
              data-testid="agent-mail-name-input"
            />
            <span className="shrink-0 font-mono text-sm text-muted-foreground">@{domain}</span>
          </div>
          <div className="mt-3 text-sm">
            <span className="text-muted-foreground">New address: </span>
            <span className="font-mono" data-testid="agent-mail-preview">
              {agentMailPreview(value, domain)}
            </span>
          </div>
          <div
            className={cn(
              "mt-2 text-xs",
              shownProblem ? "text-destructive-foreground" : "text-muted-foreground",
            )}
            role={shownProblem ? "alert" : undefined}
          >
            {shownProblem ?? AGENT_MAIL_NAME_HINT}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={pending || unchanged || problem !== null}
            onClick={() => void save()}
            data-testid="agent-mail-save"
          >
            {pending ? <Loader2Icon className="size-3.5 animate-spin" /> : null}
            {pending ? "Saving" : "Save"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ProviderRow({
  meta,
  connector,
  first,
  pending,
  isDefaultAccount = false,
  multiAccount = false,
  canAddAccount = false,
  addingAccount = false,
  onConnect,
  onAddAccount,
  onRename,
  onSetDefault,
  onDisconnect,
  onSignIn,
  outdated = false,
  checking = false,
  onRetry = null,
}: {
  meta: ProviderMeta;
  connector: SetupConnector | undefined;
  first: boolean;
  pending: "connect" | "disconnect" | "update" | null;
  isDefaultAccount?: boolean;
  multiAccount?: boolean;
  canAddAccount?: boolean;
  addingAccount?: boolean;
  onConnect: () => void;
  onAddAccount?: (() => void) | null;
  onRename?: ((label: string) => void) | null;
  onSetDefault?: (() => void) | null;
  onDisconnect: () => void;
  /** Set when the computer isn't signed in to Uno: the row offers that instead of "Soon". */
  onSignIn?: (() => void) | null;
  /** The console doesn't serve this computer yet (a Mac, before the console update). */
  outdated?: boolean;
  /** The account hasn't answered yet: "Soon" would be a guess. */
  checking?: boolean;
  /** The account didn't answer: ask again. */
  onRetry?: (() => void) | null;
}) {
  const accountLevel = useContext(AccountLevelCopy);
  const available = connector?.available === true;
  const connected = connectorSignedIn(connector);
  const caption = connectorAccountCaption(connector);
  const [editingLabel, setEditingLabel] = useState(false);
  const [draftLabel, setDraftLabel] = useState("");
  const submitRename = () => {
    const trimmed = draftLabel.trim();
    if (!onRename || !trimmed) return;
    onRename(trimmed);
    setEditingLabel(false);
  };
  let side: ReactNode;
  if (!available && onSignIn) {
    side = (
      <Button
        size="sm"
        variant="outline"
        onClick={onSignIn}
        data-testid={`setup-sign-in-${meta.provider}`}
      >
        Sign in to Uno
      </Button>
    );
  } else if (!available && checking) {
    side = (
      <Loader2Icon
        className="size-4 animate-spin text-muted-foreground"
        role="status"
        aria-label={`Checking ${meta.name}`}
      />
    );
  } else if (!available && onRetry) {
    side = (
      <Button size="sm" variant="outline" onClick={onRetry}>
        Try again
      </Button>
    );
  } else if (!available) side = <SoonBadge />;
  else if (connected) {
    side = (
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {multiAccount && !isDefaultAccount && onSetDefault ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={pending !== null}
            onClick={onSetDefault}
            data-testid={`setup-connector-set-default-${connector?.id ?? meta.provider}`}
          >
            {pending === "update" ? (
              <Loader2Icon className="size-3.5 animate-spin" />
            ) : (
              <StarIcon className="size-3.5" />
            )}
            Set as default
          </Button>
        ) : null}
        {onRename && !editingLabel ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={pending !== null}
            onClick={() => {
              setDraftLabel(connector?.label ?? connector?.account ?? "");
              setEditingLabel(true);
            }}
            aria-label="Rename account"
            data-testid={`setup-connector-rename-${connector?.id ?? meta.provider}`}
          >
            <PencilIcon className="size-3.5" />
          </Button>
        ) : null}
        {canAddAccount && onAddAccount ? (
          <Button
            size="sm"
            variant="outline"
            disabled={pending !== null || addingAccount}
            onClick={onAddAccount}
            data-testid={`setup-add-account-${meta.provider}`}
          >
            {addingAccount ? (
              <Loader2Icon className="size-3.5 animate-spin" />
            ) : (
              <PlusIcon className="size-3.5" />
            )}
            {addingAccount ? "Connecting…" : "Add account"}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" disabled={pending !== null} onClick={onDisconnect}>
          {pending === "disconnect" ? <Loader2Icon className="size-3.5 animate-spin" /> : null}
          Disconnect
        </Button>
      </div>
    );
  } else {
    side = (
      <Button
        size="sm"
        variant="outline"
        disabled={pending !== null}
        onClick={onConnect}
        data-testid={`setup-connect-${meta.provider}`}
      >
        {pending === "connect" ? <Loader2Icon className="size-3.5 animate-spin" /> : null}
        {pending === "connect" ? "Connecting" : connector?.needsReconnect ? "Reconnect" : "Connect"}
      </Button>
    );
  }
  return (
    <Row
      first={first}
      done={connected}
      muted={!available && !onSignIn && !checking && !onRetry}
      logo={meta.logo}
      name={meta.name}
      testId={`setup-connector-${meta.provider}`}
      description={
        !available && onSignIn ? (
          "Sign in to Uno to connect."
        ) : !available && onRetry ? (
          "Your Uno account didn’t answer."
        ) : !available && outdated ? (
          accountLevel ? (
            "Comes with the next Uno update."
          ) : (
            "Connecting from the computer comes with the next Uno update. It works from your cloud computers today."
          )
        ) : connected ? (
          editingLabel && onRename ? (
            <form
              className="mt-1 flex flex-wrap items-center gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                submitRename();
              }}
            >
              <Input
                size="sm"
                className="max-w-[220px]"
                value={draftLabel}
                onChange={(event) => setDraftLabel(event.target.value)}
                aria-label="Account name"
                placeholder="e.g. Work"
                data-testid={`setup-connector-rename-input-${connector?.id ?? meta.provider}`}
              />
              <Button
                type="submit"
                size="xs"
                variant="outline"
                disabled={pending !== null || !draftLabel.trim()}
                data-testid={`setup-connector-rename-save-${connector?.id ?? meta.provider}`}
              >
                <CheckIcon className="size-3.5" />
                Save
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={pending !== null}
                onClick={() => setEditingLabel(false)}
              >
                <XIcon className="size-3.5" />
              </Button>
            </form>
          ) : (
            <span className="flex flex-wrap items-center gap-1.5">
              <ConnectedBadge>Connected{caption ? ` · ${caption}` : ""}</ConnectedBadge>
              {isDefaultAccount ? (
                <Badge
                  variant="secondary"
                  size="sm"
                  data-testid={`setup-connector-default-${meta.provider}`}
                >
                  Default
                </Badge>
              ) : null}
            </span>
          )
        ) : connector?.needsReconnect ? (
          "It stopped working. Sign in again to keep it."
        ) : (
          meta.description
        )
      }
      side={side}
    />
  );
}

/**
 * "Paste its address → Add": checks the server first (it must answer and list
 * its tools), then saves. Shared by the computer's own servers and an
 * assistant's (`AssistantMcpForm`).
 */
function McpAddRow({
  environmentId,
  title,
  lead,
  exists,
  save,
  testIdPrefix,
}: {
  environmentId: EnvironmentId | null;
  title: string;
  lead: string;
  /** Already added (by address). */
  exists: (url: string) => boolean;
  /** Saves the server; a thrown error's message is shown. */
  save: (url: string) => Promise<void>;
  testIdPrefix: string;
}) {
  const [url, setUrl] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unchecked, setUnchecked] = useState<string | null>(null);

  const add = async (force = false) => {
    const value = url.trim();
    if (!mcpServerNameFromUrl(value, [])) {
      setError("Paste the server’s https:// address, e.g. https://mcp.example.com/mcp");
      return;
    }
    if (exists(value)) {
      setError("This server is already added.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      if (!force && environmentId) {
        let result: McpProbeResult | null = null;
        try {
          result = await probeMcpServer({ environmentId, url: value });
        } catch {
          result = null; // an older daemon can't check: add as before
        }
        if (result && !result.ok) {
          setError(mcpProbeProblem(result));
          setUnchecked(value);
          return;
        }
      }
      await save(value);
      setUrl("");
      setUnchecked(null);
      toastManager.add({ type: "success", title: "MCP server added" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't save.");
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex items-start gap-4 border-t border-border px-4 py-3.5 first:border-t-0 sm:px-5">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-background">
        <ServerIcon className="size-5 text-muted-foreground" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-medium">{title}</div>
        <div className="mt-0.5 text-sm text-muted-foreground">{lead}</div>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Input
            className="min-w-[220px] flex-1 font-mono"
            placeholder="https://mcp.example.com/mcp"
            value={url}
            onChange={(event) => {
              setUrl(event.target.value);
              setError(null);
              setUnchecked(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") void add();
            }}
            aria-label="MCP server address"
            spellCheck={false}
            autoComplete="off"
            data-testid={`${testIdPrefix}-url`}
          />
          <Button
            variant="outline"
            size="sm"
            onClick={() => void add()}
            disabled={pending || !url.trim()}
            data-testid={`${testIdPrefix}-add`}
          >
            {pending ? <Loader2Icon className="size-3.5 animate-spin" /> : null}
            {pending ? "Checking" : "Add"}
          </Button>
        </div>
        {error ? (
          <div className="mt-2 text-xs text-destructive-foreground" role="alert">
            {error}
            {unchecked === url.trim() ? (
              <>
                {" "}
                <button
                  type="button"
                  className="font-medium text-primary hover:underline"
                  onClick={() => void add(true)}
                >
                  Add anyway
                </button>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The computer's own servers (`settings.mcpServers` of the window's computer). */
function McpServers({
  environmentId,
  scoped = false,
}: {
  environmentId: EnvironmentId | null;
  /** The servers of that computer (an assistant's), not of the one serving this page. */
  scoped?: boolean;
}) {
  const pageServers = useSettings((settings) => settings.mcpServers);
  const { updateSettings: updatePageSettings } = useUpdateSettings();
  const scopedSettings = useEnvironmentSettings(scoped ? environmentId : null);
  const { updateSettings: updateScopedSettings } = useUpdateEnvironmentSettings(
    scoped ? environmentId : null,
  );
  const accountLevel = useContext(AccountLevelCopy);
  const servers = scoped ? (scopedSettings?.mcpServers ?? []) : pageServers;
  const updateSettings = scoped ? updateScopedSettings : updatePageSettings;

  // What each added server offers, checked on this page (cached briefly).
  const probes = useQuery({
    queryKey: ["uno-setup", "mcp-probe", environmentId, servers.map((server) => server.url)],
    queryFn: async () => {
      const out = new Map<string, McpProbeResult | null>();
      for (const server of servers) {
        try {
          out.set(
            server.url,
            await probeMcpServer({ environmentId: environmentId!, url: server.url }),
          );
        } catch {
          out.set(server.url, null);
        }
      }
      return out;
    },
    enabled: environmentId !== null && servers.length > 0,
    staleTime: 60_000,
  });

  const save = (next: ReadonlyArray<UnoMcpServer>) => updateSettings({ mcpServers: next });

  return (
    <>
      {servers.map((server) => {
        const probe = probes.data?.get(server.url);
        return (
          <Row
            key={server.name}
            done
            logo={<ServerIcon className="size-5 text-muted-foreground" />}
            name={`${server.name} · your MCP server`}
            testId="setup-mcp-server"
            description={
              <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                <ConnectedBadge>
                  {probe && probe.ok
                    ? `Connected · ${probe.toolCount} ${probe.toolCount === 1 ? "tool" : "tools"}`
                    : "Added · new chats get its tools"}
                </ConnectedBadge>
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {maskServerUrl(server.url)}
                </span>
              </span>
            }
            side={
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void save(servers.filter((entry) => entry.name !== server.name)).catch(() => {
                    toastManager.add({ type: "error", title: "Couldn't remove the server" });
                  })
                }
              >
                Remove
              </Button>
            }
          />
        );
      })}
      <McpAddRow
        environmentId={environmentId}
        title="Your own tool (MCP server)"
        lead={
          accountLevel
            ? "Paste its address. New chats get its tools."
            : "Paste its address. Every chat on the computer gets its tools — not an assistant held to its projects; give one a server on its own page."
        }
        exists={(url) => servers.some((server) => server.url === url)}
        save={async (url) => {
          const name = mcpServerNameFromUrl(
            url,
            servers.map((server) => server.name),
          );
          if (!name) throw new Error("Paste the server’s https:// address.");
          await save([...servers, { name, url, enabled: true }]);
        }}
        testIdPrefix="setup-mcp"
      />
    </>
  );
}

export const ASSISTANT_MCP_KEY = ["uno-assistant", "mcp"] as const;

/**
 * "Your own tool" for ONE assistant (assistants D, item 11 "Tasks"): an MCP
 * server only this assistant's chats get — also in its sandbox, where the
 * computer's own servers stay out. Kept by the Uno Work of the computer the
 * assistant works on (`environmentId`), outside the assistant's folder. The
 * list shows hosts only: an address may carry the server's key.
 *
 * Drop it into an assistant's setup or page:
 * `<AssistantMcpForm environmentId={assistant.environmentId} projectId={assistant.projectId} name="Ada" />`.
 * An older Uno Work there (no route): the form says so and adds nothing.
 */
export function AssistantMcpForm(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
  /** The assistant's name for the lines ("Ada's chats get its tools"). */
  readonly name?: string;
  readonly className?: string;
}) {
  const { environmentId, projectId } = props;
  const who = props.name?.trim() || "This assistant";
  const queryClient = useQueryClient();
  const key = [...ASSISTANT_MCP_KEY, environmentId, projectId] as const;
  const list = useQuery({
    queryKey: key,
    queryFn: () => listAssistantMcp({ environmentId, projectId }),
    retry: false,
    staleTime: 30_000,
  });
  const servers = list.data?.servers ?? [];
  const [removing, setRemoving] = useState<string | null>(null);

  const remove = async (name: string) => {
    setRemoving(name);
    try {
      const next = await removeAssistantMcp({ environmentId, projectId, name });
      queryClient.setQueryData(key, next);
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: "Couldn't remove the server",
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      setRemoving(null);
    }
  };

  return (
    <div
      className={cn("overflow-hidden rounded-2xl border border-border", props.className)}
      data-testid="assistant-mcp"
    >
      {list.isError ? (
        <div className="px-4 py-3.5 text-sm text-muted-foreground sm:px-5">
          The Uno Work on this assistant’s computer can’t keep servers for one assistant yet. Update
          it, or add the server for the whole computer in Settings → Connectors.
        </div>
      ) : (
        <>
          {servers.map((server, index) => (
            <Row
              key={server.name}
              first={index === 0}
              done
              logo={<ServerIcon className="size-5 text-muted-foreground" />}
              name={`${server.name} · ${who}’s MCP server`}
              testId="assistant-mcp-server"
              description={
                <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                  <ConnectedBadge>Added · {who}’s new chats get its tools</ConnectedBadge>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {server.host}
                  </span>
                </span>
              }
              side={
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={removing !== null}
                  onClick={() => void remove(server.name)}
                >
                  {removing === server.name ? (
                    <Loader2Icon className="size-3.5 animate-spin" />
                  ) : null}
                  Remove
                </Button>
              }
            />
          ))}
          <McpAddRow
            environmentId={environmentId}
            title={`Your own tool for ${who === "This assistant" ? "this assistant" : who} (MCP server)`}
            lead={`Paste its address. Only ${who === "This assistant" ? "this assistant’s" : `${who}’s`} chats get its tools, from the next chat on.`}
            exists={() => false}
            save={async (url) => {
              const next = await addAssistantMcp({ environmentId, projectId, url });
              queryClient.setQueryData(key, { servers: next.servers });
            }}
            testIdPrefix="assistant-mcp"
          />
        </>
      )}
    </div>
  );
}

/**
 * Connect / Disconnect of the four apps: the provider's consent in a small
 * window, then the list is looked at until the grant lands. Shared by the
 * list and by the places that offer "Connect GitHub" inline (the teammate's
 * setup when nothing is connected yet).
 */
export function useConnectorActions(environmentId: ReturnType<typeof usePrimaryEnvironmentId>) {
  const queryClient = useQueryClient();
  const connectors = useConnectors(environmentId);
  const [pending, setPending] = useState<{
    provider: ConnectorProvider;
    account?: string | null;
    connectorId?: number | string | null;
    adding?: boolean;
    action: "connect" | "disconnect" | "update";
  } | null>(null);
  const byProvider = new Map<ConnectorProvider, SetupConnector>();
  const byProviderAll = new Map<ConnectorProvider, SetupConnector[]>();
  for (const connector of connectors.data?.connectors ?? []) {
    if (!byProvider.has(connector.provider)) byProvider.set(connector.provider, connector);
    const list = byProviderAll.get(connector.provider) ?? [];
    list.push(connector);
    byProviderAll.set(connector.provider, list);
  }

  const refreshAllConnectorQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: CONNECTORS_KEY }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.workConnectors }),
    ]);
  };

  const signInWatches = useConnectorSignInWatches();
  const watchSignIn = (provider: ConnectorProvider) => {
    if (!environmentId) return;
    signInWatches.start({
      provider,
      read: async () => {
        const state = await queryClient.fetchQuery({
          queryKey: [...CONNECTORS_KEY, environmentId],
          queryFn: () => listConnectors({ environmentId, refresh: true }),
          staleTime: 0,
          retry: false,
        });
        return state.available ? state.connectors : null;
      },
      onLanded: () => {
        void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.workConnectors });
        toastManager.add({
          type: "success",
          title: `${PROVIDERS.find((meta) => meta.provider === provider)?.name} connected`,
        });
        clearConnecting(provider);
      },
    });
  };
  const clearConnecting = (provider: ConnectorProvider) =>
    setPending((now) => (now?.action === "connect" && now.provider === provider ? null : now));

  const connect = async (
    provider: ConnectorProvider,
    opts?: { readonly connectorId?: number | string | null; readonly adding?: boolean },
  ) => {
    if (!environmentId) return;
    watchSignIn(provider);
    setPending({
      provider,
      connectorId: opts?.connectorId ?? null,
      adding: opts?.adding === true,
      action: "connect",
    });
    try {
      const { authorizeUrl } = await startConnector({
        environmentId,
        provider,
        ...(opts?.connectorId != null ? { connectorId: opts.connectorId } : {}),
      });
      await openAuthWindow(authorizeUrl, "uno-connector");
      // The button is free again soon; the watch goes on until the grant lands.
      window.setTimeout(() => clearConnecting(provider), 2500);
    } catch (cause) {
      signInWatches.stop(provider);
      clearConnecting(provider);
      toastManager.add({
        type: "error",
        title: "Couldn't start the sign-in",
        description: cause instanceof Error ? cause.message : String(cause),
      });
    }
  };

  const disconnect = async (
    provider: ConnectorProvider,
    account?: string | null,
    connectorId?: number | string | null,
  ) => {
    if (!environmentId) return;
    setPending({
      provider,
      account: account ?? null,
      connectorId: connectorId ?? null,
      action: "disconnect",
    });
    try {
      await disconnectConnector({
        environmentId,
        provider,
        ...(account ? { account } : {}),
        ...(connectorId != null ? { connectorId } : {}),
      });
    } finally {
      await refreshAllConnectorQueries();
      setPending(null);
    }
  };

  const updateAccount = async (
    provider: ConnectorProvider,
    connectorId: number | string,
    patch: { readonly label?: string; readonly isDefault?: boolean },
  ) => {
    setPending({
      provider,
      connectorId,
      action: "update",
    });
    try {
      await updateConnectorById({
        connectorId,
        ...(patch.label !== undefined ? { label: patch.label } : {}),
        ...(patch.isDefault !== undefined ? { isDefault: patch.isDefault } : {}),
      });
      await refreshAllConnectorQueries();
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: "Couldn't update account",
        description: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setPending(null);
    }
  };

  return { connectors, byProvider, byProviderAll, pending, connect, disconnect, updateAccount };
}

/**
 * The list itself — the four apps in one click and servers of your own. Used
 * by this step and by Settings → Connectors (the place to manage them since
 * 16.10), so both show the same thing.
 *
 * `environmentId`: the Uno Work it talks to — the window's computer by
 * default; an assistant's page passes the computer the assistant works on,
 * so "Connect" goes through that Uno Work (grants are the account's either
 * way). The computer's own MCP servers show only for the window's computer
 * (`ownServers`, default true); for an assistant use `AssistantMcpForm`.
 */
export function ConnectorsList(
  props: {
    readonly className?: string;
    readonly environmentId?: EnvironmentId | null;
    readonly ownServers?: boolean;
    /** The person's own computer as the first row. */
    readonly computer?: boolean;
    /** Work 2.0 Settings: the account's services, worded without computers. */
    readonly accountLevel?: boolean;
  } = {},
) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const scoped = props.environmentId != null && props.environmentId !== primaryEnvironmentId;
  const environmentId = props.environmentId ?? primaryEnvironmentId;
  const navigate = useNavigate();
  const { connectors, byProvider, byProviderAll, pending, connect, disconnect, updateAccount } =
    useConnectorActions(environmentId);
  const githubConnector = byProvider.get("github");
  const githubViaMachine = connectors.isFetched && githubConnector?.available !== true;
  const agentMail = useAgentMail(environmentId);
  const mailbox = agentMailRowVisible(agentMail.data) ? agentMail.data.mailbox : null;
  const mailShown = environmentId !== null && mailbox !== null;
  const gate = connectorsGate(connectors.data);
  const signIn =
    gate === "sign-in" && environmentId !== null
      ? () =>
          // Sign in to the Uno account — not the machine's raw API-key page (09.12).
          void navigate({ to: "/settings/account" })
      : null;
  const showOwnServers =
    props.ownServers !== false && environmentId !== null && environmentId === primaryEnvironmentId;

  return (
    <AccountLevelCopy.Provider value={props.accountLevel === true}>
      <div
        className={cn("overflow-hidden rounded-2xl border border-border", props.className)}
        data-testid="setup-connectors"
      >
        {props.computer ? <LocalComputerConnector className="border-b border-border" /> : null}
        {environmentId !== null && mailbox !== null ? (
          <AgentMailRow environmentId={environmentId} mailbox={mailbox} />
        ) : null}
        {shownProviders(connectors.data?.connectors).flatMap((meta, index) => {
          if (meta.provider === "github" && githubViaMachine) {
            return [
              <GitHubAccountRow
                key={meta.provider}
                first={index === 0 && !mailShown}
                environmentId={environmentId}
              />,
            ];
          }
          const entries = byProviderAll.get(meta.provider);
          const rows = entries && entries.length > 0 ? entries : [undefined];
          const canAdd = canAddAnotherAccount(meta.provider, entries);
          const signedInCount = entries
            ? entries.filter((item) => connectorSignedIn(item)).length
            : 0;
          const lastConnectedIdx = entries
            ? entries.reduce((acc, item, i) => (connectorSignedIn(item) ? i : acc), -1)
            : -1;
          return rows.map((entry, entryIndex) => {
            const matchesDisconnect =
              pending?.provider === meta.provider &&
              pending.action === "disconnect" &&
              (pending.connectorId != null && entry?.id != null
                ? String(pending.connectorId) === String(entry.id)
                : !pending.account || pending.account === (entry?.account ?? null));
            const matchesConnect =
              pending?.provider === meta.provider &&
              pending.action === "connect" &&
              !pending.adding &&
              (pending.connectorId != null && entry?.id != null
                ? String(pending.connectorId) === String(entry.id)
                : true);
            const matchesUpdate =
              pending?.provider === meta.provider &&
              pending.action === "update" &&
              pending.connectorId != null &&
              entry?.id != null &&
              String(pending.connectorId) === String(entry.id);
            const isAddingHere =
              pending?.provider === meta.provider &&
              pending.action === "connect" &&
              pending.adding === true;
            const canManageById = accountTransport() !== "none" && entry?.id != null;
            const rowKey =
              entry?.id != null
                ? `${meta.provider}#${entry.id}`
                : entry?.account
                  ? `${meta.provider}:${entry.account}`
                  : `${meta.provider}:${entryIndex}`;
            return (
              <ProviderRow
                key={rowKey}
                meta={meta}
                connector={entry}
                first={index === 0 && entryIndex === 0 && !mailShown}
                pending={
                  matchesDisconnect
                    ? "disconnect"
                    : matchesConnect
                      ? "connect"
                      : matchesUpdate
                        ? "update"
                        : null
                }
                isDefaultAccount={
                  entry && entries ? isDefaultAccountRow(entries, entry, entryIndex) : false
                }
                multiAccount={signedInCount > 1}
                canAddAccount={canAdd && entryIndex === lastConnectedIdx}
                addingAccount={isAddingHere}
                onConnect={() =>
                  void connect(
                    meta.provider,
                    entry?.needsReconnect && entry.id != null
                      ? { connectorId: entry.id }
                      : undefined,
                  )
                }
                onAddAccount={() => void connect(meta.provider, { adding: true })}
                onRename={
                  canManageById && entry?.id != null
                    ? (label) => void updateAccount(meta.provider, entry.id!, { label })
                    : null
                }
                onSetDefault={
                  canManageById && entry?.id != null
                    ? () => void updateAccount(meta.provider, entry.id!, { isDefault: true })
                    : null
                }
                onDisconnect={() => void disconnect(meta.provider, entry?.account, entry?.id)}
                onSignIn={signIn}
                outdated={gate === "outdated"}
                checking={
                  environmentId !== null &&
                  (gate === "checking" || (gate === "unreachable" && connectors.isFetching))
                }
                onRetry={gate === "unreachable" ? () => void connectors.refetch() : null}
              />
            );
          });
        })}
        {showOwnServers ? <McpServers environmentId={environmentId} scoped={scoped} /> : null}
      </div>
    </AccountLevelCopy.Provider>
  );
}

export function ConnectorsStep() {
  const { completeStep } = useSetupNavigation();
  const environmentId = usePrimaryEnvironmentId();
  const servers = useSettings((settings) => settings.mcpServers);
  const connectors = useConnectors(environmentId);
  const { computers } = useMyComputers(environmentId);
  const connectedCount =
    computers.length +
    (connectors.data?.connectors ?? []).filter((connector) => connector.connected).length;
  return (
    <SetupShell
      step="connectors"
      primary={{
        label: servers.length > 0 || connectedCount > 0 ? "Continue" : "Continue without tools",
        onClick: () => void completeStep("connectors"),
      }}
    >
      <SetupHeading
        title="Connect your tools"
        lead="Let your AI read and work where your stuff already is. You approve each one, and can disconnect any time."
      />
      <ConnectorsList computer />
    </SetupShell>
  );
}
