import { assert, describe, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import {
  limitAccountFailoverCommand,
  limitRecoveryCommand,
} from "./UsageLimitRecoveryWorker.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });
});

describe("limitAccountFailoverCommand", () => {
  const antigravity = ProviderDriverKind.make("antigravity");
  const primaryId = ProviderInstanceId.make("antigravity");
  const backupId = ProviderInstanceId.make("antigravity_backup");
  const makeAccount = (
    instanceId: ProviderInstanceId,
    usedPercent: number,
  ): ServerProvider =>
    ({
      instanceId,
      driver: antigravity,
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-10-19T12:00:00.000Z",
      models: [
        {
          slug: "gemini-4-neon",
          name: "Gemini 4 Neon",
          isCustom: false,
          isDefault: true,
          capabilities: null,
        },
      ],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt: "2026-10-19T12:00:00.000Z",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini · 5h",
            usedPercent,
            resetsAt: "2026-10-19T17:00:00.000Z",
          },
        ],
      },
    }) as unknown as ServerProvider;

  const settingsStub = {
    projectSettingsOverrides: {},
    providerInstances: {
      [primaryId]: { driver: antigravity, enabled: true },
      [backupId]: { driver: antigravity, enabled: true },
    },
    autoSwitchAccountOnLimit: true,
  } as never;

  it("switches to a healthy sibling Antigravity account and keeps the same model", () => {
    const thread: ProjectionStore.ProjectionLimitRecoveryCandidate = {
      ...failedThread(60_000, -HOUR_MS),
      providerInstanceId: primaryId,
      modelSelection: {
        provider: antigravity,
        instanceId: primaryId,
        model: "gemini-4-neon",
      },
    };
    const result = limitAccountFailoverCommand({
      thread,
      providers: [makeAccount(primaryId, 100), makeAccount(backupId, 12)],
      settings: settingsStub,
      excludedInstanceIds: new Set([primaryId]),
      nowMs,
    });
    assert.isNotNull(result);
    assert.equal(result!.targetInstanceId, backupId);
    assert.equal(result!.command.type, "message.dispatch");
    if (result!.command.type === "message.dispatch") {
      assert.equal(result!.command.modelSelection?.instanceId, backupId);
      assert.equal(result!.command.modelSelection?.model, "gemini-4-neon");
    }
  });

  it("returns null when the sibling account is also exhausted or in cooldown", () => {
    const thread: ProjectionStore.ProjectionLimitRecoveryCandidate = {
      ...failedThread(60_000, -HOUR_MS),
      providerInstanceId: primaryId,
      modelSelection: {
        provider: antigravity,
        instanceId: primaryId,
        model: "gemini-4-neon",
      },
    };
    assert.isNull(
      limitAccountFailoverCommand({
        thread,
        providers: [makeAccount(primaryId, 100), makeAccount(backupId, 100)],
        settings: settingsStub,
        excludedInstanceIds: new Set([primaryId]),
        nowMs,
      }),
    );
    assert.isNull(
      limitAccountFailoverCommand({
        thread,
        providers: [makeAccount(primaryId, 100), makeAccount(backupId, 10)],
        settings: settingsStub,
        excludedInstanceIds: new Set([primaryId, backupId]),
        nowMs,
      }),
    );
  });
});
