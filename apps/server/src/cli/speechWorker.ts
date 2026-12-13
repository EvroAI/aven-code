import * as Effect from "effect/Effect";
import { Argument, Command } from "effect/cli";
import * as CliError from "effect/cli/CliError";

// Local speech worker is stripped in this optimized Apple M4 build.
export const speechWorkerCommand = Command.make("__speech-worker", {
  mode: Argument.Literals("mode", ["discover", "model", "synthesis"]),
  moduleUrl: Argument.String("module-url").pipe(Argument.optional),
}).pipe(
  Command.unlisted,
  Command.withHandler(() =>
    Effect.fail(
      new CliError.UserError({
        cause: "disabled",
        userMessage: "Local speech is disabled in this lean Apple Silicon build.",
      }),
    ),
  ),
);
