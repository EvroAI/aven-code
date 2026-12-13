import type { SpeakMath } from "@t3tools/shared/read-aloud";

// Local speech/TTS math rules (speech-rule-engine + mathmaps) are stripped in this lean Apple M4 build.
export function prepareReadAloudMath(_markdown: string): Promise<SpeakMath> | undefined {
  return undefined;
}
