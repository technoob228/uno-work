import { useQuery } from "@tanstack/react-query";
import { usePrimaryEnvironmentId } from "../../environments/primary";
import { unoCloudStateQueryOptions } from "../../lib/workspaceReactQuery";
import { AccountRequests } from "../chat/LocalRequests";
export function ProjectRequests(props: {
  botId: string;
  projects: readonly string[];
  draft: string;
  edit: (text: string) => void;
}) {
  const account = useQuery(unoCloudStateQueryOptions(usePrimaryEnvironmentId())).data?.account
    ?.userId;
  if (!account || account < 1) return null;
  return <AccountRequests key={account} {...props} account={account} />;
}
