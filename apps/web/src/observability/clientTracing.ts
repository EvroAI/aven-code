// Renderer OTLP tracing (1 Hz POST /api/observability/v1/traces) is stripped in this lean Apple M4 build.
export function configureClientTracing(): Promise<void> {
  return Promise.resolve();
}
