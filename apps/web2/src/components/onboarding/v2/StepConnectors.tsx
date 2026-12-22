/**
 * Step 3 of Canonical Onboarding: Connectors.
 *
 * Shows already-connected account connectors (`useWorkConnectors()`) and clean
 * 1-click connect buttons for Gmail & Calendar, Google Drive, Notion, GitHub,
 * Telegram, and Slack. Non-blocking — can continue with 0 or more connectors.
 *
 * @module components/onboarding/v2/StepConnectors
 */
import {
  BookOpenIcon,
  CheckCircle2Icon,
  FolderGit2Icon,
  HardDriveIcon,
  MailIcon,
  MessageCircleIcon,
  MessageSquareIcon,
  RefreshCwIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { usePrimaryEnvironmentId } from "../../../environments/primary";
import {
  connectGithubAccount,
  type ConnectorProvider,
  openAuthWindow,
  startConnector,
} from "../../../lib/setupApi";
import { useWorkConnectorSignInWatch } from "../../../uno2/useConnectorSignInWatch";
import { useWorkConnectors } from "../../../uno2/useUno2Data";
import { toastManager } from "../../ui/toast";
import { QuietButton, TextAction, Uno2IconTile, Uno2Row, Uno2Section } from "../../uno2/uno2Layout";

interface ConnectorRowSpec {
  readonly id: string;
  readonly oauthProvider?: ConnectorProvider;
  readonly title: string;
  readonly description: string;
  readonly icon: ReactNode;
}

const ONBOARDING_CONNECTORS: readonly ConnectorRowSpec[] = [
  {
    id: "gmail",
    oauthProvider: "gmail",
    title: "Gmail & Calendar",
    description: "Meeting summaries, email search, and reply drafts",
    icon: <MailIcon />,
  },
  {
    id: "google-drive",
    oauthProvider: "google-drive",
    title: "Google Drive",
    description: "Read docs and sheets, save finished reports",
    icon: <HardDriveIcon />,
  },
  {
    id: "notion",
    oauthProvider: "notion",
    title: "Notion",
    description: "Search your knowledge base and publish notes",
    icon: <BookOpenIcon />,
  },
  {
    id: "github",
    oauthProvider: "github",
    title: "GitHub",
    description: "Repos, pull requests, and comments",
    icon: <FolderGit2Icon />,
  },
  {
    id: "telegram",
    title: "Telegram",
    description: "Chat with bots from your phone, get the morning digest",
    icon: <MessageCircleIcon />,
  },
  {
    id: "slack",
    title: "Slack",
    description: "Watch key channels and reply to mentions",
    icon: <MessageSquareIcon />,
  },
];

export function StepConnectors() {
  const primaryEnvId = usePrimaryEnvironmentId();
  const { connectors, refetch, isFetching } = useWorkConnectors();
  const { watch: watchSignIn, stop: stopWatching } = useWorkConnectorSignInWatch();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingTipId, setPendingTipId] = useState<string | null>(null);

  const connectedByProvider = new Map<string, readonly string[]>();
  for (const conn of connectors) {
    if (!conn.connected) continue;
    const key = conn.provider.toLowerCase();
    const list = connectedByProvider.get(key) ?? [];
    connectedByProvider.set(key, [...list, conn.account ?? "Connected"]);
  }

  const handleConnect = async (spec: ConnectorRowSpec) => {
    if (busyId) return;
    if (!spec.oauthProvider) {
      setPendingTipId((prev) => (prev === spec.id ? null : spec.id));
      return;
    }
    if (!primaryEnvId) {
      toastManager.add({
        type: "info",
        title: "Connect it in Settings → Connectors",
        description: "Sign-in needs your account server to be online.",
      });
      return;
    }
    setBusyId(spec.id);
    // The row flips to Connected on its own once the sign-in lands.
    watchSignIn(spec.oauthProvider);
    try {
      const { authorizeUrl } =
        spec.oauthProvider === "github"
          ? await connectGithubAccount({ environmentId: primaryEnvId })
          : await startConnector({
              environmentId: primaryEnvId,
              provider: spec.oauthProvider,
            });
      void openAuthWindow(authorizeUrl, "uno-connector");
    } catch (error) {
      stopWatching(spec.oauthProvider);
      toastManager.add({
        type: "error",
        title: `Couldn't open ${spec.title} sign-in`,
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex flex-col gap-6" data-testid="onboarding-step-connectors">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          Connect your work apps
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Apps you already linked show up here. Connect others now or later. This step is optional.
        </p>
      </div>

      <Uno2Section
        label="Connectors"
        aside={
          <TextAction
            disabled={isFetching}
            onClick={() => void refetch()}
            data-testid="onboarding-connectors-refresh"
          >
            <RefreshCwIcon className={isFetching ? "animate-spin" : undefined} />
            Refresh
          </TextAction>
        }
        testId="onboarding-connectors-list"
      >
        {ONBOARDING_CONNECTORS.map((spec) => {
          const accounts = connectedByProvider.get(spec.id) ?? [];
          const connected = accounts.length > 0;
          const showTip = pendingTipId === spec.id;

          return (
            <Uno2Row
              key={spec.id}
              testId={`onboarding-connector-${spec.id}`}
              leading={<Uno2IconTile>{spec.icon}</Uno2IconTile>}
              title={spec.title}
              description={connected ? `Connected: ${accounts.join(", ")}` : spec.description}
              trailing={
                connected ? (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <CheckCircle2Icon className="size-3.5 text-success" />
                    Connected
                  </span>
                ) : (
                  <QuietButton
                    disabled={busyId === spec.id}
                    onClick={() => void handleConnect(spec)}
                    data-testid={`onboarding-connector-btn-${spec.id}`}
                  >
                    {busyId === spec.id ? "Opening…" : "Connect"}
                  </QuietButton>
                )
              }
            >
              {showTip ? (
                <p className="mt-2.5 rounded-lg border border-border bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
                  {spec.id === "telegram"
                    ? "After launch, open the bot's settings → Telegram and paste your BotFather token. The bot then starts sending the morning digest."
                    : "Connect Slack in Settings → Connectors after launch."}
                </p>
              ) : null}
            </Uno2Row>
          );
        })}
      </Uno2Section>
    </div>
  );
}
