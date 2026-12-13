import {
  CommandId,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type ServerProvider,
  type ServerSettings as ServerSettingsType,
} from "@t3tools/contracts";
import { findHealthySiblingAccount } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;
const ACCOUNT_FAILOVER_COOLDOWN_MS = 5 * 60 * 1000;
const ACCOUNT_FAILOVER_MAX_COOLDOWN_MS = 60 * 60 * 1000;
const MAX_DISPATCHED_FAILOVER_KEYS = 512;

export function limitAccountFailoverCommand(input: {
  readonly thread: ProjectionStore.ProjectionLimitRecoveryCandidate;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: ServerSettingsType;
  readonly excludedInstanceIds: ReadonlySet<string>;
  readonly nowMs: number;
}): {
  readonly command: OrchestrationV2Command;
  readonly targetInstanceId: string;
  readonly targetModel: string;
} | null {
  const { thread, providers, settings, excludedInstanceIds, nowMs } = input;
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null ||
    !thread.providerInstanceId ||
    !thread.modelSelection
  ) {
    return null;
  }
  const failedAtMs = DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt);
  if (nowMs - failedAtMs > MAX_OVERDUE_ARM_MS) return null;

  const sibling = findHealthySiblingAccount({
    currentInstanceId: thread.providerInstanceId,
    model: thread.modelSelection.model,
    providers,
    now: nowMs,
    settings,
    ...(thread.projectId !== undefined ? { projectId: thread.projectId } : {}),
    excludedInstanceIds,
  });
  if (!sibling) return null;

  const identity = `${thread.id}:${thread.latestRunId}:${sibling.provider.instanceId}`;
  return {
    targetInstanceId: sibling.provider.instanceId,
    targetModel: sibling.model,
    command: {
      type: "message.dispatch",
      commandId: CommandId.make(`limit-failover:${identity}`),
      messageId: MessageId.make(`limit-failover:${identity}`),
      threadId: thread.id,
      modelSelection: {
        ...thread.modelSelection,
        instanceId: sibling.provider.instanceId,
        model: sibling.model,
      },
      text: "Continue where you left off.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "server",
    },
  };
}

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationV2Command | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  )
    return null;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    if (!autoResume && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  if (
    !recovery.autoResume ||
    resetMs > nowMs ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
  )
    return null;
  const deliveryIdentity = `${identity}:${recovery.requestId ?? "legacy"}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const due = DueHint.make();
  // Prevents ping-pong loops when multiple sibling accounts are all rate-limited on the same thread.
  const recentThreadFailures = new Map<string, Map<string, number>>();
  const dispatchedFailovers = new Set<string>();

  const recordThreadFailure = (
    threadId: string,
    instanceId: string,
    resetAt: string | null,
    nowMs: number,
  ) => {
    let entries = recentThreadFailures.get(threadId);
    if (!entries) {
      entries = new Map();
      recentThreadFailures.set(threadId, entries);
    }
    const parsedReset = resetAt ? Date.parse(resetAt) : Number.NaN;
    const until = Number.isFinite(parsedReset)
      ? Math.min(
          Math.max(parsedReset, nowMs + ACCOUNT_FAILOVER_COOLDOWN_MS),
          nowMs + ACCOUNT_FAILOVER_MAX_COOLDOWN_MS,
        )
      : nowMs + ACCOUNT_FAILOVER_COOLDOWN_MS;
    entries.set(instanceId, until);
  };

  const activeExcludedInstances = (threadId: string, nowMs: number): ReadonlySet<string> => {
    const entries = recentThreadFailures.get(threadId);
    if (!entries) return new Set();
    const active = new Set<string>();
    for (const [instanceId, until] of entries) {
      if (until > nowMs) active.add(instanceId);
      else entries.delete(instanceId);
    }
    if (entries.size === 0) recentThreadFailures.delete(threadId);
    return active;
  };

  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const autoSwitchAccount = preferences.autoSwitchAccountOnLimit !== false;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
      autoSwitchAccount,
    });
    const providers =
      autoSwitchAccount && candidates.length > 0 && Option.isSome(providerRegistry)
        ? yield* providerRegistry.value.getProviders
        : null;
    let acted = false;
    for (const thread of candidates) {
      if (
        autoSwitchAccount &&
        providers !== null &&
        thread.latestRunId !== null &&
        thread.providerInstanceId !== undefined
      ) {
        recordThreadFailure(
          thread.id,
          thread.providerInstanceId,
          thread.usageLimitResetAt ?? null,
          nowMs,
        );
        const failoverKey = `${thread.id}:${thread.latestRunId}`;
        if (!dispatchedFailovers.has(failoverKey)) {
          const failover = limitAccountFailoverCommand({
            thread,
            providers,
            settings: preferences,
            excludedInstanceIds: activeExcludedInstances(thread.id, nowMs),
            nowMs,
          });
          if (failover !== null) {
            acted = true;
            if (dispatchedFailovers.size >= MAX_DISPATCHED_FAILOVER_KEYS) {
              dispatchedFailovers.clear();
            }
            dispatchedFailovers.add(failoverKey);
            yield* Effect.logInfo("orchestration-v2.limit-recovery.account-failover", {
              threadId: thread.id,
              fromInstanceId: thread.providerInstanceId,
              toInstanceId: failover.targetInstanceId,
              model: failover.targetModel,
            });
            yield* threads.dispatch(failover.command).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.limit-recovery.account-failover-failed", {
                  threadId: thread.id,
                  toInstanceId: failover.targetInstanceId,
                  cause,
                }),
              ),
            );
            continue;
          }
        }
      }

      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
