/**
 * A take the language hint could not hear (an English phrase after Russian takes).
 *
 * @module hooks/dictationRetry
 */
import { stripPhantomLines } from "./dictationPhantoms";

/**
 * The batch take once more without a language hint; "" when it hears nothing or fails.
 * Only after the hinted take came back empty: without a hint, "ага" and "стоп" drift
 * into other languages.
 */
export async function retryWithoutLanguageHint(
  api: {
    readonly server: {
      readonly transcribeAudio: (input: {
        readonly audioBase64: string;
        readonly mimeType: string;
        readonly fileName: string;
      }) => Promise<{ readonly text: string }>;
    };
  },
  clip: { readonly audioBase64: string; readonly mimeType: string; readonly fileName: string },
): Promise<string> {
  return api.server
    .transcribeAudio({
      audioBase64: clip.audioBase64,
      mimeType: clip.mimeType,
      fileName: clip.fileName,
    })
    .then((result) => stripPhantomLines(result.text).trim())
    .catch(() => "");
}
