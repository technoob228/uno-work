/**
 * The web socket's methods about a project's keys (contracts projectSync.ts):
 * names only, a value never goes back to a window. Their own group and layer
 * (see WsProjectKeysRpcGroup): ws.ts serves them next to the main group.
 */
import { WS_METHODS, WsProjectKeysRpcGroup } from "@t3tools/contracts";
import { Effect } from "effect";

import { observeRpcEffect } from "../observability/RpcInstrumentation.ts";
import { ProjectSyncService } from "./ProjectSyncService.ts";

const attributes = { "rpc.aggregate": "projectSync" };

export const ProjectKeysRpcLayer = WsProjectKeysRpcGroup.toLayer(
  Effect.gen(function* () {
    const projectSync = yield* ProjectSyncService;
    return WsProjectKeysRpcGroup.of({
      [WS_METHODS.projectSecretsList]: ({ projectId }) =>
        observeRpcEffect(
          WS_METHODS.projectSecretsList,
          projectSync.secretsList(projectId),
          attributes,
        ),
      [WS_METHODS.projectSecretsSet]: ({ projectId, name, value }) =>
        observeRpcEffect(
          WS_METHODS.projectSecretsSet,
          projectSync.secretSet(projectId, name, value),
          attributes,
        ),
      [WS_METHODS.projectSecretsRemove]: ({ projectId, name }) =>
        observeRpcEffect(
          WS_METHODS.projectSecretsRemove,
          projectSync.secretRemove(projectId, name),
          attributes,
        ),
      [WS_METHODS.projectSecretsLook]: ({ targets }) =>
        observeRpcEffect(WS_METHODS.projectSecretsLook, projectSync.keysLook(targets), attributes),
      [WS_METHODS.projectSecretsChoose]: ({ projectId, send, keep }) =>
        observeRpcEffect(
          WS_METHODS.projectSecretsChoose,
          projectSync.keysChoose(projectId, { send, keep }),
          attributes,
        ),
      [WS_METHODS.projectSecretsForget]: ({ projectId, names }) =>
        observeRpcEffect(
          WS_METHODS.projectSecretsForget,
          projectSync.keysForget(projectId, names),
          attributes,
        ),
      [WS_METHODS.projectSecretsEnvCopy]: ({ projectId }) =>
        observeRpcEffect(
          WS_METHODS.projectSecretsEnvCopy,
          projectSync.envCopy(projectId),
          attributes,
        ),
    });
  }),
);
