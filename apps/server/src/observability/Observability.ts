import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as References from "effect/References";
import * as Tracer from "effect/Tracer";
import * as Statement from "effect/sql/Statement";

import * as ServerLogger from "../serverLogger.ts";
import * as BrowserTraceCollector from "./BrowserTraceCollector.ts";

// Telemetry, OTLP export, continuous trace NDJSON writes, and per-span HeapAttribution
// (which ran v8.getHeapStatistics() twice per Effect span + a 1s timer) are stripped in this lean build.
export const layer = Layer.mergeAll(
  ServerLogger.layer,
  Layer.succeed(Tracer.MinimumTraceLevel, "None"),
  Layer.succeed(References.TracerTimingEnabled, false),
  Layer.succeed(Statement.SpanPropagationEnabled, false),
  Layer.succeed(
    BrowserTraceCollector.BrowserTraceCollector,
    BrowserTraceCollector.BrowserTraceCollector.of({
      record: Effect.fnUntraced(function* () {}),
    }),
  ),
);
