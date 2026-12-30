import { Toolbar } from "@base-ui/react/toolbar";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  Fragment,
  memo,
  type Dispatch,
  type SetStateAction,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { msg, T, useMessages } from "gt-react";
import { LayersIcon, PlusIcon, StarIcon } from "lucide-react";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { SubProviderIcon } from "./SubProviderIcon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "../../i18n/messages";
import {
  isProviderInstancePickerReady,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";

function describeUnavailableInstance(
  entry: ProviderInstanceEntry,
  resolve: MessageResolver,
): string {
  const label = entry.displayName;
  // An unavailable instance (a driver this build lacks or the policy leaves out) says why instead.
  if ((!entry.enabled && entry.isAvailable) || entry.status === "disabled") {
    return resolve(msg`${{ label }}: Disabled in settings.`);
  }
  if (entry.status === "ready" && entry.isAvailable) {
    return label;
  }
  const message = entry.snapshot.message?.trim();
  if (message) {
    return resolve(
      entry.status === "error"
        ? msg`${{ label }}: Unavailable. ${{ message }}`
        : entry.status === "warning"
          ? msg`${{ label }}: Limited. ${{ message }}`
          : msg`${{ label }}: Not ready. ${{ message }}`,
    );
  }
  return resolve(
    entry.status === "error"
      ? msg`${{ label }}: Unavailable.`
      : entry.status === "warning"
        ? msg`${{ label }}: Limited.`
        : msg`${{ label }}: Not ready.`,
  );
}

export type ModelPickerSidebarTab =
  | {
      readonly kind: "instance";
      readonly key: ProviderInstanceId;
      readonly entry: ProviderInstanceEntry;
    }
  | {
      readonly kind: "subProvider";
      readonly key: string;
      readonly entry: ProviderInstanceEntry;
      readonly subProviderKey: string;
      readonly subProviderLabel: string;
      readonly unavailableReason?: string | undefined;
    };

export function subProviderTabTitle(subProviderLabel: string, harnessDisplayName: string): string {
  const lowerSub = subProviderLabel.trim().toLowerCase();
  const lowerHarness = harnessDisplayName.trim().toLowerCase();
  if (lowerSub === lowerHarness || lowerSub.startsWith(`${lowerHarness} `)) {
    return subProviderLabel;
  }
  return `${subProviderLabel} · ${harnessDisplayName}`;
}

const PICKER_TOOLTIP_SIDE = "left" as const;
const PICKER_TOOLTIP_SIDE_OFFSET = 8;
const RAIL_BUTTON_CLASS_NAME =
  "relative isolate flex w-full cursor-pointer aspect-square items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none";

const ModelPickerSidebarItem = memo(function ModelPickerSidebarItem(props: {
  entry: ProviderInstanceEntry;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  badgeText: string | undefined;
  /** Its providers have tabs of their own below, so this one is every model together. */
  isSplit: boolean;
  selected: boolean;
  hovered: boolean;
  disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  getDisabledInstanceTooltip: ((entry: ProviderInstanceEntry) => string) | undefined;
  messageResolver: MessageResolver;
  onSelectInstance: (tabKey: string) => void;
  setHoveredTabKey: Dispatch<SetStateAction<string | null>>;
}) {
  const isUnavailable = !isProviderInstancePickerReady(props.entry);
  const isContextDisabled = props.disabledInstanceIds?.has(props.entry.instanceId) ?? false;
  const unavailableSelectionIsReachable =
    props.selectableUnavailableInstanceIds?.has(props.entry.instanceId) ?? false;
  const isDisabled = (isUnavailable && !unavailableSelectionIsReachable) || isContextDisabled;
  const showInstanceBadge = shouldShowInstanceBadge(props.entry, props.instanceEntries);
  const name = props.isSplit
    ? props.messageResolver(msg`All ${{ provider: props.entry.displayName }} models`)
    : props.entry.displayName;
  const tooltip = isUnavailable
    ? describeUnavailableInstance(props.entry, props.messageResolver)
    : isContextDisabled
      ? (props.getDisabledInstanceTooltip?.(props.entry) ?? name)
      : name;

  const button = (
    <Toolbar.Button
      className={cn(
        RAIL_BUTTON_CLASS_NAME,
        isDisabled && "opacity-50 cursor-not-allowed hover:bg-transparent",
      )}
      data-provider-accent-color={props.entry.accentColor}
      onClick={() => !isDisabled && props.onSelectInstance(props.entry.instanceId)}
      onMouseEnter={() => props.setHoveredTabKey(props.entry.instanceId)}
      onMouseLeave={() =>
        props.setHoveredTabKey((current) => (current === props.entry.instanceId ? null : current))
      }
      onFocus={() => props.setHoveredTabKey(props.entry.instanceId)}
      onBlur={() =>
        props.setHoveredTabKey((current) => (current === props.entry.instanceId ? null : current))
      }
      disabled={isDisabled}
      focusableWhenDisabled={!isDisabled}
      aria-pressed={props.selected}
      type="button"
      aria-label={isUnavailable || isContextDisabled ? tooltip : name}
    >
      <ProviderInstanceIcon
        driverKind={props.entry.driverKind}
        displayName={props.entry.displayName}
        accentColor={props.entry.accentColor}
        acpRegistryAgentId={props.entry.acpRegistryAgentId}
        acpRegistryIconUrl={props.entry.acpRegistryIconUrl}
        showBadge={showInstanceBadge}
        badgeText={props.badgeText}
        className="size-6 z-30"
        iconClassName="size-5"
        indicatorBackground={
          props.hovered && !isDisabled
            ? "var(--muted)"
            : props.selected
              ? "var(--background)"
              : "color-mix(in oklab, var(--muted) 30%, transparent)"
        }
      />
      {props.isSplit && !showInstanceBadge ? (
        <span
          aria-hidden
          className="pointer-events-none absolute right-1 bottom-1 z-40 flex size-3 items-center justify-center rounded-full bg-foreground text-background"
        >
          <LayersIcon className="size-2" />
        </span>
      ) : null}
    </Toolbar.Button>
  );

  const trigger = isDisabled ? <span className="relative block w-full">{button}</span> : button;

  return (
    <div className="relative w-full" data-model-picker-provider={props.entry.instanceId}>
      <Tooltip>
        <TooltipTrigger render={trigger} />
        <TooltipPopup
          side={PICKER_TOOLTIP_SIDE}
          sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
          align="center"
        >
          {tooltip}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
});

const ModelPickerSidebarSubProviderItem = memo(function ModelPickerSidebarSubProviderItem(props: {
  tab: Extract<ModelPickerSidebarTab, { readonly kind: "subProvider" }>;
  selected: boolean;
  hovered: boolean;
  disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  getDisabledInstanceTooltip: ((entry: ProviderInstanceEntry) => string) | undefined;
  messageResolver: MessageResolver;
  onSelectInstance: (tabKey: string) => void;
  setHoveredTabKey: Dispatch<SetStateAction<string | null>>;
}) {
  const { tab } = props;
  const isInstanceUnavailable = !isProviderInstancePickerReady(tab.entry);
  const isSubProviderUnavailable = tab.unavailableReason !== undefined;
  const isContextDisabled = props.disabledInstanceIds?.has(tab.entry.instanceId) ?? false;
  const isDisabled = isInstanceUnavailable || isSubProviderUnavailable || isContextDisabled;
  const title = subProviderTabTitle(tab.subProviderLabel, tab.entry.displayName);
  const tooltip = isInstanceUnavailable
    ? describeUnavailableInstance(tab.entry, props.messageResolver)
    : isSubProviderUnavailable
      ? `${title}: ${tab.unavailableReason}`
      : isContextDisabled
        ? (props.getDisabledInstanceTooltip?.(tab.entry) ?? title)
        : title;

  const button = (
    <Toolbar.Button
      className={cn(
        RAIL_BUTTON_CLASS_NAME,
        isDisabled && "opacity-50 cursor-not-allowed hover:bg-transparent",
      )}
      data-provider-accent-color={tab.entry.accentColor}
      onClick={() => !isDisabled && props.onSelectInstance(tab.key)}
      onMouseEnter={() => props.setHoveredTabKey(tab.key)}
      onMouseLeave={() =>
        props.setHoveredTabKey((current) => (current === tab.key ? null : current))
      }
      onFocus={() => props.setHoveredTabKey(tab.key)}
      onBlur={() => props.setHoveredTabKey((current) => (current === tab.key ? null : current))}
      disabled={isDisabled}
      focusableWhenDisabled={!isDisabled}
      aria-pressed={props.selected}
      type="button"
      aria-label={isDisabled ? tooltip : title}
    >
      <SubProviderIcon
        subProviderKey={tab.subProviderKey}
        subProviderLabel={tab.subProviderLabel}
        driverKind={tab.entry.driverKind}
        harnessDisplayName={tab.entry.displayName}
        harnessAccentColor={tab.entry.accentColor}
        acpRegistryAgentId={tab.entry.acpRegistryAgentId}
        acpRegistryIconUrl={tab.entry.acpRegistryIconUrl}
        className="size-6 z-30"
        iconClassName="size-5"
        indicatorBackground={
          props.hovered && !isDisabled
            ? "var(--muted)"
            : props.selected
              ? "var(--background)"
              : "color-mix(in oklab, var(--muted) 30%, transparent)"
        }
      />
    </Toolbar.Button>
  );

  const trigger = isDisabled ? <span className="relative block w-full">{button}</span> : button;

  return (
    <div
      className="relative w-full"
      data-model-picker-provider={tab.key}
      data-model-picker-subprovider={tab.subProviderKey}
    >
      <Tooltip>
        <TooltipTrigger render={trigger} />
        <TooltipPopup
          side={PICKER_TOOLTIP_SIDE}
          sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
          align="center"
        >
          {tooltip}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
});

export const ModelPickerSidebar = memo(function ModelPickerSidebar(props: {
  selectedInstanceId: string;
  onSelectInstance: (tabKey: string) => void;
  onFocusSearch: () => void;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  sidebarTabs?: ReadonlyArray<ModelPickerSidebarTab>;
  /** Off for a rail in the person's own order, where one provider's tabs need not be together. */
  showGroupDividers?: boolean;
  /** Resolved over the picker's full instance list, so the rail matches the rows and trigger. */
  badgeTextByInstanceId: ReadonlyMap<ProviderInstanceId, string>;
  showFavorites?: boolean;
  disabledInstanceIds?: ReadonlySet<ProviderInstanceId>;
  selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId>;
  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;
  /** Pins an Add provider action under the scrolling provider list. */
  onAddProvider?: () => void;
}) {
  const m = useMessages();
  const showFavorites = props.showFavorites ?? true;
  const [hoveredTabKey, setHoveredTabKey] = useState<string | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement>(null);
  const [selectedIndicatorTop, setSelectedIndicatorTop] = useState<number | null>(null);
  const tabs: ReadonlyArray<ModelPickerSidebarTab> =
    props.sidebarTabs ??
    props.instanceEntries.map((entry) => ({
      kind: "instance" as const,
      key: entry.instanceId,
      entry,
    }));
  const splitInstanceIds = new Set(
    tabs.flatMap((tab) => (tab.kind === "subProvider" ? [tab.entry.instanceId] : [])),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the selected provider item's DOM offset to position the selection indicator
  useLayoutEffect(() => {
    const content = sidebarContentRef.current;
    if (!content) {
      return;
    }
    const selectedItem = Array.from(
      content.querySelectorAll<HTMLElement>("[data-model-picker-provider]"),
    ).find((item) => item.dataset.modelPickerProvider === props.selectedInstanceId);
    if (!selectedItem) {
      setSelectedIndicatorTop(null);
      return;
    }
    setSelectedIndicatorTop(selectedItem.offsetTop + selectedItem.offsetHeight / 2 - 10);
    selectedItem.scrollIntoView?.({ block: "nearest" });
  }, [
    // Adding, removing or reordering providers moves the selected item, so the indicator re-measures.
    tabs,
    props.selectedInstanceId,
    showFavorites,
  ]);

  return (
    <Toolbar.Root
      className="flex w-11 shrink-0 flex-col overflow-hidden bg-muted/30"
      data-model-picker-sidebar="true"
      aria-label={m(msg("Providers"))}
      orientation="vertical"
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "ArrowRight") {
          event.preventDefault();
          props.onFocusSearch();
          return;
        }
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div ref={sidebarContentRef} className="relative flex min-h-full flex-col gap-1 p-1">
          {selectedIndicatorTop !== null ? (
            <div
              data-model-picker-selected-indicator="true"
              className="pointer-events-none absolute right-1 z-10 h-5 w-0.75 rounded-full bg-primary transition-[top] duration-200 ease-out forced-colors:bg-[Highlight] motion-reduce:transition-none"
              style={{ top: selectedIndicatorTop }}
            />
          ) : null}
          {showFavorites ? (
            <>
              <div className="relative w-full" data-model-picker-provider="favorites">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Toolbar.Button
                        className={RAIL_BUTTON_CLASS_NAME}
                        onClick={() => props.onSelectInstance("favorites")}
                        type="button"
                        aria-label={m(msg("Favorites"))}
                        aria-pressed={props.selectedInstanceId === "favorites"}
                      >
                        <StarIcon className="size-5 fill-current shrink-0" aria-hidden />
                      </Toolbar.Button>
                    }
                  />
                  <TooltipPopup
                    side={PICKER_TOOLTIP_SIDE}
                    sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
                    align="center"
                  >
                    <T>Favorites</T>
                  </TooltipPopup>
                </Tooltip>
              </div>
              <div className="border-b border-border/70" aria-hidden="true" />
            </>
          ) : null}

          {tabs.map((tab, index) => {
            const prevTab = index > 0 ? tabs[index - 1] : undefined;
            const prevIsSplit = prevTab ? splitInstanceIds.has(prevTab.entry.instanceId) : false;
            const currentIsSplit = splitInstanceIds.has(tab.entry.instanceId);
            const showGroupDivider =
              props.showGroupDividers !== false &&
              prevTab !== undefined &&
              prevTab.entry.instanceId !== tab.entry.instanceId &&
              (prevIsSplit || currentIsSplit);
            return (
              <Fragment key={tab.key}>
                {showGroupDivider ? (
                  <div className="my-0.5 border-b border-border/50" aria-hidden="true" />
                ) : null}
                {tab.kind === "subProvider" ? (
                  <ModelPickerSidebarSubProviderItem
                    tab={tab}
                    selected={props.selectedInstanceId === tab.key}
                    hovered={hoveredTabKey === tab.key}
                    disabledInstanceIds={props.disabledInstanceIds}
                    getDisabledInstanceTooltip={props.getDisabledInstanceTooltip}
                    messageResolver={m}
                    onSelectInstance={props.onSelectInstance}
                    setHoveredTabKey={setHoveredTabKey}
                  />
                ) : (
                  <ModelPickerSidebarItem
                    entry={tab.entry}
                    instanceEntries={props.instanceEntries}
                    badgeText={props.badgeTextByInstanceId.get(tab.entry.instanceId)}
                    isSplit={currentIsSplit}
                    selected={props.selectedInstanceId === tab.key}
                    hovered={hoveredTabKey === tab.key}
                    disabledInstanceIds={props.disabledInstanceIds}
                    selectableUnavailableInstanceIds={props.selectableUnavailableInstanceIds}
                    getDisabledInstanceTooltip={props.getDisabledInstanceTooltip}
                    messageResolver={m}
                    onSelectInstance={props.onSelectInstance}
                    setHoveredTabKey={setHoveredTabKey}
                  />
                )}
              </Fragment>
            );
          })}
        </div>
      </div>
      {props.onAddProvider ? (
        <div className="shrink-0 p-1 pt-0">
          <Tooltip>
            <TooltipTrigger
              render={
                <Toolbar.Button
                  className={cn(
                    RAIL_BUTTON_CLASS_NAME,
                    "text-muted-foreground hover:text-foreground focus-visible:text-foreground",
                  )}
                  onClick={props.onAddProvider}
                  type="button"
                  aria-label={m(msg("Add provider"))}
                >
                  <PlusIcon className="size-5 shrink-0" aria-hidden />
                </Toolbar.Button>
              }
            />
            <TooltipPopup
              side={PICKER_TOOLTIP_SIDE}
              sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
              align="center"
            >
              <T>Add provider</T>
            </TooltipPopup>
          </Tooltip>
        </div>
      ) : null}
    </Toolbar.Root>
  );
});
