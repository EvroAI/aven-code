import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName,
} from "@t3tools/client-runtime/state/provider-instance-display";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, ChevronDownIcon, PlusIcon } from "lucide-react";
import { memo } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import {
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { barColor } from "../usage/UsageLimits";
import { ComposerControl, type ComposerControlSize } from "./ComposerControl";

function shortAccountLabel(displayName: string): string {
  const parenMatch = displayName.match(/\(([^)]+)\)/);
  const candidate = parenMatch?.[1]?.trim() || displayName.trim();
  const atIndex = candidate.indexOf("@");
  if (atIndex > 0) return candidate.slice(0, atIndex);
  return candidate;
}

function primaryUsageWindow(provider: ServerProvider, now: number) {
  const windows = (provider.usageLimits?.windows ?? []).filter(
    (window) =>
      !window.resetsAt ||
      !Number.isFinite(Date.parse(window.resetsAt)) ||
      Date.parse(window.resetsAt) > now,
  );
  if (windows.length === 0) return null;
  // Show the most constrained active window first so switching at e.g. 50% is obvious.
  return windows.reduce((worst, candidate) =>
    (candidate.usedPercent ?? 0) > (worst.usedPercent ?? 0) ? candidate : worst,
  );
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function resolveTargetModelForAccount(provider: ServerProvider, currentModel: string): string {
  const direct = provider.models.find(
    (entry) => entry.slug === currentModel || entry.aliases?.includes(currentModel),
  );
  if (direct) return direct.slug;
  return (
    provider.models.find((entry) => entry.isDefault)?.slug ??
    provider.models[0]?.slug ??
    currentModel
  );
}

export const ComposerAccountSwitcher = memo(function ComposerAccountSwitcher(props: {
  readonly environmentId: EnvironmentId;
  readonly selectedProvider: ProviderDriverKind;
  readonly selectedInstanceId: ProviderInstanceId;
  readonly selectedModel: string;
  readonly size: ComposerControlSize;
  readonly disabled?: boolean;
  readonly onSelectAccount: (instanceId: ProviderInstanceId, model: string) => void;
}) {
  const {
    environmentId,
    selectedProvider,
    selectedInstanceId,
    selectedModel,
    size,
    disabled = false,
    onSelectAccount,
  } = props;

  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);

  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const providers = presentations.get(environmentId)?.serverConfig?.providers ?? [];
  const autoSwitchAccountOnLimit = useEnvironmentSettings(
    environmentId,
    (settings) => settings.autoSwitchAccountOnLimit,
  );
  const updateSettings = useUpdateEnvironmentSettings(environmentId);

  const siblingAccounts = providers.filter(
    (provider) => provider.driver === selectedProvider && provider.enabled,
  );

  // Only show the dedicated account switcher when 2+ accounts exist for the active provider.
  if (siblingAccounts.length < 2) return null;

  const activeAccount =
    siblingAccounts.find((provider) => provider.instanceId === selectedInstanceId) ??
    siblingAccounts[0]!;
  const activeDisplayName = resolveProviderInstanceDisplayName(activeAccount);
  const activeAccent =
    normalizeProviderAccentColor(activeAccount.accentColor) ?? barColor(selectedProvider);
  const activeWindow = primaryUsageWindow(activeAccount, now);
  const activeUsed = activeWindow ? clampPercent(activeWindow.usedPercent) : null;
  const activeSeverity =
    activeUsed !== null && activeUsed >= 90
      ? "error"
      : activeUsed !== null && activeUsed >= 75
        ? "warning"
        : "normal";

  return (
    <Menu>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <ComposerControl
                size={size}
                disabled={disabled}
                aria-label={gt`Switch account (${{ account: activeDisplayName }})`}
                className="max-w-44 data-popup-open:bg-accent data-popup-open:text-foreground"
              />
            }
          />
        }
        label={
          activeUsed !== null
            ? gt`${{ account: activeDisplayName }} · ${{ used: activeUsed }}% used`
            : activeDisplayName
        }
      >
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full"
          style={{ backgroundColor: activeAccent }}
        />
        <span className="min-w-0 truncate" data-composer-control-label>
          {shortAccountLabel(activeDisplayName)}
        </span>
        {activeUsed !== null ? (
          <span
            className={cn(
              "shrink-0 text-2xs tabular-nums",
              activeSeverity === "error"
                ? "font-semibold text-destructive"
                : activeSeverity === "warning"
                  ? "font-medium text-warning-foreground"
                  : "text-muted-foreground",
            )}
          >
            {activeUsed}%
          </span>
        ) : null}
        <ChevronDownIcon
          aria-hidden
          className="size-3 shrink-0 text-muted-foreground"
          data-composer-control-chevron
        />
      </SharedTooltipTrigger>

      <MenuPopup align="start" className="min-w-68">
        <MenuGroup>
          <MenuGroupLabel>{gt`Accounts`}</MenuGroupLabel>
          {siblingAccounts.map((account) => {
            const displayName = resolveProviderInstanceDisplayName(account);
            const accent =
              normalizeProviderAccentColor(account.accentColor) ?? barColor(selectedProvider);
            const isCurrent = account.instanceId === selectedInstanceId;
            const window = primaryUsageWindow(account, now);
            const used = window ? clampPercent(window.usedPercent) : null;
            const reset = window ? formatResetsIn(window, now, m, "refill") : null;
            const severity =
              used !== null && used >= 90
                ? "error"
                : used !== null && used >= 75
                  ? "warning"
                  : "normal";

            return (
              <MenuItem
                key={account.instanceId}
                onClick={() => {
                  const targetModel = resolveTargetModelForAccount(account, selectedModel);
                  onSelectAccount(account.instanceId, targetModel);
                }}
              >
                <div className="flex w-full min-w-0 flex-col gap-1 py-0.5">
                  <div className="flex w-full min-w-0 items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: accent }}
                      />
                      <span className="min-w-0 truncate font-medium text-foreground">
                        {displayName}
                      </span>
                      {isCurrent ? (
                        <CheckIcon className="size-3.5 shrink-0 text-foreground" aria-hidden />
                      ) : null}
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 text-2xs tabular-nums">
                      {reset ? <span className="text-muted-foreground">{reset}</span> : null}
                      {used !== null ? (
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
                      ) : null}
                    </span>
                  </div>
                  {used !== null ? (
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
                            ...(severity === "normal" ? { backgroundColor: accent } : {}),
                          }}
                        />
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </MenuItem>
            );
          })}
        </MenuGroup>

        <MenuSeparator />

        <MenuCheckboxItem
          checked={autoSwitchAccountOnLimit}
          closeOnClick={false}
          onCheckedChange={(checked) => {
            void updateSettings({ autoSwitchAccountOnLimit: Boolean(checked) });
          }}
        >
          {gt`Auto-switch at 100%`}
        </MenuCheckboxItem>

        <MenuItem
          onClick={() => {
            void navigate({ to: "/settings/providers" });
          }}
        >
          <PlusIcon className="size-3.5" aria-hidden />
          <span>{gt`Add account`}</span>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
});
