/** Settings → AI → New chats → "Ask me first": off by default, a switch per kind. */
import "../../index.css";

import { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

vi.mock("../../environments/primary", { spy: true });
vi.mock("./SettingsScopeContext", { spy: true });
vi.mock("./useScopedSettings", { spy: true });

import { usePrimaryEnvironmentDescriptor } from "../../environments/primary";
import { AskBeforeRow } from "./AskBeforeRow";
import { useOptionalSettingsScope, useSettingsTargetMachine } from "./SettingsScopeContext";
import { SettingsSection } from "./settingsLayout";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const env = EnvironmentId.make("env-1");
const saved = vi.fn();

function computer(askBefore: boolean | undefined) {
  vi.mocked(usePrimaryEnvironmentDescriptor).mockReturnValue({
    environmentId: env,
    capabilities: { askBefore },
  } as never);
}

function Page() {
  const [askBefore, setAskBefore] = useState<ReadonlyArray<string>>([]);
  vi.mocked(useScopedSettings).mockReturnValue({ askBefore } as never);
  vi.mocked(useUpdateScopedSettings).mockReturnValue(((patch: { askBefore: string[] }) => {
    saved(patch);
    setAskBefore(patch.askBefore);
  }) as never);
  return (
    <div className="w-[640px] p-4">
      <SettingsSection title="New chats">
        <AskBeforeRow />
      </SettingsSection>
    </div>
  );
}

beforeEach(() => {
  saved.mockClear();
  vi.mocked(useScopedSettingsMixed).mockReturnValue(false);
  vi.mocked(useOptionalSettingsScope).mockReturnValue(null as never);
  vi.mocked(useSettingsTargetMachine).mockReturnValue({ environmentId: env } as never);
});

it("everything is off until the person switches a kind on", async () => {
  await page.viewport(760, 620);
  computer(true);
  await render(<Page />);
  await expect.element(page.getByText("Agents work without asking.", { exact: false })).toBeVisible();
  await expect.element(page.getByRole("switch").first()).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Choose" }).click();
  expect(page.getByRole("switch").elements()).toHaveLength(7);
  await page.getByText("Sending email").click();
  expect(saved).toHaveBeenLastCalledWith({ askBefore: ["email"] });
  await expect.element(page.getByText("Agents ask before 1 of 7", { exact: false })).toBeVisible();
  await page.screenshot({ path: "/private/tmp/ask-before.png" });
  await page.getByText("Sending email").click();
  expect(saved).toHaveBeenLastCalledWith({ askBefore: [] });
});

it("a computer that hasn't updated has no such row: it would promise what it can't do", async () => {
  computer(undefined);
  await render(<Page />);
  expect(page.getByText("Ask me first").elements()).toHaveLength(0);
});

it("computers with different switches: says so before one click sets them all", async () => {
  await page.viewport(760, 620);
  computer(true);
  vi.mocked(useScopedSettingsMixed).mockReturnValue(true);
  await render(<Page />);
  await expect.element(page.getByText("Differs across these computers.", { exact: false })).toBeVisible();
});
