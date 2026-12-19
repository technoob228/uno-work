/**
 * The web socket's live voice dictation streaming methods. Their own group and
 * layer (see WsTranscriptionStreamRpcGroup): ws.ts serves them next to the main
 * group.
 */
import { WS_METHODS, WsTranscriptionStreamRpcGroup } from "@t3tools/contracts";
import { Effect } from "effect";

import { observeRpcEffect, observeRpcStream } from "./observability/RpcInstrumentation.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import {
  sendUnoAudioChunk,
  stopUnoAudioStream,
  streamUnoAudioWithSettings,
} from "./unoTranscriptionStream.ts";

const attributes = { "rpc.aggregate": "uno" };

export const TranscriptionStreamRpcLayer = WsTranscriptionStreamRpcGroup.toLayer(
  Effect.gen(function* () {
    const serverSettings = yield* ServerSettingsService;
    return WsTranscriptionStreamRpcGroup.of({
      [WS_METHODS.unoTranscribeStreamSession]: (input) =>
        observeRpcStream(
          WS_METHODS.unoTranscribeStreamSession,
          streamUnoAudioWithSettings(serverSettings, input),
          attributes,
        ),
      [WS_METHODS.unoTranscribeStreamAudio]: (input) =>
        observeRpcEffect(WS_METHODS.unoTranscribeStreamAudio, sendUnoAudioChunk(input), attributes),
      [WS_METHODS.unoTranscribeStreamStop]: (input) =>
        observeRpcEffect(WS_METHODS.unoTranscribeStreamStop, stopUnoAudioStream(input), attributes),
    });
  }),
);
