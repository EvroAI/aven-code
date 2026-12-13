import type { DesktopAppleSpeechResult } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class AppleSpeech extends Context.Service<
  AppleSpeech,
  {
    readonly supportedLocales: Effect.Effect<readonly string[]>;
    readonly prepare: (locale: string) => Effect.Effect<DesktopAppleSpeechResult>;
    readonly transcribe: (
      locale: string,
      pcm: Uint8Array,
    ) => Effect.Effect<DesktopAppleSpeechResult>;
  }
>()("@t3tools/desktop/speech/AppleSpeech") {}

const unavailable: DesktopAppleSpeechResult = { ok: false, code: "unavailable" };

// Local speech/dictation is stripped in this optimized Apple M4 build.
export const layer = Layer.succeed(
  AppleSpeech,
  AppleSpeech.of({
    supportedLocales: Effect.succeed([]),
    prepare: Effect.fnUntraced(function* () {
      return unavailable;
    }),
    transcribe: Effect.fnUntraced(function* () {
      return unavailable;
    }),
  }),
);
