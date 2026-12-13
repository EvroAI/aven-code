import { getDocument, GlobalWorkerOptions, PDFWorker } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import openjpegWasmUrl from "pdfjs-dist/wasm/openjpeg.wasm?url";

GlobalWorkerOptions.workerSrc = workerUrl;

const standardFonts = import.meta.glob<string>(
  "../../../node_modules/pdfjs-dist/standard_fonts/*",
  { query: "?url", import: "default", eager: true },
);
const cMaps = import.meta.glob<string>("../../../node_modules/pdfjs-dist/cmaps/*.bcmap", {
  query: "?url",
  import: "default",
  eager: true,
});
// Exclude *_nowasm_fallback.js since Electron/Chromium always supports WebAssembly.
const wasm = import.meta.glob<string>(
  [
    "../../../node_modules/pdfjs-dist/wasm/*.{wasm,js}",
    "!../../../node_modules/pdfjs-dist/wasm/*_nowasm_fallback.js",
  ],
  {
    query: "?url",
    import: "default",
    eager: true,
  },
);
export class BinaryDataFactory {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const assets = kind === "cMapUrl" ? cMaps : kind === "wasmUrl" ? wasm : standardFonts;
    const directory = kind === "cMapUrl" ? "cmaps" : kind === "wasmUrl" ? "wasm" : "standard_fonts";
    const url = assets[`../../../node_modules/pdfjs-dist/${directory}/${filename}`];
    if (!url) throw new Error(`Unsupported PDF ${directory} asset.`);
    const response = await fetch(url);
    if (!response.ok || response.headers.get("content-type")?.startsWith("text/html"))
      throw new Error(`PDF ${directory} asset unavailable.`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

// Without a shared worker, pdf.js starts a worker and recompiles its 1.3 MB script for every document.
// Evict the shared worker after 60s of inactivity so closed PDFs do not retain worker RAM forever.
const PDF_WORKER_IDLE_TTL_MS = 60_000;
let worker: PDFWorker | undefined;
let workerIdleTimer: ReturnType<typeof setTimeout> | undefined;

function schedulePdfWorkerIdleCleanup() {
  if (workerIdleTimer !== undefined) clearTimeout(workerIdleTimer);
  workerIdleTimer = setTimeout(() => {
    workerIdleTimer = undefined;
    if (!worker) return;
    const stale = worker;
    worker = undefined;
    try {
      stale.destroy();
    } catch {
      // Ignore worker teardown errors during idle eviction.
    }
  }, PDF_WORKER_IDLE_TTL_MS);
}

export function openPdf(bytes: ArrayBuffer) {
  if (workerIdleTimer !== undefined) {
    clearTimeout(workerIdleTimer);
    workerIdleTimer = undefined;
  }
  worker ??= new PDFWorker();
  const loadingTask = getDocument({
    worker,
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    useWorkerFetch: false,
    BinaryDataFactory,
    // PDF.js imports JavaScript decoders directly, bypassing BinaryDataFactory.
    wasmUrl: new URL(".", new URL(openjpegWasmUrl, window.location.href)).href,
    canvasMaxAreaInBytes: 32 * 1024 * 1024,
    useWasm: true,
  });
  void loadingTask.promise.finally(schedulePdfWorkerIdleCleanup);
  return loadingTask;
}
