/**
 * Screen description and multimodal perception RPC handlers (Uno Work 2.0).
 * Kept in their own RpcGroup/Layer (see WsUnoVisionRpcGroup) so WsMainRpcGroup
 * stays below TypeScript's type-instantiation recursion limit.
 */
import { WS_METHODS, WsUnoVisionRpcGroup } from "@t3tools/contracts";

import { observeRpcEffect } from "./observability/RpcInstrumentation.ts";
import { perceiveUnoMultimodal } from "./unoPerceive.ts";
import { describeUnoScreen } from "./unoScreenDescribe.ts";

const attributes = { "rpc.aggregate": "uno" };

export const UnoVisionRpcLayer = WsUnoVisionRpcGroup.toLayer(
  WsUnoVisionRpcGroup.of({
    [WS_METHODS.unoDescribeScreen]: (input) =>
      observeRpcEffect(WS_METHODS.unoDescribeScreen, describeUnoScreen(input), attributes),
    [WS_METHODS.unoPerceiveMultimodal]: (input) =>
      observeRpcEffect(WS_METHODS.unoPerceiveMultimodal, perceiveUnoMultimodal(input), attributes),
  }),
);
