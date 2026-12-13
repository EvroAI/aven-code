// Desktop CSP forbids the JavaScript evaluation used by heic-to/next.
import decoderUrl from "heic-to/csp?url";

export const heicDecoderAssetUrl = decoderUrl;

// Workers receive heicDecoderAssetUrl via postMessage so Rollup only emits one 2.86 MB copy.
export function loadHeicDecoder(url: string = decoderUrl): Promise<typeof import("heic-to/csp")> {
  return import(/* @vite-ignore */ url);
}
