/**
 * Step 1 · AI (mandatory). Uno AI from the plan is ready at once; Claude,
 * ChatGPT and Antigravity subscriptions sign in right here (the dialog does
 * the sign-in in the account's private cloud session), an API key is the
 * quiet alternative. Continue opens once one source works.
 *
 * @module components/onboarding/canon/CanonAiStep
 */
import { CheckCircle2Icon, ExternalLinkIcon, KeyRoundIcon, LogInIcon, PlusIcon } from "lucide-react";

import { consoleLinks } from "../../../account/accountOverview";
import { UNO_WORK_URL } from "../../../account/unoAccount";
import { openInNewTab } from "../../../navigation/useOpenApp";
import {
  CANON_AI_FAMILIES,
  type CanonAiFamily,
  type CanonAiSourceRow,
  type UnoAiState,
} from "../../../uno2/onboarding/canon/canonFlow";
import type { AiRowWaits } from "../../../uno2/aiRowWaits";
import { Skeleton } from "../../ui/skeleton";
import { ProviderLogo } from "../../uno2/AISourcesView";
import { QuietButton, StatusDot, TextAction, Uno2Row, Uno2Section } from "../../uno2/uno2Layout";
import { CanonStepTitle } from "./CanonShell";

export type CanonConnectChoice = CanonAiFamily | "api";

export function ReadyMark(props: { readonly label?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
      <CheckCircle2Icon className="size-3.5 text-success" />
      {props.label ?? "Ready"}
    </span>
  );
}

/** A source is slow to answer: the row stays calm and says so. */
function StillChecking(props: { readonly text: string | undefined }) {
  return (
    <span className="text-xs text-muted-foreground" title={props.text}>
      Still checking
    </span>
  );
}

function UnoAiMark(props: { readonly state: UnoAiState; readonly onRecheck: () => void }) {
  if (props.state === "ready") return <ReadyMark />;
  if (props.state === "checking") {
    // The same grey as the rows below: the whole list settles in one look.
    return <Skeleton className="h-4 w-16 rounded" aria-label="Checking your plan" />;
  }
  // Plans live in the console: a new tab, so the setup stays where it is. Coming
  // back re-asks the account by itself (the queries refetch on window focus).
  if (props.state === "none") {
    return (
      <QuietButton
        onClick={() => openInNewTab(consoleLinks.plans)}
        data-testid="canon-ai-uno-plans"
      >
        See plans
        <ExternalLinkIcon />
      </QuietButton>
    );
  }
  if (props.state === "no-account") {
    return (
      <QuietButton onClick={() => openInNewTab(UNO_WORK_URL)} data-testid="canon-ai-uno-sign-in">
        Sign in to Uno
        <ExternalLinkIcon />
      </QuietButton>
    );
  }
  return (
    <QuietButton onClick={props.onRecheck} data-testid="canon-ai-uno-retry">
      Try again
    </QuietButton>
  );
}

export function CanonAiStep(props: {
  readonly unoAi: { readonly state: UnoAiState; readonly line: string };
  /** Asks the account about the plan once more. */
  readonly onRecheck: () => void;
  readonly sources: readonly CanonAiSourceRow[];
  /** Rows not settled yet: neither "Connect" nor "Ready" is known. */
  readonly waits?: AiRowWaits;
  readonly checkingText?: string;
  readonly onConnect: (choice: CanonConnectChoice) => void;
}) {
  const keys = props.sources.filter((s) => s.family === "key");
  return (
    <div className="flex flex-col gap-7" data-testid="canon-step-ai">
      <CanonStepTitle
        title="Connect your AI"
        lead={
          props.unoAi.state === "none"
            ? "Your bots think with it. Add the subscription you already pay for, or an API key."
            : "Your bots think with it. Uno AI comes with your plan. Add the subscription you already pay for, and bots use it for code and hard tasks."
        }
      />

      <Uno2Section
        label={props.unoAi.state === "ready" ? "Included in your plan" : "Your Uno account"}
        testId="canon-ai-uno"
      >
        <Uno2Row
          leading={<ProviderLogo family="uno" />}
          title="Uno AI"
          description={props.unoAi.line}
          trailing={<UnoAiMark state={props.unoAi.state} onRecheck={props.onRecheck} />}
        />
      </Uno2Section>

      <Uno2Section
        label="Your subscriptions"
        aside="Sign in right here"
        testId="canon-ai-subscriptions"
      >
        {CANON_AI_FAMILIES.flatMap((spec) => {
          const mine = props.sources.filter((s) => s.family === spec.family);
          const wait = props.waits?.[spec.family];
          if (wait === "loading") {
            return [
              <Uno2Row
                key={spec.family}
                testId={`canon-ai-loading-${spec.family}`}
                leading={<ProviderLogo family={spec.family} />}
                title={spec.title}
                description={spec.pitch}
                trailing={<Skeleton className="h-8 w-24 rounded-lg" />}
              />,
            ];
          }
          if (mine.length === 0) {
            return [
              <Uno2Row
                key={spec.family}
                testId={`canon-ai-${spec.family}`}
                leading={<ProviderLogo family={spec.family} />}
                title={spec.title}
                description={spec.pitch}
                trailing={
                  wait ? (
                    <StillChecking text={props.checkingText} />
                  ) : (
                    <QuietButton
                      onClick={() => props.onConnect(spec.family)}
                      data-testid={`canon-ai-connect-${spec.family}`}
                    >
                      <PlusIcon />
                      Connect
                    </QuietButton>
                  )
                }
              />,
            ];
          }
          return mine.map((source) => (
            <Uno2Row
              key={source.key}
              testId={`canon-ai-${spec.family}`}
              leading={<ProviderLogo family={spec.family} />}
              title={source.title}
              titleAddon={
                source.account ? (
                  <span className="truncate text-xs text-muted-foreground">{source.account}</span>
                ) : null
              }
              description={source.line}
              trailing={
                wait ? (
                  <StillChecking text={props.checkingText} />
                ) : source.state === "ready" ? (
                  <ReadyMark />
                ) : source.state === "local" ? (
                  <QuietButton
                    onClick={() => props.onConnect(spec.family)}
                    data-testid={`canon-ai-add-${spec.family}`}
                  >
                    <PlusIcon />
                    Add for bots
                  </QuietButton>
                ) : source.state === "signin" ? (
                  <QuietButton
                    onClick={() => props.onConnect(spec.family)}
                    data-testid={`canon-ai-signin-${spec.family}`}
                  >
                    <LogInIcon />
                    Sign in
                  </QuietButton>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <StatusDot tone="attention" />
                    {source.state === "resting"
                      ? "Resting"
                      : source.state === "paused"
                        ? "Paused"
                        : "Starting"}
                  </span>
                )
              }
            />
          ));
        })}
      </Uno2Section>

      {keys.length > 0 ? (
        <Uno2Section label="API keys" testId="canon-ai-keys">
          {keys.map((k) => (
            <Uno2Row
              key={k.key}
              leading={<ProviderLogo family="key" />}
              title={k.title}
              description={k.line}
              trailing={k.state === "ready" ? <ReadyMark /> : <StatusDot tone="off" />}
            />
          ))}
        </Uno2Section>
      ) : null}

      <div className="px-1">
        <TextAction onClick={() => props.onConnect("api")} data-testid="canon-ai-connect-api">
          <KeyRoundIcon />
          Use an API key instead
        </TextAction>
      </div>
    </div>
  );
}
