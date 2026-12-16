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
    title: "Gmail и Календарь",
    description: "Утренние сводки по встречам, поиск писем и черновики ответов",
    icon: <MailIcon />,
  },
  {
    id: "google-drive",
    oauthProvider: "google-drive",
    title: "Google Drive",
    description: "Чтение документов, таблиц и сохранение готовых отчётов",
    icon: <HardDriveIcon />,
  },
  {
    id: "notion",
    oauthProvider: "notion",
    title: "Notion",
    description: "Поиск по базе знаний и публикация заметок",
    icon: <BookOpenIcon />,
  },
  {
    id: "github",
    oauthProvider: "github",
    title: "GitHub",
    description: "Доступ к репозиториям, пул-реквестам и комментариям",
    icon: <FolderGit2Icon />,
  },
  {
    id: "telegram",
    title: "Telegram",
    description: "Общение с ботами с телефона и утренний дайджест",
    icon: <MessageCircleIcon />,
  },
  {
    id: "slack",
    title: "Slack",
    description: "Мониторинг важных каналов и ответы на упоминания",
    icon: <MessageSquareIcon />,
  },
];

export function StepConnectors() {
  const primaryEnvId = usePrimaryEnvironmentId();
  const { connectors, refetch, isFetching } = useWorkConnectors();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingTipId, setPendingTipId] = useState<string | null>(null);

  const connectedByProvider = new Map<string, readonly string[]>();
  for (const conn of connectors) {
    if (!conn.connected) continue;
    const key = conn.provider.toLowerCase();
    const list = connectedByProvider.get(key) ?? [];
    connectedByProvider.set(key, [...list, conn.account ?? "Подключено"]);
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
        title: "Подключить можно в Настройках → Коннекторы",
        description: "Для OAuth-авторизации нужен активный сервер аккаунта.",
      });
      return;
    }
    setBusyId(spec.id);
    try {
      const { authorizeUrl } =
        spec.oauthProvider === "github"
          ? await connectGithubAccount({ environmentId: primaryEnvId })
          : await startConnector({
              environmentId: primaryEnvId,
              provider: spec.oauthProvider,
            });
      void openAuthWindow(authorizeUrl, "uno-connector").then(() => void refetch());
      // Poll briefly after opening OAuth popup so the row flips to Connected automatically.
      window.setTimeout(() => void refetch(), 3_500);
      window.setTimeout(() => void refetch(), 8_000);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: `Не удалось открыть подключение ${spec.title}`,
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
          Подключите рабочие сервисы
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Уже привязанные сервисы подтянулись автоматически. Остальные можно подключить сейчас в
          один клик или добавить позже — этот шаг не обязателен.
        </p>
      </div>

      <Uno2Section
        label="Сервисы аккаунта"
        aside={
          <TextAction
            disabled={isFetching}
            onClick={() => void refetch()}
            data-testid="onboarding-connectors-refresh"
          >
            <RefreshCwIcon className={isFetching ? "animate-spin" : undefined} />
            Обновить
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
              description={connected ? `Подключено: ${accounts.join(", ")}` : spec.description}
              trailing={
                connected ? (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <CheckCircle2Icon className="size-3.5 text-success" />
                    Подключено
                  </span>
                ) : (
                  <QuietButton
                    disabled={busyId === spec.id}
                    onClick={() => void handleConnect(spec)}
                    data-testid={`onboarding-connector-btn-${spec.id}`}
                  >
                    {busyId === spec.id ? "Открываем…" : "Подключить"}
                  </QuietButton>
                )
              }
            >
              {showTip ? (
                <p className="mt-2.5 rounded-lg border border-border bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
                  {spec.id === "telegram"
                    ? "После запуска пространства откройте Настройки бота → Telegram и вставьте токен BotFather — бот сразу начнёт присылать утренний дайджест."
                    : "Подключение Slack доступно в Настройках → Коннекторы сразу после запуска рабочего пространства."}
                </p>
              ) : null}
            </Uno2Row>
          );
        })}
      </Uno2Section>
    </div>
  );
}
