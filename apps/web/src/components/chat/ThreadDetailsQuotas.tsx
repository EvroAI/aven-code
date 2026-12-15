import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ServerProviderUsageWindow } from "@t3tools/contracts";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import { formatResetsIn, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { Fragment, useEffect, useEffectEvent } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { UsageRow } from "./ThreadDetailsUsage";

/**
 * Aven Code: the quotas of every signed-in account, in place of T3 Code's single-provider
 * usage block. One line per window ("5h", "7d"); every line opens the usage page.
 */

function compactWindowLabel(window: ServerProviderUsageWindow): string {
  const trimmed = window.label.trim();
  const short = (suffix: string) =>
    suffix === "5-hour" ? "5h" : suffix === "Weekly" ? "7d" : suffix;
  if (trimmed === "Session (5h)" || trimmed === "5-hour") return "5h";
  if (trimmed === "Weekly (7d)" || trimmed === "7-day") return "7d";
  if (trimmed.startsWith("Gemini Models · "))
    // oxlint-disable-next-line t3code/no-untranslated-copy -- product names, the same in every language
    return `Gemini · ${short(trimmed.slice("Gemini Models · ".length))}`;
  if (trimmed.startsWith("Claude and GPT models · "))
    // oxlint-disable-next-line t3code/no-untranslated-copy -- product names, the same in every language
    return `Claude/GPT · ${short(trimmed.slice("Claude and GPT models · ".length))}`;
  return trimmed;
}

function usedPercent(window: ServerProviderUsageWindow): number {
  return Number.isFinite(window.usedPercent)
    ? Math.max(0, Math.min(100, Math.round(window.usedPercent)))
    : 0;
}

export function ThreadDetailsQuotas({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const presentation = useAtomValue(environmentPresentations.presentationsWithProvidersAtom).get(
    environmentId,
  );
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const providers =
    presentation?.connection.phase === "connected"
      ? (presentation.serverConfig?.providers ?? [])
      : [];
  const connected = providers.length > 0;

  const autoRefresh = useEffectEvent((id: EnvironmentId) => {
    void settlePromise(() =>
      refreshUsageLimits(
        id,
        () => refreshProviders({ environmentId: id, input: { limitsOnly: true, fresh: false } }),
        true,
      ),
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads fresh quotas (throttled) when the panel shows an environment
  useEffect(() => {
    if (connected) autoRefresh(environmentId);
  }, [connected, environmentId]);

  const accounts = providers.filter((provider) => {
    if (!provider.enabled) return false;
    const limits = provider.usageLimits;
    // Accounts without subscription limits (pure API keys) have nothing to show.
    return !(
      limits?.unavailable?.reason === "unsupported" &&
      !limits.unavailable.message &&
      limits.windows.length === 0 &&
      !limits.needsUsageAccess
    );
  });
  if (accounts.length === 0) return null;

  return (
    <ThreadDetailsSection
      headingId="thread-details-quotas-heading"
      title={gt`Quotas`}
      showHeading={false}
      data-thread-details-compact-rows
    >
      <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
        {accounts.map((provider) => {
          const displayName = resolveProviderInstanceDisplayName(provider);
          const limits = provider.usageLimits;
          const windows = limits?.windows ?? [];
          const notice = limits ? limitsNotice(limits, m) : null;
          return (
            <Fragment key={provider.instanceId}>
              <div className="col-span-3 flex h-6 min-w-0 items-center gap-1.5 px-2.5 font-medium text-foreground/90">
                <ProviderInstanceIcon
                  driverKind={provider.driver}
                  displayName={displayName}
                  accentColor={provider.accentColor}
                  showBadge={Boolean(provider.accentColor)}
                  badgeContent="none"
                  size="compact"
                  className="size-4 shrink-0"
                  iconClassName="size-3.5"
                />
                <span className="min-w-0 truncate">{displayName}</span>
              </div>
              {windows.length > 0 ? (
                windows.map((window) => {
                  const used = usedPercent(window);
                  const reset = formatResetsIn(window, now, m, "full");
                  return (
                    <UsageRow
                      key={window.id}
                      label={compactWindowLabel(window)}
                      fill={used}
                      tone={used >= 90 ? "error" : used >= 80 ? "warning" : null}
                      value={`${used}%`}
                      tooltip={
                        <span className="text-foreground">
                          {reset ? `${window.label} · ${reset}` : window.label}
                        </span>
                      }
                      opensUsage
                    />
                  );
                })
              ) : (
                <UsageRow
                  label={gt({ context: "usage limits row label" })`Limits`}
                  fill={null}
                  tone={null}
                  value={
                    limits?.needsUsageAccess
                      ? gt`Allow usage access`
                      : notice
                        ? gt`Unavailable`
                        : gt`Checking quotas…`
                  }
                  tooltip={<span className="text-foreground">{notice ?? displayName}</span>}
                  opensUsage
                />
              )}
            </Fragment>
          );
        })}
      </div>
    </ThreadDetailsSection>
  );
}
