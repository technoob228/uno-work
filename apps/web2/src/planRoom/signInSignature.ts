import type { ServerProvider } from "@t3tools/contracts";

type SignInFacts = Pick<ServerProvider, "instanceId" | "enabled" | "installed" | "auth">;

/**
 * Who is signed in where, as one comparable line. Only what decides which plan
 * rows exist: a changed model list or version is not a new sign-in.
 */
export function signInSignature(
  computers: ReadonlyArray<{
    readonly environmentId: string;
    readonly providers: ReadonlyArray<SignInFacts>;
  }>,
): string {
  return computers
    .flatMap(({ environmentId, providers }) =>
      providers
        .filter((provider) => provider.enabled && provider.installed)
        .filter((provider) => provider.auth.status === "authenticated")
        .map((provider) => `${environmentId}/${provider.instanceId}/${provider.auth.email ?? ""}`),
    )
    .toSorted()
    .join("\n");
}
