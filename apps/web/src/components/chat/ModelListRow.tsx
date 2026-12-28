import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ModelPickerSubProviderDisplay } from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import { memo } from "react";
import { CheckIcon, StarIcon } from "lucide-react";
import { getDisplayModelName } from "./providerIconUtils";
import { ComboboxItem } from "../ui/combobox";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Kbd } from "../ui/kbd";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { modelPickerModelKey } from "./modelPickerKeys";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export interface ModelDisabledAction {
  label: string;
  ariaLabel: string;
  onClick: () => void;
}

export const ModelListRow = memo(function ModelListRow(props: {
  index: number;
  slug: string;
  name: string;
  subProvider?: string | undefined;
  subProviderShortLabel?: string | undefined;
  subProviderDisplay?: ModelPickerSubProviderDisplay | undefined;
  isMultiSubProviderInstance?: boolean | undefined;
  hideSubProviderLabel?: boolean | undefined;
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  providerDisplayName: string;
  hideHarnessBranding?: boolean;
  providerAccentColor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  isFavorite: boolean;
  /** The effort a favorite opens at, when it saved one. */
  favoriteEffort?: string | null;
  /** In Favorites every row is starred, so the star shows only on hover. */
  favoriteStarOnHover?: boolean;
  isSelected: boolean;
  /** Marks this instance apart from another of the same provider. */
  showInstanceBadge: boolean;
  providerBadgeText?: string | undefined;
  showNewBadge?: boolean;
  unavailable?: boolean;
  notice?: string | undefined;
  jumpLabel?: string | null;
  disabledReason?: string | null;
  disabledAction?: ModelDisabledAction | null;
  onToggleFavorite: (instanceId: ProviderInstanceId, slug: string) => void;
}) {
  const gt = useGT();
  const model = {
    slug: props.slug,
    name: props.name,
    subProvider: props.subProvider,
  };

  const displayName = getDisplayModelName(model, {
    harnessName: props.hideHarnessBranding ? PROVIDER_DISPLAY_NAMES[props.driverKind] : undefined,
  });
  const subProviderDisplay = props.subProviderDisplay ?? "default";
  const effectiveSubProvider = props.hideSubProviderLabel ? undefined : props.subProvider;
  const useTwoLineLayout =
    subProviderDisplay === "two-line" &&
    props.isMultiSubProviderInstance === true &&
    Boolean(effectiveSubProvider);
  const useCompactProviderTag =
    subProviderDisplay === "compact-provider" &&
    props.isMultiSubProviderInstance === true &&
    Boolean(effectiveSubProvider);
  const useWiderLayout = subProviderDisplay === "wider" && Boolean(effectiveSubProvider);
  const compactProviderLabel = props.subProviderShortLabel ?? effectiveSubProvider;

  const row = (
    <ComboboxItem
      hideIndicator
      selectedFill={false}
      index={props.index}
      value={modelPickerModelKey(props.instanceId, props.slug)}
      disabled={Boolean(props.disabledReason)}
      className={cn(
        "group relative w-full !min-w-0 max-w-full cursor-pointer",
        props.disabledReason &&
          "data-disabled:pointer-events-auto data-disabled:cursor-not-allowed",
      )}
    >
      {/* One row shape in every tab: the logo names the provider, so Favorites needs no second line. */}
      {!props.hideHarnessBranding && (
        <ProviderInstanceIcon
          driverKind={props.driverKind}
          displayName={props.providerDisplayName}
          accentColor={props.providerAccentColor}
          acpRegistryAgentId={props.acpRegistryAgentId}
          acpRegistryIconUrl={props.acpRegistryIconUrl}
          showBadge={props.showInstanceBadge}
          badgeText={props.providerBadgeText}
          className="h-4"
          size="compact"
          iconClassName="size-4"
          indicatorBackground="var(--popover)"
        />
      )}
      <div className="min-w-0 flex-1 text-left">
        <div
          className={cn(
            "flex min-w-0 items-center",
            useTwoLineLayout ? "flex-wrap gap-x-2 gap-y-0.5 py-0.5" : "gap-2",
          )}
        >
          <div
            className={cn(
              "flex min-w-0 items-center gap-1.5",
              useTwoLineLayout ? "max-w-full" : useCompactProviderTag ? "flex-1" : "shrink",
            )}
          >
            <div
              className="min-w-0 truncate text-sm font-normal leading-snug"
              // Names the row in full on hover only when it is cut off.
              onPointerEnter={(event) => {
                const name = event.currentTarget;
                name.title = name.scrollWidth > name.clientWidth ? displayName : "";
              }}
            >
              {displayName}
              {/* The logo is decorative, so name the provider for screen readers. */}
              {!props.hideHarnessBranding && (
                <span className="sr-only">, {props.providerDisplayName}</span>
              )}
            </div>
            {props.isSelected ? (
              <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" />
            ) : null}
          </div>
          {effectiveSubProvider ? (
            useCompactProviderTag ? (
              compactProviderLabel !== effectiveSubProvider ? (
                <SharedTooltipTrigger
                  render={
                    <span
                      data-model-row-subprovider="compact"
                      className="max-w-28 shrink-0 truncate rounded bg-foreground/[0.07] px-1.5 py-0.5 text-2xs font-medium leading-none text-muted-foreground"
                    />
                  }
                  label={effectiveSubProvider}
                  align="center"
                >
                  {compactProviderLabel}
                </SharedTooltipTrigger>
              ) : (
                <span
                  data-model-row-subprovider="compact"
                  className="max-w-28 shrink-0 truncate rounded bg-foreground/[0.07] px-1.5 py-0.5 text-2xs font-medium leading-none text-muted-foreground"
                >
                  {compactProviderLabel}
                </span>
              )
            ) : (
              <span
                data-model-row-subprovider={
                  useTwoLineLayout ? "two-line" : useWiderLayout ? "wider" : "default"
                }
                className={cn(
                  "truncate text-xs",
                  useTwoLineLayout
                    ? "max-w-full shrink-0 leading-tight text-muted-foreground/80"
                    : useWiderLayout
                      ? "max-w-36 shrink-0 text-muted-foreground/75"
                      : "min-w-0 shrink text-muted-foreground/70",
                )}
              >
                {effectiveSubProvider}
              </span>
            )
          ) : null}
          {props.showNewBadge ? (
            <span
              className="shrink-0 rounded border border-update/35 bg-update/15 px-0.5 py-px text-3xs font-bold uppercase leading-none tracking-wide text-update-foreground"
              aria-label={gt`New model`}
            >
              {gt({ context: "badge on a newly added model" })`New`}
            </span>
          ) : null}
          {props.favoriteEffort ? (
            <Badge variant="outline" size="sm" className="shrink-0">
              {props.favoriteEffort}
              <span className="sr-only"> effort</span>
            </Badge>
          ) : null}
          {props.unavailable ? (
            <Badge variant="outline" size="sm">
              <T context="badge on a model that cannot be selected">Unavailable</T>
            </Badge>
          ) : null}
        </div>
        {props.notice ? (
          <div
            className="mt-1 text-xs font-normal leading-snug text-muted-foreground wrap-break-word"
            dir={textDirection(props.notice)}
          >
            {props.notice}
          </div>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              onClick={(event) => {
                event.stopPropagation();
                props.onToggleFavorite(props.instanceId, props.slug);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Escape") event.stopPropagation();
              }}
              disabled={Boolean(props.disabledReason)}
              aria-label={props.isFavorite ? gt`Remove from favorites` : gt`Add to favorites`}
            >
              <StarIcon
                className={cn(
                  "size-3.5 sm:size-3",
                  props.isFavorite && "fill-current text-warning",
                  (!props.isFavorite || props.favoriteStarOnHover) &&
                    "opacity-0 group-hover:opacity-100 group-data-highlighted:opacity-100 in-focus-visible:opacity-100 pointer-coarse:opacity-100",
                )}
              />
            </Button>
          }
          label={props.isFavorite ? gt`Remove from favorites` : gt`Add to favorites`}
          align="center"
        />
        {props.jumpLabel ? <Kbd>{props.jumpLabel}</Kbd> : null}
      </div>
    </ComboboxItem>
  );

  if (!props.disabledReason) {
    return row;
  }

  const disabledRow = (
    <SharedTooltipTrigger
      render={row}
      label={props.disabledReason}
      side="left"
      align="center"
      disabled={false}
    />
  );
  const action = props.disabledAction;
  if (!action) return disabledRow;
  return (
    <div className="group/blocked flex items-center gap-1">
      <div className="min-w-0 flex-1">{disabledRow}</div>
      <div className="pointer-events-none opacity-0 group-hover/blocked:pointer-events-auto group-hover/blocked:opacity-100 group-focus-within/blocked:pointer-events-auto group-focus-within/blocked:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
        <Button size="xs" variant="outline" aria-label={action.ariaLabel} onClick={action.onClick}>
          {action.label}
        </Button>
      </div>
    </div>
  );
});
