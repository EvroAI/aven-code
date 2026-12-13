import { useAtomValue } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName,
} from "@t3tools/client-runtime/state/provider-instance-display";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { environmentIdsKey, refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { formatResetsIn, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import {
  AlertCircleIcon,
  ChartNoAxesColumnIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
} from "lucide-react";
import { memo, useEffect, useEffectEvent, useRef, useState } from "react";

import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { usePrimarySettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { UsageAccessDialog, type UsageAccessPrompt } from "../usage/UsageAccessDialog";
import { barColor } from "../usage/UsageLimits";
import { readUsagePagePreferences, saveUsagePagePreferences } from "../usage/usagePagePreferences";

const EXPANDED_STORAGE_KEY = "t3code:sidebar-quotas-expanded:v1";

interface QuotaProviderEntry {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly provider: ServerProvider;
  readonly displayName: string;
  readonly accentColor: string | null;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function compactWindowLabel(window: ServerProviderUsageWindow): string {
  const trimmed = window.label.trim();
  if (trimmed === "Session (5h)" || trimmed === "5-hour" || trimmed === "5h") return "5h";
  if (trimmed === "Weekly (7d)" || trimmed === "7-day" || trimmed === "7d") return "7d";
  if (trimmed.startsWith("Gemini Models · ")) {
    const suffix = trimmed.slice("Gemini Models · ".length);
    return `Gemini · ${suffix === "5-hour" ? "5h" : suffix === "Weekly" ? "7d" : suffix}`;
  }
  if (trimmed.startsWith("Claude and GPT models · ")) {
    const suffix = trimmed.slice("Claude and GPT models · ".length);
    return `Claude/GPT · ${suffix === "5-hour" ? "5h" : suffix === "Weekly" ? "7d" : suffix}`;
  }
  return trimmed;
}

function WindowMeterRow({
  window,
  accentColor,
  now,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly accentColor: string;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const used = clampPercent(window.usedPercent);
  const left = remainingPercent(window);
  const resetShort = formatResetsIn(window, now, m, "refill");
  const resetFull = formatResetsIn(window, now, m, "full");
  const resetsAt = window.resetsAt
    ? formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)
    : null;
  const severity = used >= 90 ? "error" : used >= 75 ? "warning" : "normal";

  return (
    <SharedTooltipTrigger
      render={
        <div
          role="meter"
          aria-label={gt`${{ label: window.label }}: ${{ used }}% used`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={used}
          className="flex flex-col gap-1 py-0.5"
        />
      }
      label={
        <div className="flex flex-col gap-0.5">
          <span className="font-medium text-foreground">
            {gt`${{ label: window.label }}: ${{ used }}% used · ${{ left }}% left`}
          </span>
          {resetsAt ? (
            <span className="text-muted-foreground">
              {resetFull
                ? gt`Resets ${{ resetsAt }} · ${{ resetFull }}`
                : gt`Resets ${{ resetsAt }}`}
            </span>
          ) : null}
        </div>
      }
      align="start"
    >
      <div className="flex items-center justify-between gap-2 text-2xs leading-tight">
        <span className="min-w-0 truncate text-muted-foreground">{compactWindowLabel(window)}</span>
        <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
          {resetShort ? (
            <span className="text-3xs text-muted-foreground/80">{resetShort}</span>
          ) : null}
          <span
            className={cn(
              "font-medium",
              severity === "error"
                ? "text-destructive"
                : severity === "warning"
                  ? "text-warning-foreground"
                  : "text-foreground/90",
            )}
          >
            {used}%
          </span>
        </span>
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-muted-foreground/20">
        {used > 0 ? (
          <div
            className={cn(
              "h-full rounded-full",
              severity === "error"
                ? "bg-destructive"
                : severity === "warning"
                  ? "bg-warning"
                  : undefined,
            )}
            style={{
              width: `max(${used}%, 3px)`,
              ...(severity === "normal" ? { backgroundColor: accentColor } : {}),
            }}
          />
        ) : null}
      </div>
    </SharedTooltipTrigger>
  );
}

function AccessPromptRow({
  entry,
  onAllow,
}: {
  readonly entry: QuotaProviderEntry;
  readonly onAllow: (prompt: UsageAccessPrompt) => void;
}) {
  const gt = useGT();
  const canManage = useEnvironmentScope(entry.environmentId, AuthProvidersManageScope);
  return (
    <div className="flex items-center justify-between gap-2 py-0.5">
      <span className="truncate text-2xs text-muted-foreground">
        {gt`Allow usage access`}
      </span>
      {canManage ? (
        <Button
          size="micro"
          variant="outline"
          onClick={() =>
            onAllow({
              environmentId: entry.environmentId,
              environmentLabel: entry.environmentLabel,
              instanceId: entry.provider.instanceId,
              driver: entry.provider.driver,
            })
          }
        >
          {gt({ context: "allow reading an agent's usage limits" })`Set up`}
        </Button>
      ) : null}
    </div>
  );
}

export const SidebarQuotasWidget = memo(function SidebarQuotasWidget() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [hiddenEntries] = useHiddenNavigationEntries();
  const [expanded, setExpanded] = useLocalStorage(EXPANDED_STORAGE_KEY, true, Schema.Boolean);
  const autoSwitchAccountOnLimit = usePrimarySettings(
    (settings) => settings.autoSwitchAccountOnLimit,
  );
  const updateSettings = useUpdatePrimarySettings();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [accessPrompt, setAccessPrompt] = useState<UsageAccessPrompt | null>(null);
  const refreshingRef = useRef(false);

  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);

  const connectedEnvironmentIds = [...presentations]
    .filter(
      ([, presentation]) =>
        presentation.connection.phase === "connected" && presentation.serverConfig !== null,
    )
    .map(([environmentId]) => environmentId);
  const connectedKey = environmentIdsKey(connectedEnvironmentIds);

  const fetchLimits = (automatic: boolean) =>
    settlePromise(() =>
      Promise.all(
        connectedEnvironmentIds.map((environmentId) =>
          refreshUsageLimits(
            environmentId,
            () =>
              refreshProviders({
                environmentId,
                input: { limitsOnly: true, fresh: !automatic },
              }),
            automatic,
          ),
        ),
      ),
    );

  const handleManualRefresh = async () => {
    if (connectedEnvironmentIds.length === 0 || refreshingRef.current) return;
    refreshingRef.current = true;
    setIsRefreshing(true);
    try {
      const result = await fetchLimits(false);
      if (!AsyncResult.isSuccess(result)) {
        toastManager.add({
          type: "error",
          title: gt`Could not refresh quotas`,
        });
      }
    } finally {
      refreshingRef.current = false;
      setIsRefreshing(false);
    }
  };

  const autoRefresh = useEffectEvent(() => {
    if (connectedEnvironmentIds.length === 0) return;
    void fetchLimits(true);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches fresh provider quota limits once per connected environment set
  useEffect(() => {
    if (!hiddenEntries.includes("usage") && connectedKey) {
      autoRefresh();
    }
  }, [connectedKey, hiddenEntries]);

  if (hiddenEntries.includes("usage") || connectedEnvironmentIds.length === 0) {
    return null;
  }

  const multiEnvironment = connectedEnvironmentIds.length > 1;
  const entries: QuotaProviderEntry[] = [];
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected" || presentation.serverConfig === null) {
      continue;
    }
    const environmentLabel = presentation.entry.target.label;
    for (const provider of presentation.serverConfig.providers) {
      if (!provider.enabled) continue;
      const limits = provider.usageLimits;
      // Skip accounts that explicitly have no subscription limits (e.g. pure API-key mode).
      if (
        limits?.unavailable?.reason === "unsupported" &&
        !limits.unavailable.message &&
        limits.windows.length === 0 &&
        !limits.needsUsageAccess
      ) {
        continue;
      }
      entries.push({
        key: `${environmentId}:${provider.instanceId}`,
        environmentId,
        environmentLabel,
        provider,
        displayName: resolveProviderInstanceDisplayName(provider),
        accentColor: normalizeProviderAccentColor(provider.accentColor) ?? null,
      });
    }
  }

  if (entries.length === 0) return null;

  const hasCriticalQuota = entries.some((entry) =>
    entry.provider.usageLimits?.windows.some((window) => clampPercent(window.usedPercent) >= 90),
  );
  const hasMultipleAccountsForSameDriver = (() => {
    const counts = new Map<string, number>();
    for (const entry of entries) {
      const next = (counts.get(entry.provider.driver) ?? 0) + 1;
      if (next >= 2) return true;
      counts.set(entry.provider.driver, next);
    }
    return false;
  })();

  const openUsageLimits = () => {
    saveUsagePagePreferences({ ...readUsagePagePreferences(), metric: "limits" });
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/usage" });
  };

  const openAddAccount = () => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/settings/providers" });
  };

  return (
    <>
      <section
        aria-label={gt`Quotas`}
        className="mx-(--sidebar-row-content-inset) flex flex-col gap-1.5 rounded-lg border border-border/50 bg-background/40 px-2.5 py-2"
      >
        <div className="flex items-center justify-between gap-1">
          <button
            type="button"
            onClick={() => setExpanded((current) => !current)}
            aria-expanded={expanded}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-sm text-left text-xs font-medium text-foreground/90 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {expanded ? (
              <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            ) : (
              <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <span className="truncate">{gt`Quotas`}</span>
            {hasCriticalQuota ? (
              <span
                className="size-1.5 shrink-0 rounded-full bg-destructive"
                aria-label={gt`Quota nearly exhausted`}
              />
            ) : null}
          </button>
          <div className="flex shrink-0 items-center gap-0.5">
            {hasMultipleAccountsForSameDriver ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    size="micro"
                    variant={autoSwitchAccountOnLimit ? "outline" : "ghost-muted"}
                    aria-pressed={autoSwitchAccountOnLimit}
                    aria-label={
                      autoSwitchAccountOnLimit
                        ? gt`Auto-switch enabled (click for manual only)`
                        : gt`Manual mode (click to enable auto-switch at 100%)`
                    }
                    onClick={() =>
                      void updateSettings({
                        autoSwitchAccountOnLimit: !autoSwitchAccountOnLimit,
                      })
                    }
                  />
                }
                label={
                  autoSwitchAccountOnLimit
                    ? gt`Auto-switch at 100% (click for manual only)`
                    : gt`Manual mode (click to enable auto-switch at 100%)`
                }
              >
                <span>{autoSwitchAccountOnLimit ? gt`Auto` : gt`Manual`}</span>
              </SharedTooltipTrigger>
            ) : null}
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={gt`Add account`}
                  onClick={openAddAccount}
                />
              }
              label={gt`Add account`}
            >
              <PlusIcon className="size-3" aria-hidden />
            </SharedTooltipTrigger>
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={gt`Refresh quotas`}
                  aria-busy={isRefreshing}
                  disabled={isRefreshing}
                  onClick={() => void handleManualRefresh()}
                />
              }
              label={gt`Refresh quotas`}
            >
              <RefreshIcon size="xs" refreshing={isRefreshing} />
            </SharedTooltipTrigger>
            <SharedTooltipTrigger
              render={
                <Button
                  size="micro"
                  variant="ghost-muted"
                  aria-label={gt`Open usage details`}
                  onClick={openUsageLimits}
                />
              }
              label={gt`Open usage details`}
            >
              <span>{gt`Details`}</span>
              <ChartNoAxesColumnIcon className="size-3" aria-hidden />
            </SharedTooltipTrigger>
          </div>
        </div>

        {expanded ? (
          <div className="flex max-h-56 flex-col gap-2.5 overflow-y-auto pr-0.5">
            {entries.map((entry) => {
              const limits = entry.provider.usageLimits;
              const windows = limits?.windows ?? [];
              const color = entry.accentColor ?? barColor(entry.provider.driver);
              const notice = limits ? limitsNotice(limits, m) : null;

              return (
                <div key={entry.key} className="flex flex-col gap-1">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <ProviderInstanceIcon
                      driverKind={entry.provider.driver}
                      displayName={entry.displayName}
                      accentColor={entry.provider.accentColor}
                      showBadge={Boolean(entry.accentColor)}
                      badgeContent="none"
                      size="compact"
                      indicatorBackground="var(--sidebar)"
                      className="size-4 shrink-0"
                      iconClassName="size-3.5"
                    />
                    <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground/90">
                      {multiEnvironment
                        ? `${entry.displayName} · ${entry.environmentLabel}`
                        : entry.displayName}
                    </span>
                  </div>

                  {limits?.needsUsageAccess ? (
                    <AccessPromptRow entry={entry} onAllow={setAccessPrompt} />
                  ) : windows.length > 0 ? (
                    <div className="flex flex-col gap-1 pl-0.5">
                      {windows.map((window) => (
                        <WindowMeterRow
                          key={window.id}
                          window={window}
                          accentColor={color}
                          now={now}
                        />
                      ))}
                    </div>
                  ) : limits?.unavailable?.reason === "unsupported" && limits.unavailable.message ? (
                    <div className="flex items-center justify-between gap-1.5 pl-0.5 text-2xs text-muted-foreground">
                      <span className="flex min-w-0 items-center gap-1 truncate text-warning-foreground">
                        <AlertCircleIcon className="size-3 shrink-0" aria-hidden />
                        <span className="truncate">{notice ?? limits.unavailable.message}</span>
                      </span>
                      <Button size="micro" variant="outline" onClick={openAddAccount}>
                        {gt`Sign in`}
                      </Button>
                    </div>
                  ) : limits?.unavailable?.reason === "probeFailed" ? (
                    <div className="flex items-center justify-between gap-1.5 pl-0.5 text-2xs text-muted-foreground">
                      <span className="flex min-w-0 items-center gap-1 truncate text-warning-foreground">
                        <AlertCircleIcon className="size-3 shrink-0" aria-hidden />
                        <span className="truncate">{notice ?? gt`Could not read limits`}</span>
                      </span>
                      <Button
                        size="micro"
                        variant="ghost-muted"
                        disabled={isRefreshing}
                        onClick={() => void handleManualRefresh()}
                      >
                        {gt`Retry`}
                      </Button>
                    </div>
                  ) : (
                    <span className="pl-0.5 text-2xs text-muted-foreground">
                      {isRefreshing ? gt`Refreshing…` : gt`Checking quotas…`}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ) : null}
      </section>

      {accessPrompt ? (
        <UsageAccessDialog
          prompts={[accessPrompt]}
          onOpenChange={(open) => {
            if (!open) setAccessPrompt(null);
          }}
        />
      ) : null}
    </>
  );
});
