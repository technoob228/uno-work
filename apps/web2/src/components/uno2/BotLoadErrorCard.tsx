/** The bots, or one conversation, didn't load: say so calmly, offer one retry. */
import { botErrorText } from "../../uno2/botErrorText";
import { QuietButton } from "./uno2Layout";

export function BotLoadErrorCard(props: {
  readonly title: string;
  readonly error: unknown;
  readonly retrying: boolean;
  readonly onRetry: () => void;
  readonly testId: string;
  readonly retryTestId: string;
}) {
  const detail = botErrorText(props.error).trim();
  return (
    <div
      className="mx-auto mt-[14vh] flex w-full max-w-[420px] flex-col items-center gap-3 rounded-xl border border-border bg-card px-6 py-7 text-center"
      data-testid={props.testId}
      role="alert"
    >
      <p className="text-base font-medium text-foreground">{props.title}</p>
      {detail ? (
        <p className="line-clamp-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {detail}
        </p>
      ) : null}
      <QuietButton
        disabled={props.retrying}
        onClick={props.onRetry}
        data-testid={props.retryTestId}
      >
        {props.retrying ? "Trying…" : "Try again"}
      </QuietButton>
    </div>
  );
}
