/**
 * Calm, scannable safety summary for personal Mac bot access (L4 hard blocks +
 * double opt-in). Full-perimeter border only — never a colored side stripe.
 *
 * @module components/settings/MacBotSafetySummary
 */
import { ShieldAlertIcon } from "lucide-react";

const ALWAYS_BLOCKED_ITEMS: ReadonlyArray<{
  readonly label: string;
  readonly detail: string;
}> = [
  { label: "Keychain", detail: "macOS passwords and certificates" },
  { label: "SSH keys", detail: "~/.ssh/id_* and private keys" },
  { label: ".env files", detail: "secrets and local tokens" },
  { label: "Docker", detail: "containers and heavy test runs — cloud only" },
];

export function MacBotSafetySummary(props: {
  readonly testId?: string;
  readonly alwaysBlocked?: readonly string[];
}) {
  const extraBlocked = (props.alwaysBlocked ?? []).filter(
    (entry) =>
      !/^(keychain|ssh|dotenv|\.env|docker)$/i.test(entry.trim()) &&
      !ALWAYS_BLOCKED_ITEMS.some((item) => item.label.toLowerCase() === entry.trim().toLowerCase()),
  );
  return (
    <div
      className="mx-4 my-3 rounded-xl border border-border/70 bg-muted/25 px-3.5 py-3 sm:mx-5"
      data-testid={props.testId ?? "mac-bot-safety-summary"}
    >
      <div className="flex items-center gap-2 text-xs font-medium text-foreground">
        <ShieldAlertIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span>Always blocked on a Mac</span>
      </div>
      <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
        {ALWAYS_BLOCKED_ITEMS.map((item) => (
          <li
            key={item.label}
            className="flex flex-col rounded-lg border border-border/50 bg-background/70 px-2.5 py-1.5"
          >
            <span className="text-xs font-medium text-foreground">{item.label}</span>
            <span className="text-2xs text-muted-foreground">{item.detail}</span>
          </li>
        ))}
      </ul>
      {extraBlocked.length > 0 ? (
        <p className="mt-2 font-mono text-2xs text-muted-foreground">
          Also blocked by host policy: {extraBlocked.join(" · ")}
        </p>
      ) : null}
      <p className="mt-2 text-2xs text-muted-foreground">
        Regular tasks always run in the cloud. Turning the switch off stops any running Mac commands
        right away.
      </p>
    </div>
  );
}
