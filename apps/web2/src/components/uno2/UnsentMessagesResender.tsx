/**
 * Keeps messages to bots going out after the connection comes back, whatever
 * screen is open. Draws nothing; the chat itself shows "Not sent yet".
 *
 * @module components/uno2/UnsentMessagesResender
 */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import { startResendingUnsent } from "../../uno2/resendUnsentMessages";
import { samplesOnly } from "../../uno2/sampleData";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import { CREATE_BOT_CARD } from "./preparedBot.logic";

export function UnsentMessagesResender() {
  const queryClient = useQueryClient();
  useEffect(() => {
    // `?demo=1`: a real message that waits must not go to a sample bot and be crossed off.
    if (samplesOnly()) return undefined;
    return startResendingUnsent({
      readStream: (botId) => getSharedFluidBotsClient().getStream(botId, { limit: 50 }),
      post: (botId, text, sentId) =>
        getSharedFluidBotsClient().sendMessageStream(botId, {
          text,
          sent_id: sentId,
          ui_can: [CREATE_BOT_CARD],
        }),
      onLanded: (botId, stream) => queryClient.setQueryData(uno2QueryKeys.botStream(botId), stream),
      onPosted: (botId) =>
        void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botStream(botId) }),
      isOffline: () => navigator.onLine === false,
      now: () => Date.now(),
    });
  }, [queryClient]);
  return null;
}
