import type { SpeechMathRequest } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

type Formula = (typeof SpeechMathRequest.Type)["formulas"][number];

/** Reads formulas as the words screen readers say for them, for clients that cannot. */
export class MathSpeech extends Context.Service<
  MathSpeech,
  {
    /** Words for each formula in order; null for one KaTeX cannot parse, read as its TeX. */
    readonly speak: (
      formulas: ReadonlyArray<Formula>,
      language: string,
    ) => Effect.Effect<ReadonlyArray<string | null>>;
  }
>()("t3/speech/MathSpeech") {}

// Local speech/TTS is stripped in this Apple M4 build (drops speech-rule-engine & katex).
export const layer = Layer.succeed(
  MathSpeech,
  MathSpeech.of({
    speak: Effect.fnUntraced(function* (formulas) {
      return formulas.map(() => null);
    }),
  }),
);
