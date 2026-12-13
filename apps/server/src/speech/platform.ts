// Local speech transcription/TTS is stripped in this optimized Apple M4 build.
export function isSpeechPlatformSupported(
  _platform: string,
  _architecture: string,
  _libc: "gnu" | "musl" | undefined,
): boolean {
  return false;
}
