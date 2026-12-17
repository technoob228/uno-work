/**
 * Step 2 of Canonical Onboarding: Execution Environments ("Где работают боты").
 *
 * - Ephemeral Uno VMs are ON by default (no opt-in permission switch) with a
 *   transparent Compute Pool bar: Monthly pool − Always-On reserved − Used =
 *   Free compute-hours. Token VM is strictly hidden.
 * - Lists existing visible computers (Macs & Uno Cloud machines via
 *   `useVisibleComputers()`) with checkboxes to include them in Step 4 scan,
 *   plus 1-click "Add another Mac / server" (`ConnectComputerDialog`).
 * - Collapsed `Advanced` disclosure (`aria-expanded=false` by default) for
 *   custom SSH servers (Direct IP + Uno Public Key & Via Connected Mac on Desktop).
 *
 * @module components/onboarding/v2/StepEnvironments
 */
import { useQuery } from "@tanstack/react-query";
import {
  CheckIcon,
  ChevronRightIcon,
  CloudIcon,
  CopyIcon,
  LaptopIcon,
  PlusIcon,
  ServerIcon,
  TerminalIcon,
} from "lucide-react";
import { type FormEvent, useState } from "react";

import { isElectron } from "../../../env";
import { cn } from "../../../lib/utils";
import { useVisibleComputers } from "../../../uno2/baseHosts";
import {
  fetchComputePoolState,
  fetchUnoSshPublicKey,
  registerCustomSshComputer,
} from "../../../uno2/onboarding/onboardingClient";
import type { ComputePoolState } from "../../../uno2/onboarding/onboardingContract";
import { AddEnvModal } from "../../AddEnvModal";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import { toastManager } from "../../ui/toast";
import { ConnectComputerDialog } from "../../uno2/ConnectComputerDialog";
import { SegmentedTabs } from "../../uno2/unifiedSettingsLayout";
import {
  PrimaryButton,
  QuietButton,
  StatusDot,
  TextAction,
  Uno2IconTile,
  Uno2Row,
  Uno2Section,
} from "../../uno2/uno2Layout";

function ComputePoolBar(props: { readonly pool: ComputePoolState }) {
  const { pool } = props;
  const total = Math.max(1, pool.monthly_cu_hours);
  const reservedPct = Math.min(100, Math.round((pool.always_on_reserved_cu_hours / total) * 100));
  const usedPct = Math.min(100 - reservedPct, Math.round((pool.used_cu_hours / total) * 100));

  return (
    <div className="flex flex-col gap-3 px-5 py-4" data-testid="onboarding-compute-pool">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-center gap-2">
          <StatusDot tone="ok" />
          <span className="text-sm font-medium text-foreground">
            Эфемерные Uno ВМ включены автоматически
          </span>
        </div>
        <span className="text-xs text-muted-foreground tabular-nums">
          до {pool.ephemeral_concurrency_cap} параллельных задач
        </span>
      </div>

      <p className="text-xs leading-relaxed text-muted-foreground">
        Для сборки, тестов и фоновых задач боты поднимают чистые облачные ВМ по требованию и сами
        гасят их после завершения. Скрытый сервис авторизации ИИ не расходует ваш пул.
      </p>

      <div className="flex flex-col gap-1.5">
        <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
          {reservedPct > 0 ? (
            <div
              className="h-full bg-foreground/35 transition-all"
              style={{ width: `${reservedPct}%` }}
              title={`Зарезервировано Always-On: ${pool.always_on_reserved_cu_hours} CU-ч`}
            />
          ) : null}
          {usedPct > 0 ? (
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${usedPct}%` }}
              title={`Израсходовано в этом месяце: ${pool.used_cu_hours} CU-ч`}
            />
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs tabular-nums text-muted-foreground">
          <span>
            Пул месяца:{" "}
            <strong className="font-medium text-foreground">{pool.monthly_cu_hours} CU-ч</strong>
          </span>
          <span>
            Always-On резерв:{" "}
            <strong className="font-medium text-foreground">
              −{pool.always_on_reserved_cu_hours} CU-ч
            </strong>
          </span>
          <span>
            Свободно для эфемерных ВМ:{" "}
            <strong className="font-medium text-foreground">{pool.free_cu_hours} CU-ч</strong>
          </span>
        </div>
      </div>

      {pool.reservations.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {pool.reservations.map((res) => (
            <span
              key={res.name}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-0.5 text-2xs text-muted-foreground"
            >
              <span>{res.name}</span>
              <span className="tabular-nums opacity-75">· {res.cu_hours_per_month} CU-ч</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function StepEnvironments(props: {
  readonly selectedScanEnvIds: readonly string[] | null;
  readonly onChangeScanEnvIds: (ids: readonly string[]) => void;
}) {
  const computers = useVisibleComputers();
  const alwaysOnNames = computers.filter((c) => c.alwaysOn).map((c) => c.name);
  const poolQuery = useQuery({
    queryKey: ["uno2", "onboarding", "compute-pool", alwaysOnNames.join(",")],
    queryFn: () => fetchComputePoolState({ alwaysOnNames }),
    staleTime: 30_000,
    retry: false,
  });

  const [connectOpen, setConnectOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [sshTab, setSshTab] = useState<"direct" | "via_mac">("direct");
  const [viaMacModalOpen, setViaMacModalOpen] = useState(false);

  // Direct SSH server state
  const sshKeyQuery = useQuery({
    queryKey: ["uno2", "onboarding", "ssh-public-key"],
    queryFn: fetchUnoSshPublicKey,
    enabled: advancedOpen,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const [copiedKey, setCopiedKey] = useState(false);
  const [sshHost, setSshHost] = useState("");
  const [sshUser, setSshUser] = useState("root");
  const [sshPort, setSshPort] = useState("22");
  const [sshLabel, setSshLabel] = useState("");
  const [sshBusy, setSshBusy] = useState(false);
  const [sshAdded, setSshAdded] = useState<readonly string[]>([]);

  const effectiveSelected =
    props.selectedScanEnvIds ??
    computers.filter((c) => c.status === "online" && Boolean(c.environmentId)).map((c) => c.id);

  const toggleScan = (computerId: string, checked: boolean) => {
    const next = checked
      ? Array.from(new Set([...effectiveSelected, computerId]))
      : effectiveSelected.filter((id) => id !== computerId);
    props.onChangeScanEnvIds(next);
  };

  const handleCopyCommand = async () => {
    const cmd = sshKeyQuery.data?.install_command;
    if (!cmd) return;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedKey(true);
      window.setTimeout(() => setCopiedKey(false), 1800);
    } catch {
      toastManager.add({ type: "error", title: "Не удалось скопировать команду" });
    }
  };

  const handleAddSsh = async (event: FormEvent) => {
    event.preventDefault();
    if (!sshHost.trim() || sshBusy) return;
    setSshBusy(true);
    try {
      const res = await registerCustomSshComputer({
        host: sshHost,
        user: sshUser || "root",
        port: Number.parseInt(sshPort, 10) || 22,
        label: sshLabel || sshHost,
      });
      setSshAdded((prev) => [...prev, `${res.label} (${res.host})`]);
      setSshHost("");
      setSshLabel("");
      toastManager.add({ type: "success", title: `Сервер ${res.label} подключён` });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Не удалось подключить сервер",
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSshBusy(false);
    }
  };

  const macComputers = computers.filter((c) => c.kind === "mac");
  const cloudComputers = computers.filter((c) => c.kind !== "mac");

  return (
    <div className="flex flex-col gap-6" data-testid="onboarding-step-environments">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          Где работают ваши боты
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Облачные эфемерные ВМ уже готовы. Выберите компьютеры, с которых можно прочитать названия
          проектов на шаге автонастройки.
        </p>
      </div>

      <Uno2Section label="Облачные вычисления" testId="onboarding-ephemeral-section">
        {poolQuery.isLoading ? (
          <div className="flex flex-col gap-2 px-5 py-4" data-testid="onboarding-compute-pool-loading">
            <div className="flex items-center gap-2">
              <StatusDot tone="ok" />
              <span className="text-sm font-medium text-foreground">
                Эфемерные Uno ВМ включены автоматически
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              Загружаем параметры вычислительного пула…
            </p>
          </div>
        ) : poolQuery.data && poolQuery.data.source === "live" ? (
          <ComputePoolBar pool={poolQuery.data} />
        ) : (
          <div
            className="flex flex-col gap-2.5 px-5 py-4"
            data-testid="onboarding-compute-pool-unavailable"
          >
            <div className="flex items-center gap-2">
              <StatusDot tone="ok" />
              <span className="text-sm font-medium text-foreground">
                Эфемерные Uno ВМ включены автоматически
              </span>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Для сборки, тестов и фоновых задач боты поднимают чистые облачные ВМ по требованию и
              сами гасят их после завершения. Детализация CU-часов сейчас недоступна — она появится
              в Настройках, когда сервер обновит баланс пула.
            </p>
          </div>
        )}
      </Uno2Section>

      <Uno2Section
        label="Ваши компьютеры и облачные машины"
        aside={
          <TextAction
            onClick={() => setConnectOpen(true)}
            data-testid="onboarding-add-computer-btn"
          >
            <PlusIcon />
            Добавить Mac / сервер
          </TextAction>
        }
        testId="onboarding-computers-section"
      >
        {computers.length === 0 ? (
          <Uno2Row
            leading={
              <Uno2IconTile>
                <LaptopIcon />
              </Uno2IconTile>
            }
            title="Личные компьютеры пока не подключены"
            description="Вы можете работать полностью в облаке Uno или подключить свой Mac одной командой."
            trailing={
              <QuietButton onClick={() => setConnectOpen(true)}>Подключить Mac</QuietButton>
            }
          />
        ) : (
          <>
            {macComputers.map((comp) => {
              const checked = effectiveSelected.includes(comp.id);
              return (
                <Uno2Row
                  key={comp.id}
                  testId={`onboarding-env-${comp.id}`}
                  leading={
                    <Uno2IconTile>
                      <LaptopIcon />
                    </Uno2IconTile>
                  }
                  title={comp.name}
                  titleAddon={<StatusDot tone={comp.status === "online" ? "ok" : "off"} />}
                  description={comp.detail || "Mac"}
                  trailing={
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                      <Checkbox
                        checked={checked}
                        disabled={!comp.environmentId || comp.status !== "online"}
                        onCheckedChange={(val) => toggleScan(comp.id, Boolean(val))}
                      />
                      <span>
                        {comp.status === "online" ? "Учитывать в автонастройке" : "Офлайн"}
                      </span>
                    </label>
                  }
                />
              );
            })}
            {cloudComputers.map((comp) => {
              const checked = effectiveSelected.includes(comp.id);
              return (
                <Uno2Row
                  key={comp.id}
                  testId={`onboarding-env-${comp.id}`}
                  leading={
                    <Uno2IconTile>
                      {comp.kind === "cloud_vm" ? <CloudIcon /> : <ServerIcon />}
                    </Uno2IconTile>
                  }
                  title={comp.name}
                  titleAddon={<StatusDot tone={comp.status === "online" ? "ok" : "off"} />}
                  description={
                    comp.alwaysOn
                      ? "Облачная машина Uno · Always-On"
                      : comp.detail || "Облачная машина Uno"
                  }
                  trailing={
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                      <Checkbox
                        checked={checked}
                        disabled={!comp.environmentId || comp.status !== "online"}
                        onCheckedChange={(val) => toggleScan(comp.id, Boolean(val))}
                      />
                      <span>
                        {comp.status === "online" ? "Учитывать в автонастройке" : "Офлайн"}
                      </span>
                    </label>
                  }
                />
              );
            })}
          </>
        )}
      </Uno2Section>

      {/* Collapsed Advanced disclosure: Custom SSH servers */}
      <div className="flex flex-col gap-3" data-testid="onboarding-advanced-ssh">
        <TextAction
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
          data-testid="onboarding-advanced-ssh-toggle"
          className="w-fit px-1"
        >
          <ChevronRightIcon className={cn("transition-transform", advancedOpen && "rotate-90")} />
          <span>Дополнительно: свои SSH-серверы</span>
        </TextAction>

        {advancedOpen ? (
          <Uno2Section label="Внешние SSH-серверы" testId="onboarding-advanced-ssh-panel">
            <div className="flex flex-col gap-4 px-5 py-4">
              {isElectron ? (
                <SegmentedTabs
                  label="Способ подключения SSH"
                  testId="onboarding-ssh-tabs"
                  tabs={[
                    { id: "direct" as const, label: "По IP и ключу Uno" },
                    { id: "via_mac" as const, label: "Через подключённый Mac" },
                  ]}
                  value={sshTab}
                  onChange={setSshTab}
                />
              ) : null}

              {sshTab === "via_mac" && isElectron ? (
                <div className="flex flex-col gap-3 text-xs text-muted-foreground">
                  <p>
                    {/* this-computer-ok: desktop only — via_mac tab is shown only in Electron */}
                    Подключите серверы из локального <code>~/.ssh/config</code> через this Mac —
                    подходит для хостов за корпоративным VPN.
                  </p>
                  <div>
                    <QuietButton onClick={() => setViaMacModalOpen(true)}>
                      <TerminalIcon />
                      Открыть список SSH-хостов
                    </QuietButton>
                  </div>
                </div>
              ) : (
                <form
                  onSubmit={(event) => void handleAddSsh(event)}
                  className="flex flex-col gap-3"
                >
                  <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-foreground">
                      1. Добавьте публичный ключ Uno на сервер
                    </span>
                    <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2">
                      <code className="min-w-0 flex-1 truncate text-2xs text-foreground">
                        {sshKeyQuery.data?.install_command ?? "Загрузка ключа…"}
                      </code>
                      <TextAction
                        onClick={() => void handleCopyCommand()}
                        data-testid="onboarding-copy-ssh-key"
                      >
                        {copiedKey ? <CheckIcon /> : <CopyIcon />}
                        {copiedKey ? "Скопировано" : "Копировать"}
                      </TextAction>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <Input
                      value={sshHost}
                      onChange={(e) => setSshHost(e.target.value)}
                      placeholder="IP или домен (например, 84.247.162.151)"
                      aria-label="IP или хост"
                      data-testid="onboarding-ssh-host"
                    />
                    <Input
                      value={sshLabel}
                      onChange={(e) => setSshLabel(e.target.value)}
                      placeholder="Название (например, prod-eu)"
                      aria-label="Название сервера"
                    />
                    <Input
                      value={sshUser}
                      onChange={(e) => setSshUser(e.target.value)}
                      placeholder="Пользователь (root)"
                      aria-label="SSH пользователь"
                    />
                    <Input
                      value={sshPort}
                      onChange={(e) => setSshPort(e.target.value)}
                      placeholder="Порт (22)"
                      aria-label="SSH порт"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-2xs text-muted-foreground">
                      Пароли не запрашиваются — доступ только по SSH-ключу.
                    </span>
                    <PrimaryButton
                      type="submit"
                      disabled={sshBusy || !sshHost.trim()}
                      data-testid="onboarding-ssh-submit"
                    >
                      {sshBusy ? "Проверяем…" : "Подключить сервер"}
                    </PrimaryButton>
                  </div>

                  {sshAdded.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {sshAdded.map((item) => (
                        <span
                          key={item}
                          className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-2xs text-foreground"
                        >
                          <StatusDot tone="ok" />
                          {item}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </form>
              )}
            </div>
          </Uno2Section>
        ) : null}
      </div>

      <ConnectComputerDialog open={connectOpen} onOpenChange={setConnectOpen} />
      {viaMacModalOpen ? (
        <AddEnvModal
          open={viaMacModalOpen}
          onOpenChange={setViaMacModalOpen}
          initialStep="custom"
        />
      ) : null}
    </div>
  );
}
