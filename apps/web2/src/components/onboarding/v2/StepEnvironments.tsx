/**
 * Step 2 of Canonical Onboarding: Execution Environments ("Where bots work").
 *
 * - Ephemeral Uno VMs are ON by default (no opt-in permission switch) with a
 *   transparent Compute Pool bar: Monthly pool − Always-On reserved − Used =
 *   Free compute-hours. Token VM is strictly hidden.
 * - Lists existing visible computers (Macs & Uno Cloud machines via
 *   `useVisibleComputers()`) with checkboxes to include them in Step 4 scan,
 *   plus 1-click "Add another Mac / server" (`AddComputerDialog`, one command).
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
import { AddComputerDialog } from "../../localComputer/AddComputerPanel";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import { toastManager } from "../../ui/toast";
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

export function ComputePoolBar(props: { readonly pool: ComputePoolState }) {
  const { pool } = props;
  const total = Math.max(1, pool.monthly_cu_hours);
  const reservedPct = Math.min(100, Math.round((pool.always_on_reserved_cu_hours / total) * 100));
  const usedPct = Math.min(100 - reservedPct, Math.round((pool.used_cu_hours / total) * 100));

  return (
    <div className="flex flex-col gap-3 px-5 py-4" data-testid="onboarding-compute-pool">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-center gap-2">
          <StatusDot tone="ok" />
          <span className="text-sm font-medium text-foreground">Temporary Uno VMs are on</span>
        </div>
        <span className="text-xs text-muted-foreground tabular-nums">
          up to {pool.ephemeral_concurrency_cap} tasks at once
        </span>
      </div>

      <p className="text-xs leading-relaxed text-muted-foreground">
        For builds, tests, and background tasks, bots start clean cloud VMs as needed and shut them
        down when done.
      </p>

      <div className="flex flex-col gap-1.5">
        <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
          {reservedPct > 0 ? (
            <div
              className="h-full bg-foreground/35 transition-all"
              style={{ width: `${reservedPct}%` }}
              title={`Reserved for Always on: ${pool.always_on_reserved_cu_hours} CU-h`}
            />
          ) : null}
          {usedPct > 0 ? (
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${usedPct}%` }}
              title={`Used this month: ${pool.used_cu_hours} CU-h`}
            />
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs tabular-nums text-muted-foreground">
          <span>
            Monthly pool:{" "}
            <strong className="font-medium text-foreground">{pool.monthly_cu_hours} CU-h</strong>
          </span>
          <span>
            Always on:{" "}
            <strong className="font-medium text-foreground">
              −{pool.always_on_reserved_cu_hours} CU-h
            </strong>
          </span>
          <span>
            Free for temporary VMs:{" "}
            <strong className="font-medium text-foreground">{pool.free_cu_hours} CU-h</strong>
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
              <span className="tabular-nums opacity-75">· {res.cu_hours_per_month} CU-h</span>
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

  const effectiveSelected =
    props.selectedScanEnvIds ??
    computers.filter((c) => c.status === "online" && Boolean(c.environmentId)).map((c) => c.id);

  const toggleScan = (computerId: string, checked: boolean) => {
    const next = checked
      ? Array.from(new Set([...effectiveSelected, computerId]))
      : effectiveSelected.filter((id) => id !== computerId);
    props.onChangeScanEnvIds(next);
  };

  const macComputers = computers.filter((c) => c.kind === "mac");
  const cloudComputers = computers.filter((c) => c.kind !== "mac");

  return (
    <div className="flex flex-col gap-6" data-testid="onboarding-step-environments">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          Where your bots work
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Temporary cloud VMs are ready. Pick the computers where setup may read your project names.
        </p>
      </div>

      <Uno2Section label="Cloud compute" testId="onboarding-ephemeral-section">
        {poolQuery.isLoading ? (
          <div
            className="flex flex-col gap-2 px-5 py-4"
            data-testid="onboarding-compute-pool-loading"
          >
            <div className="flex items-center gap-2">
              <StatusDot tone="ok" />
              <span className="text-sm font-medium text-foreground">Temporary Uno VMs are on</span>
            </div>
            <p className="text-xs text-muted-foreground">Loading the compute pool…</p>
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
              <span className="text-sm font-medium text-foreground">Temporary Uno VMs are on</span>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              For builds, tests, and background tasks, bots start clean cloud VMs as needed and shut
              them down when done. Compute hours will show in Settings once the pool updates.
            </p>
          </div>
        )}
      </Uno2Section>

      <Uno2Section
        label="Your computers"
        aside={
          <TextAction
            onClick={() => setConnectOpen(true)}
            data-testid="onboarding-add-computer-btn"
          >
            <PlusIcon />
            Add Mac or server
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
            title="No computers connected yet"
            description="Work fully in the Uno cloud, or connect your Mac with one command."
            trailing={<QuietButton onClick={() => setConnectOpen(true)}>Connect Mac</QuietButton>}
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
                      <span>{comp.status === "online" ? "Use in setup" : "Offline"}</span>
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
                      ? "Uno cloud computer · Always on"
                      : comp.detail || "Uno cloud computer"
                  }
                  trailing={
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                      <Checkbox
                        checked={checked}
                        disabled={!comp.environmentId || comp.status !== "online"}
                        onCheckedChange={(val) => toggleScan(comp.id, Boolean(val))}
                      />
                      <span>{comp.status === "online" ? "Use in setup" : "Offline"}</span>
                    </label>
                  }
                />
              );
            })}
          </>
        )}
      </Uno2Section>

      <AdvancedSshServers />

      <AddComputerDialog open={connectOpen} onOpenChange={setConnectOpen} />
    </div>
  );
}

/**
 * Collapsed "Advanced: your own SSH servers": the Uno public key + IP form,
 * and on the desktop app hosts from the Mac's SSH config. Shared by both setups.
 */
export function AdvancedSshServers(props: { readonly centered?: boolean }) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [sshTab, setSshTab] = useState<"direct" | "via_mac">("direct");
  const [viaMacModalOpen, setViaMacModalOpen] = useState(false);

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

  const handleCopyCommand = async () => {
    const cmd = sshKeyQuery.data?.install_command;
    if (!cmd) return;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedKey(true);
      window.setTimeout(() => setCopiedKey(false), 1800);
    } catch {
      toastManager.add({ type: "error", title: "Couldn't copy the command" });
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
      toastManager.add({ type: "success", title: `Server ${res.label} connected` });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't connect the server",
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSshBusy(false);
    }
  };

  return (
    <>
      {/* Collapsed Advanced disclosure: Custom SSH servers */}
      <div className="flex flex-col gap-3" data-testid="onboarding-advanced-ssh">
        <TextAction
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
          data-testid="onboarding-advanced-ssh-toggle"
          className={cn("w-fit px-1", props.centered && "mx-auto text-[0.8125rem]")}
        >
          <ChevronRightIcon className={cn("transition-transform", advancedOpen && "rotate-90")} />
          <span>Advanced: your own SSH servers</span>
        </TextAction>

        {advancedOpen ? (
          <Uno2Section label="SSH servers" testId="onboarding-advanced-ssh-panel">
            <div className="flex flex-col gap-4 px-5 py-4">
              {isElectron ? (
                <SegmentedTabs
                  label="How to connect"
                  testId="onboarding-ssh-tabs"
                  tabs={[
                    { id: "direct" as const, label: "IP and Uno key" },
                    { id: "via_mac" as const, label: "Through your Mac" },
                  ]}
                  value={sshTab}
                  onChange={setSshTab}
                />
              ) : null}

              {sshTab === "via_mac" && isElectron ? (
                <div className="flex flex-col gap-3 text-xs text-muted-foreground">
                  <p>
                    Add servers from your Mac&apos;s <code>~/.ssh/config</code>. Works for hosts
                    behind a company VPN.
                  </p>
                  <div>
                    <QuietButton onClick={() => setViaMacModalOpen(true)}>
                      <TerminalIcon />
                      Show SSH hosts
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
                      1. Add the Uno public key to the server
                    </span>
                    <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2">
                      <code className="min-w-0 flex-1 truncate text-2xs text-foreground">
                        {sshKeyQuery.data?.install_command ?? "Loading key…"}
                      </code>
                      <TextAction
                        onClick={() => void handleCopyCommand()}
                        data-testid="onboarding-copy-ssh-key"
                      >
                        {copiedKey ? <CheckIcon /> : <CopyIcon />}
                        {copiedKey ? "Copied" : "Copy"}
                      </TextAction>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <Input
                      value={sshHost}
                      onChange={(e) => setSshHost(e.target.value)}
                      placeholder="IP or domain (e.g. 203.0.113.10)"
                      aria-label="IP or host"
                      data-testid="onboarding-ssh-host"
                    />
                    <Input
                      value={sshLabel}
                      onChange={(e) => setSshLabel(e.target.value)}
                      placeholder="Name (e.g. prod-eu)"
                      aria-label="Server name"
                    />
                    <Input
                      value={sshUser}
                      onChange={(e) => setSshUser(e.target.value)}
                      placeholder="User (root)"
                      aria-label="SSH user"
                    />
                    <Input
                      value={sshPort}
                      onChange={(e) => setSshPort(e.target.value)}
                      placeholder="Port (22)"
                      aria-label="SSH port"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-2xs text-muted-foreground">
                      No passwords. SSH key only.
                    </span>
                    <PrimaryButton
                      type="submit"
                      disabled={sshBusy || !sshHost.trim()}
                      data-testid="onboarding-ssh-submit"
                    >
                      {sshBusy ? "Checking…" : "Connect server"}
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
      {viaMacModalOpen ? (
        <AddEnvModal
          open={viaMacModalOpen}
          onOpenChange={setViaMacModalOpen}
          initialStep="custom"
        />
      ) : null}
    </>
  );
}
