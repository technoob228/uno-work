// Cases ported from upstream T3 Code (pingdotgg/t3code, MIT:
// AntigravityProtocol.test.ts, antigravityAuthSupport.test.ts,
// AntigravityAcpSupport.test.ts) and adapted to Uno Work's ACP layer.
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";

import type * as EffectAcpSchema from "effect-acp/schema";
import { describe, expect, it } from "vitest";

import {
  ANTIGRAVITY_ADC_CREDENTIALS_ENV,
  ANTIGRAVITY_API_KEY_ENV,
  ANTIGRAVITY_AUTH_METHOD_AGENT_PLATFORM,
  ANTIGRAVITY_AUTH_METHOD_ENV,
  ANTIGRAVITY_GCP_LOCATION_ENV,
  ANTIGRAVITY_GCP_PROJECT_ENV,
  ANTIGRAVITY_PROFILE_DIR_ENV,
  antigravityAcpArgs,
  antigravityAuthMethodFor,
  antigravityAutoApprove,
  antigravityClientInfo,
  antigravityCredentialStore,
  antigravityLoginArgs,
  antigravityLoginResponse,
  antigravityModeFor,
  antigravityPreflight,
  antigravityProcessEnvironment,
  antigravityRefusePrompt,
  antigravityTokenFile,
  antigravityToolOutlivesPrompt,
  canLookAtSignInQuietly,
  describeAntigravityAuth,
  extractAntigravityElicitationForm,
  extractAntigravityUserInputQuestion,
  findAntigravityAuthorizationUrl,
  hasAntigravityToken,
  isAntigravityPendingQuestionMediaError,
  isAntigravitySignInRequiredText,
  noteAntigravitySignInWorks,
  noteAntigravityStartFailure,
  isAntigravityVersionSupported,
  legacyAntigravityFamily,
  makeAntigravitySessionUpdateTransform,
  probeAntigravityKeyring,
  makeAntigravityUserInputResponse,
  materializeAntigravityShadowHome,
  parseAntigravityAuthorizationUrl,
  planAntigravityModelSelection,
  prepareAntigravityLaunch,
  probeAntigravityAuth,
  sanitizeAntigravityToolPayload,
} from "./AntigravityAcpSupport.ts";
import { accountFolder, newAccountInstanceId, removeAccountFolder } from "../providerAccounts.ts";

const loopbackUrl =
  "https://accounts.google.com/o/oauth2/v2/auth?response_type=code" +
  "&client_id=test-client&redirect_uri=http%3A%2F%2F127.0.0.1%3A46353%2F" +
  "&state=test-opaque-state&code_challenge=test-challenge&code_challenge_method=S256";

const loginUrl =
  "https://accounts.google.com/o/oauth2/auth?access_type=offline&code_challenge_method=S256&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=login-state";

/** What `agy acp --login` 1.5.16 printed on a cloud computer (24.11.2026), link shortened. */
const LOGIN_OUTPUT = `Open this link in a browser to log in with Google:\n\n  ${loginUrl}\n\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\n`;

describe("Antigravity authorization URL", () => {
  it("accepts the link agy prints and finds it in the CLI output", () => {
    expect(parseAntigravityAuthorizationUrl(loopbackUrl)?.kind).toBe("loopback");
    const pending = findAntigravityAuthorizationUrl(LOGIN_OUTPUT);
    expect(pending?.kind).toBe("code");
    expect(pending?.redirectUri).toBe("https://antigravity.google/oauth-callback");
    expect(pending?.state).toBe("login-state");
  });

  it("rejects other origins, ambiguous state, and other redirects", () => {
    for (const invalid of [
      loopbackUrl.replace("https:", "http:"),
      loopbackUrl.replace("accounts.google.com", "accounts.google.com.example.invalid"),
      loopbackUrl.replace("accounts.google.com", "secret@accounts.google.com"),
      loopbackUrl.replace("/o/oauth2/v2/auth", "/another-path"),
      `${loopbackUrl}#secret-fragment`,
      `${loopbackUrl}&state=another-state`,
      loopbackUrl.replace("test-opaque-state", ""),
      loopbackUrl.replace("127.0.0.1", "localhost"),
      loopbackUrl.replace("127.0.0.1", "169.254.169.254"),
      loopbackUrl.replace("46353", "70000"),
      loopbackUrl.replace("46353%2F", "46353%2Fother"),
      loopbackUrl.replace("response_type=code", "response_type=token"),
      loginUrl.replace("antigravity.google", "antigravity.google.example.invalid"),
      "not a URL containing secret-code",
    ]) {
      expect(parseAntigravityAuthorizationUrl(invalid)).toBeUndefined();
    }
  });
});

describe("Antigravity code sign-in", () => {
  it("accepts only a code or the page URL for that sign-in", () => {
    const pending = parseAntigravityAuthorizationUrl(loginUrl)!;
    const page = "https://antigravity.google/oauth-callback?state=login-state&code=4%2F0Ab-c";
    expect(antigravityLoginResponse(pending, " 4/0Ab-code_1.x~ ")).toBe("4/0Ab-code_1.x~");
    expect(antigravityLoginResponse(pending, page)).toBe(page);
    for (const invalid of [
      "",
      "4/0Ab code",
      "4/0Ab\nsecond line",
      page.replace("login-state", "other-state"),
      page.replace("antigravity.google", "evil.example"),
      page.replace("&code=4%2F0Ab-c", ""),
      `${page}&code=again`,
    ]) {
      expect(antigravityLoginResponse(pending, invalid)).toBeUndefined();
    }
  });

  it("recognizes the agent's own not-signed-in answers", () => {
    expect(isAntigravitySignInRequiredText("Authentication required")).toBe(true);
    expect(
      isAntigravitySignInRequiredText(
        "No browser is available here (this is a remote (SSH) session). Run `agy acp --login`",
      ),
    ).toBe(true);
    expect(
      isAntigravitySignInRequiredText(
        'oauth2: "invalid_grant" "Token has been expired or revoked."',
      ),
    ).toBe(true);
    for (const other of [
      "Rate limit exceeded",
      "dial tcp: lookup oauth2.googleapis.com: no such host",
      "authentication failed or timed out",
      "context deadline exceeded",
    ]) {
      expect(isAntigravitySignInRequiredText(other)).toBe(false);
    }
  });
});

describe("Antigravity process environment", () => {
  const base = {
    PATH: "/usr/bin",
    HOME: "/home/u",
    GEMINI_API_KEY: "ambient-key",
    GOOGLE_API_KEY: "ambient-google",
    GOOGLE_APPLICATION_CREDENTIALS: "/creds.json",
    AGY_ACP_FORCE_FILE_STORAGE: "0",
  } satisfies NodeJS.ProcessEnv;

  it("keeps ambient Google credentials out and forces the sign-in file when asked", () => {
    const env = antigravityProcessEnvironment(base, { store: "file" });
    expect(env.GEMINI_API_KEY).toBeUndefined();
    expect(env.GOOGLE_API_KEY).toBeUndefined();
    expect(env.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
    expect(env.SSH_CONNECTION).toBe("127.0.0.1 0 127.0.0.1 0");
    expect(env.AGY_ACP_FORCE_FILE_STORAGE).toBe("1");
    expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("1");
    expect(env.PATH).toBe("/usr/bin");
    expect(base.GEMINI_API_KEY).toBe("ambient-key");
  });

  it("leaves the keyring alone and passes only the instance's own key", () => {
    const env = antigravityProcessEnvironment(
      { ...base, [ANTIGRAVITY_API_KEY_ENV]: " instance-key " },
      { store: "keyring", caBundlePath: "/etc/ssl/certs/ca-certificates.crt" },
    );
    expect(env.SSH_CONNECTION).toBeUndefined();
    expect(env.AGY_ACP_FORCE_FILE_STORAGE).toBeUndefined();
    expect(env.GEMINI_API_KEY).toBe("instance-key");
    expect(env[ANTIGRAVITY_API_KEY_ENV]).toBeUndefined();
    expect(env.SSL_CERT_FILE).toBe("/etc/ssl/certs/ca-certificates.crt");
  });
});

describe("Antigravity sign-in state", () => {
  const home = async (token?: string) => {
    const dir = await mkdtemp(nodePath.join(os.tmpdir(), "agy-auth-"));
    const env = { GEMINI_HOME: nodePath.join(dir, ".gemini") };
    if (token !== undefined) {
      const file = antigravityTokenFile(env);
      await mkdir(nodePath.dirname(file), { recursive: true });
      await writeFile(file, token);
    }
    return env;
  };

  it("prefers the API key, then the file, then the keyring", () => {
    expect(describeAntigravityAuth({ apiKey: true, tokenFile: true, keyring: true }).type).toBe(
      "gemini-api-key",
    );
    expect(describeAntigravityAuth({ apiKey: false, tokenFile: true, keyring: true }).type).toBe(
      "google-file",
    );
    expect(describeAntigravityAuth({ apiKey: false, tokenFile: false, keyring: true }).type).toBe(
      "google-keyring",
    );
    expect(
      describeAntigravityAuth({ apiKey: false, tokenFile: false, keyring: false }).status,
    ).toBe("unauthenticated");
  });

  it("finds the agy 1.6+ Keychain sign-in (account antigravity-unified) as well as the 1.5 one", async () => {
    const lookupFor = (present: string) => {
      const calls: string[][] = [];
      const lookup = async (command: string, args: ReadonlyArray<string>) => {
        calls.push([command, ...args]);
        return args.includes(present);
      };
      return { calls, lookup };
    };
    const unified = lookupFor("antigravity-unified");
    expect(await probeAntigravityKeyring("darwin", unified.lookup)).toBe(true);
    expect(unified.calls[0]).toEqual([
      "/usr/bin/security",
      "find-generic-password",
      "-s",
      "gemini",
      "-a",
      "antigravity-unified",
    ]);
    expect(await probeAntigravityKeyring("darwin", lookupFor("antigravity").lookup)).toBe(true);
    expect(await probeAntigravityKeyring("darwin", lookupFor("nothing").lookup)).toBe(false);
    expect(await probeAntigravityKeyring("linux", lookupFor("antigravity").lookup)).toBe(false);
  });

  it("reads a token the CLI wrote, and not an empty one", () => {
    expect(hasAntigravityToken(JSON.stringify({ token: { refresh_token: "r" } }))).toBe(true);
    expect(hasAntigravityToken(JSON.stringify({ token: {} }))).toBe(false);
    expect(hasAntigravityToken("")).toBe(false);
  });

  it("finds the sign-in file on Linux and uses the file there", async () => {
    const signedIn = await home(JSON.stringify({ token: { access_token: "a" } }));
    expect((await probeAntigravityAuth(signedIn, "linux")).type).toBe("google-file");
    expect(await antigravityCredentialStore(signedIn, "linux")).toBe("file");
    const signedOut = await home();
    expect((await probeAntigravityAuth(signedOut, "linux")).status).toBe("unauthenticated");
    expect(await antigravityCredentialStore(signedOut, "linux")).toBe("file");
    expect(await antigravityCredentialStore(signedOut, "darwin")).toBe("keyring");
    expect(await antigravityCredentialStore(signedIn, "darwin")).toBe("file");
  });

  it("doesn't call a sign-in that Google has ended signed in, until there is another one", async () => {
    const env = await home(JSON.stringify({ token: { refresh_token: "r" } }));
    const state = () => probeAntigravityAuth(env, "linux");
    expect(await noteAntigravityStartFailure(env, "no such host")).toBe(false);
    expect((await state()).status).toBe("authenticated");
    expect(await noteAntigravityStartFailure(env, "Authentication required")).toBe(true);
    expect(await state()).toMatchObject({
      status: "unauthenticated",
      type: "google-file",
      refused: true,
    });
    expect(await antigravityPreflight(env)).toContain("has ended");
    // A key of the person's own needs no Google sign-in.
    const withKey = { ...env, [ANTIGRAVITY_API_KEY_ENV]: "k" };
    expect((await probeAntigravityAuth(withKey, "linux")).status).toBe("authenticated");
    expect(await noteAntigravityStartFailure(withKey, "Authentication required")).toBe(false);
    // The file is written anew: by Uno Work, a terminal, anybody.
    await writeFile(antigravityTokenFile(env), JSON.stringify({ token: { refresh_token: "new" } }));
    expect((await state()).status).toBe("authenticated");
    // Refused, and then a session opens all the same.
    await noteAntigravityStartFailure(env, "Authentication required");
    expect(noteAntigravitySignInWorks(env)).toBe(true);
    expect((await state()).status).toBe("authenticated");
  });

  it("looks for an ended sign-in by itself only where no browser can pop up", () => {
    expect(canLookAtSignInQuietly({}, "linux")).toBe(true);
    expect(canLookAtSignInQuietly({ DISPLAY: ":0" }, "linux")).toBe(false);
    expect(canLookAtSignInQuietly({}, "darwin")).toBe(false);
    expect(canLookAtSignInQuietly({}, "win32")).toBe(false);
  });

  it("authenticates with the key or Agent Platform when configured", () => {
    expect(antigravityAuthMethodFor({ [ANTIGRAVITY_API_KEY_ENV]: "k" })).toBe("gemini-api-key");
    expect(
      antigravityAuthMethodFor({
        [ANTIGRAVITY_AUTH_METHOD_ENV]: ANTIGRAVITY_AUTH_METHOD_AGENT_PLATFORM,
      }),
    ).toBe("agent-platform");
    expect(antigravityAuthMethodFor({ [ANTIGRAVITY_GCP_PROJECT_ENV]: "work-proj" })).toBe(
      "agent-platform",
    );
    expect(antigravityAuthMethodFor({})).toBe("oauth-personal");
  });

  it("isolates profile-dir connections from the OS keyring and passes --gemini-dir", async () => {
    const profileDir = await mkdtemp(nodePath.join(os.tmpdir(), "agy-iso-"));
    try {
      const isolatedEnv = { [ANTIGRAVITY_PROFILE_DIR_ENV]: profileDir };
      expect(antigravityAcpArgs({})).toEqual(["acp"]);
      expect(antigravityAcpArgs(isolatedEnv)).toEqual(["acp", "--gemini-dir", profileDir]);
      expect(antigravityLoginArgs({})).toEqual(["acp", "--login"]);
      expect(antigravityLoginArgs(isolatedEnv)).toEqual([
        "acp",
        "--gemini-dir",
        profileDir,
        "--login",
      ]);

      // Even on darwin, an isolated profile never falls back to the shared OS Keychain.
      expect(await antigravityCredentialStore(isolatedEnv, "darwin")).toBe("file");
      expect((await probeAntigravityAuth(isolatedEnv, "darwin")).status).toBe("unauthenticated");

      const tokenFile = antigravityTokenFile(isolatedEnv);
      await mkdir(nodePath.dirname(tokenFile), { recursive: true });
      await writeFile(tokenFile, JSON.stringify({ token: { refresh_token: "r2" } }));
      expect((await probeAntigravityAuth(isolatedEnv, "darwin")).type).toBe("google-file");
    } finally {
      await rm(profileDir, { recursive: true, force: true });
    }
  });

  it("supports Google Cloud Agent Platform (ADC) with project/location and optional credentials file", async () => {
    const dir = await mkdtemp(nodePath.join(os.tmpdir(), "agy-gcp-"));
    try {
      const missingEnv = {
        [ANTIGRAVITY_PROFILE_DIR_ENV]: nodePath.join(dir, "profile"),
        [ANTIGRAVITY_AUTH_METHOD_ENV]: ANTIGRAVITY_AUTH_METHOD_AGENT_PLATFORM,
        [ANTIGRAVITY_GCP_PROJECT_ENV]: "work-gcp-123",
        [ANTIGRAVITY_GCP_LOCATION_ENV]: "us-central1",
        [ANTIGRAVITY_ADC_CREDENTIALS_ENV]: nodePath.join(dir, "missing-adc.json"),
      };
      const missing = await probeAntigravityAuth(missingEnv, "linux", dir);
      expect(missing.status).toBe("unauthenticated");
      expect(missing.message).toMatch(/gcloud auth application-default login/);

      const adcPath = nodePath.join(dir, "adc.json");
      await writeFile(adcPath, JSON.stringify({ type: "authorized_user" }));
      const readyEnv = {
        ...missingEnv,
        [ANTIGRAVITY_ADC_CREDENTIALS_ENV]: adcPath,
      };
      const ready = await probeAntigravityAuth(readyEnv, "darwin", dir);
      expect(ready).toEqual({
        status: "authenticated",
        type: "agent-platform",
        label: "Google Cloud · work-gcp-123",
      });

      const launch = await prepareAntigravityLaunch(readyEnv, {
        platform: "darwin",
        homeDir: dir,
      });
      expect(launch.acpArgs).toEqual(["acp", "--gemini-dir", nodePath.join(dir, "profile")]);
      expect(launch.environment.GOOGLE_CLOUD_PROJECT).toBe("work-gcp-123");
      expect(launch.environment.GOOGLE_CLOUD_LOCATION).toBe("us-central1");
      expect(launch.environment.GOOGLE_APPLICATION_CREDENTIALS).toBe(adcPath);
      expect(launch.environment.SSH_CONNECTION).toBeUndefined();
      expect(launch.environment.HOME).toBeUndefined();

      const settings = JSON.parse(
        await readFile(nodePath.join(dir, "profile", "antigravity-cli", "settings.json"), "utf8"),
      ) as { auth?: { type?: string }; gcp?: { project?: string; location?: string } };
      expect(settings.auth?.type).toBe("agent-platform");
      expect(settings.gcp).toEqual({ project: "work-gcp-123", location: "us-central1" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("materializes a macOS shadow HOME without Library/Keychains and cleans up safely", async () => {
    const fakeHome = await mkdtemp(nodePath.join(os.tmpdir(), "agy-shome-"));
    try {
      await mkdir(nodePath.join(fakeHome, ".ssh"), { recursive: true });
      await writeFile(nodePath.join(fakeHome, ".gitconfig"), "[user]\nname = Test\n");
      await mkdir(nodePath.join(fakeHome, "Library", "Application Support"), { recursive: true });
      await mkdir(nodePath.join(fakeHome, "Library", "Keychains"), { recursive: true });
      await writeFile(
        nodePath.join(fakeHome, "Library", "Keychains", "login.keychain-db"),
        "real-keychain",
      );

      const profileDir = accountFolder(fakeHome, newAccountInstanceId("antigravity"));
      const shadowHome = await materializeAntigravityShadowHome({
        profileDir,
        realHome: fakeHome,
      });
      expect(shadowHome).toBe(nodePath.join(profileDir, ".home"));
      expect(await readlink(nodePath.join(shadowHome!, ".gemini"))).toBe(profileDir);
      expect(await readlink(nodePath.join(shadowHome!, ".ssh"))).toBe(
        nodePath.join(fakeHome, ".ssh"),
      );
      expect(await readlink(nodePath.join(shadowHome!, "Library", "Application Support"))).toBe(
        nodePath.join(fakeHome, "Library", "Application Support"),
      );
      await expect(lstat(nodePath.join(shadowHome!, "Library", "Keychains"))).rejects.toThrow();
      await expect(lstat(nodePath.join(shadowHome!, ".uno-accounts"))).rejects.toThrow();

      // Darwin OAuth launch uses shadow HOME; Linux leaves HOME untouched.
      const darwinLaunch = await prepareAntigravityLaunch(
        { PATH: "/usr/bin", HOME: fakeHome, [ANTIGRAVITY_PROFILE_DIR_ENV]: profileDir },
        { platform: "darwin", homeDir: fakeHome },
      );
      expect(darwinLaunch.environment.HOME).toBe(shadowHome);
      expect(darwinLaunch.environment.GEMINI_HOME).toBe(profileDir);
      expect(darwinLaunch.environment.SSH_CONNECTION).toBe("127.0.0.1 0 127.0.0.1 0");
      expect(darwinLaunch.acpArgs).toEqual(["acp", "--gemini-dir", profileDir]);

      const linuxLaunch = await prepareAntigravityLaunch(
        { PATH: "/usr/bin", HOME: fakeHome, [ANTIGRAVITY_PROFILE_DIR_ENV]: profileDir },
        { platform: "linux", homeDir: fakeHome },
      );
      expect(linuxLaunch.environment.HOME).toBe(fakeHome);
      expect(linuxLaunch.environment.GEMINI_HOME).toBe(profileDir);

      // Removing the account folder never deletes anything in realHome or Keychains.
      expect(await removeAccountFolder(fakeHome, profileDir)).toBe(true);
      expect(
        await readFile(
          nodePath.join(fakeHome, "Library", "Keychains", "login.keychain-db"),
          "utf8",
        ),
      ).toBe("real-keychain");
      expect(await readFile(nodePath.join(fakeHome, ".gitconfig"), "utf8")).toContain("Test");
    } finally {
      await rm(fakeHome, { recursive: true, force: true });
    }
  });
});

describe("Antigravity release gates", () => {
  it.each([
    ["1.4.9", false, "zed"],
    ["1.5.0", true, "zed"],
    ["1.5.1", true, "uno-work"],
    ["1.5.16", true, "uno-work"],
    [undefined, true, "zed"],
  ] as const)("%s: chats %s, client %s", (version, supported, client) => {
    expect(isAntigravityVersionSupported(version)).toBe(supported);
    expect(antigravityClientInfo(version, "0.0.194").name).toBe(client);
  });
});

const questionRequest = {
  sessionId: "session-1",
  toolCall: {
    toolCallId: "interaction_9960062f",
    status: "pending",
    title: "Which result label should be used for the verification?",
    rawInput: {},
  },
  options: [
    { optionId: "1", name: "Verified", kind: "allow_once" },
    { optionId: "2", name: "Needs review", kind: "allow_once" },
  ],
} satisfies EffectAcpSchema.RequestPermissionRequest;

describe("Antigravity questions", () => {
  const permissionRequest = {
    sessionId: "session-1",
    toolCall: { toolCallId: "command-1", kind: "execute", title: "Run command" },
    options: [
      { optionId: "remember", name: "Allow always", kind: "allow_always" },
      { optionId: "once", name: "Allow", kind: "allow_once" },
      { optionId: "stop", name: "Deny", kind: "reject_once" },
    ],
  } satisfies EffectAcpSchema.RequestPermissionRequest;

  it("routes the native question to a question card, not an approval", () => {
    expect(extractAntigravityUserInputQuestion(questionRequest)).toEqual({
      id: "interaction_9960062f",
      header: "Question",
      question: "Which result label should be used for the verification?",
      multiSelect: false,
      options: [
        { label: "Verified", description: "Verified" },
        { label: "Needs review", description: "Needs review" },
      ],
    });
    expect(extractAntigravityUserInputQuestion(permissionRequest)).toBeUndefined();
    expect(antigravityAutoApprove(questionRequest)).toBeUndefined();
  });

  it("answers with the option for a label or an id", () => {
    for (const answer of ["1", ["1"], "Verified"]) {
      expect(
        makeAntigravityUserInputResponse(questionRequest, { interaction_9960062f: answer }),
      ).toEqual({ outcome: { outcome: "selected", optionId: "1" } });
    }
  });

  it("does not treat a question's reject choice as cancellation", () => {
    const request = {
      ...questionRequest,
      options: [{ optionId: "deny", name: "Do not trust", kind: "reject_once" as const }],
    };
    expect(makeAntigravityUserInputResponse(request, { interaction_9960062f: "deny" })).toEqual({
      outcome: { outcome: "selected", optionId: "deny" },
    });
  });

  it("tells duplicate labels apart", () => {
    const request = {
      ...questionRequest,
      options: questionRequest.options.map((option) => ({ ...option, name: "Same label" })),
    };
    expect(
      extractAntigravityUserInputQuestion(request)?.options.map((option) => option.label),
    ).toEqual(["Same label (1)", "Same label (2)"]);
    expect(
      makeAntigravityUserInputResponse(request, { interaction_9960062f: "Same label" }),
    ).toBeUndefined();
    expect(
      makeAntigravityUserInputResponse(request, { interaction_9960062f: "Same label (2)" }),
    ).toEqual({ outcome: { outcome: "selected", optionId: "2" } });
  });

  it.each([undefined, null, "", "arbitrary answer", [], ["1", "2"], { answer: "1" }, 1])(
    "gives no answer for an unsupported one: %j",
    (answer) => {
      expect(
        makeAntigravityUserInputResponse(questionRequest, { interaction_9960062f: answer }),
      ).toBeUndefined();
    },
  );

  it("rejects missing or duplicate native option IDs", () => {
    for (const optionId of ["", "1"]) {
      const request = {
        ...questionRequest,
        options: [questionRequest.options[0]!, { ...questionRequest.options[1]!, optionId }],
      };
      expect(extractAntigravityUserInputQuestion(request)).toBeUndefined();
    }
  });

  it("bounds question text without splitting a character", () => {
    const title = "Q".repeat(7_994) + "🧪";
    const label = "O".repeat(506) + "🧪";
    const request = {
      ...questionRequest,
      toolCall: { ...questionRequest.toolCall, title: title + "🚀 continued" },
      options: [
        { optionId: "stable-choice", name: label + "🚀 continued", kind: "allow_once" as const },
      ],
    };
    const question = extractAntigravityUserInputQuestion(request);
    expect(question?.question).toBe(title + "...");
    expect(question?.options).toEqual([{ label: label + "...", description: label + "..." }]);
    expect(
      makeAntigravityUserInputResponse(request, { interaction_9960062f: label + "..." }),
    ).toEqual({ outcome: { outcome: "selected", optionId: "stable-choice" } });
  });

  it("extracts agy ask_question elicitation forms in numeric order and routes labels, custom text, and attached files", () => {
    const singleChoiceField = {
      type: "string" as const,
      title: "Как переводим ассистентов на микротред-архитектуру в быстром релизе 0.0.208?",
      oneOf: [
        { const: "1", title: "(Recommended) Встроенный микротред-движок в uno-work-app" },
        { const: "2", title: "Подключить облачный uno-fluid-bot" },
      ],
    };
    const multiChoiceField = {
      type: "array" as const,
      title: "Какие харнессы должны работать завтра?",
      items: {
        anyOf: [
          { const: "1", title: "Claude Code" },
          { const: "2", title: "Antigravity" },
          { const: "3", title: "Codex" },
        ],
      },
    };
    const otherField = {
      type: "string" as const,
      title: "Other",
      description: "Optional free-form answer",
    };

    const form = extractAntigravityElicitationForm({
      sessionId: "session-1",
      mode: "form",
      message: "The agent has 3 questions.",
      requestedSchema: {
        type: "object",
        properties: {
          q1: singleChoiceField,
          q1_other: otherField,
          q10: { type: "string", title: "Ship it?", oneOf: [{ const: "1", title: "Yes" }] },
          q10_other: otherField,
          q2: multiChoiceField,
          q2_other: otherField,
        },
      },
    });

    expect(
      form?.questions.map(({ id, header, question, multiSelect }) => ({
        id,
        header,
        question,
        multiSelect,
      })),
    ).toEqual([
      {
        id: "q1",
        header: "Question 1",
        question: singleChoiceField.title,
        multiSelect: false,
      },
      {
        id: "q2",
        header: "Question 2",
        question: multiChoiceField.title,
        multiSelect: true,
      },
      {
        id: "q10",
        header: "Question 3",
        question: "Ship it?",
        multiSelect: false,
      },
    ]);

    // Label answers from Uno Work's UI map back to const option ids.
    expect(
      form?.respond({
        q1: "(Recommended) Встроенный микротред-движок в uno-work-app",
        q2: ["Claude Code", "Antigravity"],
        q10: "Yes",
      }),
    ).toEqual({
      action: "accept",
      content: { q1: "1", q2: ["1", "2"], q10: "1" },
    });

    // Typed custom text goes to qN_other for both single-select and multi-select.
    expect(
      form?.respond({
        q1: "Свой вариант",
        q2: "клод код кодекс опенкод уно код антигравити",
      }),
    ).toEqual({
      action: "accept",
      content: {
        q1_other: "Свой вариант",
        q2_other: "клод код кодекс опенкод уно код антигравити",
      },
    });

    // Attached files on either single-select or multi-select preserve choices AND file paths.
    expect(
      form?.respond({
        q1: "Подключить облачный uno-fluid-bot\n\nAttached files:\n- /Users/mikhail/Uploads/2026-12/shot1.png",
        q2: ["Claude Code", "Codex", "Attached files:\n- /Users/mikhail/Uploads/2026-12/shot2.png"],
      }),
    ).toEqual({
      action: "accept",
      content: {
        q1: "2",
        q1_other: "Attached files:\n- /Users/mikhail/Uploads/2026-12/shot1.png",
        q2: ["1", "3"],
        q2_other: "Attached files:\n- /Users/mikhail/Uploads/2026-12/shot2.png",
      },
    });
  });

  it("detects agy pending-question media rejection errors", () => {
    expect(
      isAntigravityPendingQuestionMediaError(
        "Media attachments can't answer the agent's pending question; reply in text",
      ),
    ).toBe(true);
    expect(isAntigravityPendingQuestionMediaError("Authentication required")).toBe(false);
  });
});

describe("Antigravity permissions", () => {
  const mcpRequest = (title: string, rawInput: unknown = {}, kind?: string) =>
    ({
      sessionId: "s",
      toolCall: { toolCallId: "t", title, rawInput, ...(kind ? { kind } : {}) },
      options: [
        { optionId: "always", name: "Allow always", kind: "allow_always" },
        { optionId: "once", name: "Allow", kind: "allow_once" },
        { optionId: "no", name: "Deny", kind: "reject_once" },
      ],
    }) as EffectAcpSchema.RequestPermissionRequest;

  it("answers Uno Work's own MCP tools once, and nothing else", () => {
    expect(antigravityAutoApprove(mcpRequest("Run mcp_uno-work_show_card?"))).toBe("once");
    expect(
      antigravityAutoApprove(
        mcpRequest("MCP Tool show_card", { ServerName: "uno-work", ToolName: "show_card" }),
      ),
    ).toBe("once");
    expect(
      antigravityAutoApprove(
        mcpRequest("MCP Tool show_card", { ServerName: "other", ToolName: "show_card" }),
      ),
    ).toBeUndefined();
    expect(antigravityAutoApprove(mcpRequest("Run mcp_other_tool?"))).toBeUndefined();
    expect(
      antigravityAutoApprove(mcpRequest("Run mcp_uno-work_x?", { CommandLine: "rm -rf /" })),
    ).toBeUndefined();
    expect(
      antigravityAutoApprove(mcpRequest("Run mcp_uno-work_x?", {}, "execute")),
    ).toBeUndefined();
  });

  it("keeps sessions in agy's default mode", () => {
    expect(antigravityModeFor({ modeState: { availableModeIds: ["default", "auto"] } })).toBe(
      "default",
    );
    expect(antigravityModeFor({ modeState: { availableModeIds: [] } })).toBeUndefined();
  });

  it("keeps /logout out of chats", () => {
    expect(antigravityRefusePrompt("/logout")).toBeDefined();
    expect(antigravityRefusePrompt("log out of the site")).toBeUndefined();
  });
});

const modelConfig = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "gemini-3.8-flash",
  options: [
    { value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
    { value: "gemini-3.8-pro", name: "Gemini 3.8 Pro" },
    { value: "gpt-oss-120b", name: "GPT-OSS 120B" },
  ],
} as unknown as EffectAcpSchema.SessionConfigOption;

const thinkingConfig = {
  id: "thinking",
  name: "Thinking",
  category: "thought_level",
  type: "select",
  currentValue: "medium",
  options: [
    { value: "low", name: "Low" },
    { value: "medium", name: "Medium" },
    { value: "high", name: "High" },
  ],
} as unknown as EffectAcpSchema.SessionConfigOption;

describe("Antigravity model selection", () => {
  const configOptions = [modelConfig, thinkingConfig];

  it("keeps the session's own model for the default pick", () => {
    expect(
      planAntigravityModelSelection({
        configOptions,
        model: "antigravity-default",
        options: undefined,
      }),
    ).toEqual({ ok: true, model: "gemini-3.8-flash", writes: [] });
  });

  it("switches to a listed model, then sets its thinking level", () => {
    expect(
      planAntigravityModelSelection({
        configOptions,
        model: "gemini-3.8-pro",
        options: [{ id: "thinking", value: "high" }],
      }),
    ).toEqual({
      ok: true,
      model: "gemini-3.8-pro",
      writes: [{ configId: "model", value: "gemini-3.8-pro" }],
    });
    expect(
      planAntigravityModelSelection({
        configOptions,
        model: "gemini-3.8-flash",
        options: [{ id: "thinking", value: "high" }],
      }),
    ).toEqual({
      ok: true,
      model: "gemini-3.8-flash",
      writes: [{ configId: "thinking", value: "high" }],
    });
  });

  it("ignores a thinking level the model does not offer", () => {
    expect(
      planAntigravityModelSelection({
        configOptions,
        model: "gemini-3.8-flash",
        options: [{ id: "thinking", value: "max" }],
      }).ok && true,
    ).toBe(true);
    expect(
      planAntigravityModelSelection({
        configOptions,
        model: "gemini-3.8-flash",
        options: [{ id: "thinking", value: "max" }],
      }),
    ).toMatchObject({ writes: [] });
  });

  it("runs a model saved on runtime 1.3 as its family", () => {
    expect(legacyAntigravityFamily(configOptions, "gemini-3.8-flash-low")).toBe("gemini-3.8-flash");
    expect(
      planAntigravityModelSelection({
        configOptions,
        model: "gemini-3.8-pro-high",
        options: undefined,
      }),
    ).toEqual({
      ok: true,
      model: "gemini-3.8-pro",
      writes: [{ configId: "model", value: "gemini-3.8-pro" }],
    });
    expect(
      planAntigravityModelSelection({
        configOptions,
        model: "gemini-3.8-flash-low",
        options: undefined,
      }),
    ).toEqual({ ok: true, model: "gemini-3.8-flash", writes: [] });
  });

  it("refuses a model this account does not have", () => {
    expect(
      planAntigravityModelSelection({ configOptions, model: "claude-opus-9", options: undefined }),
    ).toMatchObject({ ok: false });
  });
});

describe("Antigravity session updates", () => {
  it("turns update_steps into the plan and drops the tool row", () => {
    const transform = makeAntigravitySessionUpdateTransform();
    const result = transform({
      sessionId: "s",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "steps-1",
        title: "Run update_steps",
        kind: "other",
        status: "in_progress",
        rawInput: {
          steps: [
            { title: "Read the code", status: "done" },
            { title: "Write the fix", status: "in_progress" },
            { title: "Run tests", status: "todo" },
          ],
        },
      },
    } as EffectAcpSchema.SessionNotification);
    expect(result?.update).toEqual({
      sessionUpdate: "plan",
      entries: [
        { content: "Read the code", priority: "medium", status: "completed" },
        { content: "Write the fix", priority: "medium", status: "in_progress" },
        { content: "Run tests", priority: "medium", status: "pending" },
      ],
    });
    expect(
      transform({
        sessionId: "s",
        update: { sessionUpdate: "tool_call_update", toolCallId: "steps-1", status: "completed" },
      } as EffectAcpSchema.SessionNotification),
    ).toBeUndefined();
  });

  it("fills the command row from agy's native fields and bounds output", () => {
    const transform = makeAntigravitySessionUpdateTransform();
    const result = transform({
      sessionId: "s",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "cmd-1",
        title: "run_command",
        kind: "execute",
        status: "in_progress",
        rawInput: { CommandLine: "npm test", Cwd: "/work" },
        rawOutput: { output: "x".repeat(20_000) },
      },
    } as EffectAcpSchema.SessionNotification);
    const update = result?.update as {
      rawInput: Record<string, unknown>;
      rawOutput: { output: string };
    };
    expect(update.rawInput.command).toBe("npm test");
    expect(update.rawInput.cwd).toBe("/work");
    expect(update.rawOutput.output.length).toBeLessThan(8_100);
    expect(update.rawOutput.output.startsWith("[Earlier output truncated]")).toBe(true);
  });

  it("names a subagent call by its role", () => {
    const result = makeAntigravitySessionUpdateTransform()({
      sessionId: "s",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "sub-1",
        title: "Running start_subagent",
        kind: "other",
        status: "in_progress",
        rawInput: { Role: "researcher" },
      },
    } as EffectAcpSchema.SessionNotification);
    expect((result?.update as { title?: string } | undefined)?.title).toBe("Subagent: researcher");
  });

  it("drops inline images from tool payloads", () => {
    expect(
      sanitizeAntigravityToolPayload({
        content: [
          { type: "image", data: "AAAA", mimeType: "image/png", uri: "file:///shot.png" },
          { type: "text", text: "data:image/png;base64,AAAA" },
          { type: "text", text: "ok" },
        ],
      }),
    ).toEqual({
      content: [
        { type: "image", mimeType: "image/png", uri: "file:///shot.png" },
        { type: "text" },
        { type: "text", text: "ok" },
      ],
    });
  });

  it("lets a running command or a scheduled wake outlive the turn", () => {
    expect(
      antigravityToolOutlivesPrompt({
        toolCallId: "a",
        kind: "execute",
        data: { rawInput: { CommandLine: "npm run dev" } },
      }),
    ).toBe(true);
    expect(
      antigravityToolOutlivesPrompt({
        toolCallId: "a",
        kind: "execute",
        data: { rawInput: { CommandLine: "npm run dev", IsDaemon: true } },
      }),
    ).toBe(false);
    expect(antigravityToolOutlivesPrompt({ toolCallId: "b", kind: "read", data: {} })).toBe(false);
  });
});
