import { ignoreClosedOutput, watchDesktopParent } from "./desktopParentWatch.ts";
import { installNetworkErrorGuard } from "./networkErrorGuard.ts";
import { guardNodeStatsPrototype } from "./nodeStatsGuard.ts";
import { maybeSimulateE2ECrashOnce } from "./e2eCrashOnce.ts";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Command } from "effect/unstable/cli";

import { NetService } from "@t3tools/shared/Net";
import { cli } from "./cli.ts";
import packageJson from "../package.json" with { type: "json" };

if (!maybeSimulateE2ECrashOnce()) {
  // Before anything can format an error that holds an fs.Stats (see the module).
  guardNodeStatsPrototype();
  // A connection that drops with nobody listening (after sleep, a Wi-Fi switch)
  // is logged, not fatal; real bugs still crash (see the module).
  installNetworkErrorGuard();
  // The desktop is gone: its closed output is not an error, and this server stops
  // too instead of living on next to the next one (see the module).
  ignoreClosedOutput();
  watchDesktopParent();

  const CliRuntimeLayer = Layer.mergeAll(NodeServices.layer, NetService.layer);

  Command.run(cli, { version: packageJson.version }).pipe(
    Effect.scoped,
    Effect.provide(CliRuntimeLayer),
    NodeRuntime.runMain,
  );
}
