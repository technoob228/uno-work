/**
 * "A stranger came": every `HttpRouter.add(...)` registered anywhere under
 * `src/` must either call a recognized auth/possession gate from inside its
 * own handler, or be named in {@link REVIEWED_PUBLIC_ROUTES} with a reason a
 * human signed off on. A new route that does neither — including one added
 * to a file that already has gated routes next to it — fails this test. Keep
 * `REVIEWED_PUBLIC_ROUTES` and {@link REVIEWED_INDIRECTLY_GATED} in sync with
 * reality: anything your editor renamed or moved shows up as a mismatch, not
 * a silent pass.
 *
 * This is a static census, not a live HTTP probe: it proves "this handler's
 * own text calls a gate" for the vast majority, and makes every exception
 * explicit and reviewed. A few of the highest-value paths (the owner
 * session, the browser bridge, pairing, the WS handshake) are additionally
 * exercised live without a session in server.test.ts.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_ROOT = join(import.meta.dirname);

/**
 * Only true session/capability-token checks. Deliberately NOT included:
 * `authoriz*`-prefixed helpers (`authorizeLocalBridgeRequest`,
 * `authorizeInternalExecRequest`) and possession/credential helpers
 * (`verifyPanelToken`, `peekSecretRequest`, `exchangeBootstrapCredential`,
 * …) — those back the reviewed exceptions below and must stay reviewed by
 * name, not blend into "gated" the moment their helper name happens to
 * appear in a call's text.
 */
const GATE_IDENTIFIER_RE = new RegExp(
  ["authenticate[A-Za-z]*", "require[A-Za-z]*", "ManagerTokenAuth[A-Za-z]*", "ownerConfirmed"].join(
    "|",
  ),
);

interface RegisteredRoute {
  readonly method: string;
  readonly path: string;
  readonly file: string;
  /** The exact source text of this `HttpRouter.add(...)` call, for the gate check. */
  readonly callText: string;
}

/** Every `.ts` file under `src/`, excluding tests, to scan for route registrations. */
function listSourceFiles(dir: string): Array<string> {
  const out: Array<string> = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      out.push(...listSourceFiles(full));
    } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts") && !entry.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

/** Finds every `HttpRouter.add(METHOD, path, ...)` call, with its full call text. */
function extractRegisteredRoutes(): ReadonlyArray<RegisteredRoute> {
  const routes: Array<RegisteredRoute> = [];
  const callStart = /HttpRouter\.add\(/g;
  const methodAndPath = /^\(\s*\n?\s*(["'][A-Z*]+["'])\s*,\s*\n?\s*([^\n,]+?)\s*,/;
  for (const file of listSourceFiles(SRC_ROOT)) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(callStart)) {
      const start = match.index + "HttpRouter.add".length;
      let depth = 0;
      let i = start;
      for (; i < text.length; i++) {
        if (text[i] === "(") depth++;
        else if (text[i] === ")") {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
      }
      const callText = text.slice(start, i);
      const head = methodAndPath.exec(callText);
      if (!head) continue;
      routes.push({
        method: head[1]!,
        path: head[2]!.trim(),
        file: file.slice(SRC_ROOT.length + 1),
        callText,
      });
    }
  }
  return routes;
}

/**
 * Routes genuinely reachable with no session at all, reviewed by hand
 * (22.12, one-server merge security pass) with why that's safe:
 *
 * - "no-sensitive-data": returns nothing a stranger couldn't already infer
 *   (health, version, a fixed boolean).
 * - "public-static": serves this computer's own UI/asset bundle; path
 *   traversal is checked in the handler itself.
 * - "possession-token": gated by an unguessable token issued over an
 *   authenticated channel (WS event, owner-minted share link); a stranger
 *   without that exact token gets 401/404.
 * - "bootstrap": gated by the desktop's own single-use bootstrap secret,
 *   handed to the real client over its bootstrap fd, never the network.
 * - "origin-no-secret": gated by an Origin allowlist (readAllowedRequestOrigin);
 *   returns no credential until a separate, owner-authenticated call approves it.
 * - "root-loopback": gated by loopback-only + uid 0, refused even for the
 *   daemon's own user.
 * - "method-not-allowed-stub": fixed text for the wrong HTTP verb on an
 *   endpoint that is itself gated; carries no data.
 * - "console-ticket": the body is a one-time ticket and nothing else in it is
 *   read; what to do comes from the console, over this computer's own token.
 *   The answer goes to the console too: the caller gets an empty 204 or 404.
 * - "bot-pass": only this computer itself may call (loopback, past no proxy),
 *   with the random pass of one bot's task, kept here as a hash for 6 hours;
 *   the person's switch is read anew before every command. Signed off by the
 *   owner on 2026-12-24.
 */
const REVIEWED_PUBLIC_ROUTES: ReadonlyArray<{
  readonly method: string;
  readonly path: string;
  readonly reason: string;
}> = [
  { method: '"POST"', path: '"/api/auth/bootstrap"', reason: "bootstrap" },
  { method: '"POST"', path: '"/api/auth/bootstrap/bearer"', reason: "bootstrap" },
  { method: '"POST"', path: '"/api/auth/link-request"', reason: "origin-no-secret" },
  { method: '"GET"', path: '"/api/auth/link-request/:requestId"', reason: "origin-no-secret" },
  { method: '"POST"', path: "LOCAL_PAIRING_PATH", reason: "root-loopback" },
  { method: '"GET"', path: '"/.well-known/t3/environment"', reason: "no-sensitive-data" },
  { method: '"GET"', path: '"/api/health"', reason: "no-sensitive-data" },
  { method: '"POST"', path: "BROWSER_BRIDGE_COMMAND_RESULT_PATH", reason: "possession-token" },
  { method: '"POST"', path: "SECRET_RESULT_PATH", reason: "possession-token" },
  { method: '"GET"', path: "`${OFFICE_ENGINE_ROUTE_PREFIX}/*`", reason: "public-static" },
  { method: '"GET"', path: '"*"', reason: "public-static" },
  { method: '"GET"', path: "`${PREVIEW_SITE_ROUTE_PREFIX}/*`", reason: "possession-token" },
  { method: '"GET"', path: "`${FILES_SHARE_ROUTE_PREFIX}/*`", reason: "possession-token" },
  { method: '"POST"', path: "`${FILES_SHARE_ROUTE_PREFIX}/*`", reason: "possession-token" },
  { method: '"GET"', path: '"/api/manager/mcp"', reason: "method-not-allowed-stub" },
  { method: '"DELETE"', path: '"/api/manager/mcp"', reason: "method-not-allowed-stub" },
  { method: '"POST"', path: "COMPUTER_TICKET_PATH", reason: "console-ticket" },
  { method: '"POST"', path: "BOT_HANDS_PATH", reason: "bot-pass" },
  { method: '"GET"', path: "BOT_HANDS_FILE_PATH", reason: "bot-pass" },
  { method: '"PUT"', path: "BOT_HANDS_FILE_PATH", reason: "bot-pass" },
  {
    method: '"GET"',
    path: "`${PLUGIN_PANEL_ROUTE_PREFIX}/:pluginId/panel/*`",
    reason: "possession-token",
  },
  { method: '"GET"', path: "UNO_WORK_MCP_PATH", reason: "method-not-allowed-stub" },
  { method: '"GET"', path: "WARM_STATUS_PATH", reason: "no-sensitive-data" },
  { method: '"DELETE"', path: "UNO_WORK_MCP_PATH", reason: "method-not-allowed-stub" },
  { method: '"POST"', path: "UNO_WORK_APPROVAL_RESULT_PATH", reason: "possession-token" },
];

/**
 * Routes that DO require a session/token, but whose gate call lives in a
 * shared wrapper defined earlier in the same file (`route(...)`,
 * `outsideRoute(...)`, `notImplementedForPhone`, `ownerConfirmed`,
 * `authorizeLocalBridgeRequest` + `requireBridgeThread`) rather than inside
 * the `HttpRouter.add(...)` call's own text — so the per-call text scan
 * below can't see it. Reviewed 22.12; each `gate` names the real check.
 */
const REVIEWED_INDIRECTLY_GATED: ReadonlyArray<{
  readonly method: string;
  readonly path: string;
  readonly gate: string;
}> = [
  {
    method: '"POST"',
    path: "AGENT_THREADS_PATH",
    gate: "authorizeLocalBridgeRequest+requireBridgeThread",
  },
  {
    method: '"GET"',
    path: "AGENT_THREADS_PATH",
    gate: "authorizeLocalBridgeRequest+requireBridgeThread",
  },
  {
    method: '"GET"',
    path: "`${AGENT_THREADS_PATH}/:threadId`",
    gate: "authorizeLocalBridgeRequest+requireBridgeThread",
  },
  {
    method: '"POST"',
    path: "`${AGENT_THREADS_PATH}/:threadId/messages`",
    gate: "authorizeLocalBridgeRequest+requireBridgeThread",
  },
  {
    method: '"POST"',
    path: "`${AGENT_THREADS_PATH}/:threadId/release`",
    gate: "authorizeLocalBridgeRequest+requireBridgeThread",
  },
  {
    method: '"POST"',
    path: "`${AGENT_THREADS_PATH}/:threadId/call-person`",
    gate: "authorizeLocalBridgeRequest+requireBridgeThread",
  },
  {
    method: '"POST"',
    path: "`${AGENT_THREADS_PATH}/:threadId/person-not-needed`",
    gate: "authorizeLocalBridgeRequest+requireBridgeThread",
  },
  {
    method: '"GET"',
    path: '"/api/manager/automations"',
    gate: "route() -> authenticateOwnerSession",
  },
  {
    method: '"POST"',
    path: '"/api/manager/automations"',
    gate: "route() -> authenticateOwnerSession",
  },
  {
    method: '"GET"',
    path: '"/api/manager/automations/github/repos"',
    gate: "route() -> authenticateOwnerSession",
  },
  {
    method: '"PATCH"',
    path: '"/api/manager/automations/:id"',
    gate: "route() -> authenticateOwnerSession",
  },
  {
    method: '"DELETE"',
    path: '"/api/manager/automations/:id"',
    gate: "route() -> authenticateOwnerSession",
  },
  {
    method: '"POST"',
    path: '"/api/manager/automations/:id/run"',
    gate: "route() -> authenticateOwnerSession",
  },
  {
    method: '"GET"',
    path: '"/api/manager/automations/:id/runs"',
    gate: "route() -> authenticateOwnerSession",
  },
  {
    method: '"GET"',
    path: '"/api/manager/automations/:id/hook"',
    gate: "route() -> authenticateOwnerSession",
  },
  {
    method: '"POST"',
    path: '"/api/manager/automations/:id/hook/rotate"',
    gate: "route() -> authenticateOwnerSession",
  },
  {
    method: '"GET"',
    path: '"/api/manager/threads/:id/outside-text"',
    gate: "outsideRoute() -> authenticateOwnerSession",
  },
  {
    method: '"POST"',
    path: '"/api/manager/threads/:id/trust-outside"',
    gate: "outsideRoute() -> authenticateOwnerSession",
  },
  {
    method: '"GET"',
    path: '"/api/orchestration/threads/:threadId/bounded"',
    gate: "notImplementedForPhone -> requireAuthenticatedSession",
  },
  {
    method: '"GET"',
    path: '"/api/orchestration/threads/:threadId/history"',
    gate: "notImplementedForPhone -> requireAuthenticatedSession",
  },
];

/** Same bracket-matched call text, so the test's own logic matches `extractRegisteredRoutes`. */
function hasLocalGateCall(callText: string): boolean {
  return GATE_IDENTIFIER_RE.test(callText);
}

function keyOf(route: { readonly method: string; readonly path: string }): string {
  return `${route.method} ${route.path}`;
}

describe("a stranger came: every HTTP route is gated or reviewed public", () => {
  it("has no route that is neither locally gated nor on the reviewed list", () => {
    const routes = extractRegisteredRoutes();
    expect(routes.length).toBeGreaterThan(100); // sanity: the scan itself still works

    const reviewedPublic = new Map(REVIEWED_PUBLIC_ROUTES.map((r) => [keyOf(r), r.reason]));
    const reviewedIndirect = new Map(REVIEWED_INDIRECTLY_GATED.map((r) => [keyOf(r), r.gate]));

    const unreviewedAndUngated = routes.filter(
      (route) =>
        !hasLocalGateCall(route.callText) &&
        !reviewedPublic.has(keyOf(route)) &&
        !reviewedIndirect.has(keyOf(route)),
    );

    expect(unreviewedAndUngated.map((r) => `${r.method} ${r.path} (${r.file})`)).toEqual([]);
  });

  it("keeps the reviewed lists free of entries that no longer exist or are now locally gated", () => {
    const routes = extractRegisteredRoutes();
    const liveKeys = new Set(routes.map(keyOf));
    const liveGated = new Map(routes.map((r) => [keyOf(r), hasLocalGateCall(r.callText)]));

    const stalePublic = REVIEWED_PUBLIC_ROUTES.filter(
      (r) => !liveKeys.has(keyOf(r)) || liveGated.get(keyOf(r)) === true,
    );
    const staleIndirect = REVIEWED_INDIRECTLY_GATED.filter(
      (r) => !liveKeys.has(keyOf(r)) || liveGated.get(keyOf(r)) === true,
    );

    expect(stalePublic.map((r) => keyOf(r))).toEqual([]);
    expect(staleIndirect.map((r) => keyOf(r))).toEqual([]);
  });

  it("every registered route appears exactly once", () => {
    const routes = extractRegisteredRoutes();
    const counts = new Map<string, number>();
    for (const route of routes) {
      counts.set(keyOf(route), (counts.get(keyOf(route)) ?? 0) + 1);
    }
    const duplicates = [...counts.entries()].filter(([, n]) => n > 1);
    expect(duplicates).toEqual([]);
  });
});
