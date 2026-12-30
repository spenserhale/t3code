import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { ANTIGRAVITY_DEFAULT_MODEL, type ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { RegistryContext } from "@effect/atom-react";
import { T, useGT, plural, part } from "gt-react";
import {
  createContext,
  lazy,
  memo,
  type ReactNode,
  Suspense,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { Badge } from "../ui/badge";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { resolveEffortModelVariant } from "@t3tools/shared/effortModelNormalization";
import { useClientSettings } from "~/hooks/useSettings";
import { ModelPickerContent, resolveModelPickerSelectedModel } from "./ModelPickerContent";
import { ModelPickerStatsProvider } from "./ModelPickerStatsProvider";
import { analyzeInstanceSubProviders, hasProviderDisplay } from "./modelPickerSubProviders";
import { retainedModelWhileProviderLocked } from "./ProviderModelPicker.logic";
import { OpenRouterPickerControl } from "../openRouter/OpenRouterPickerControl";
import type { OpenRouterRoutesTarget } from "../openRouter/OpenRouterRoutesDialog";
import { ChatGptSharingControl } from "./ChatGptSharingControl";
import { EffortSlider, type ModelPickerEffortSlider } from "./EffortSlider";
import { EffortSliderCopyHint } from "./EffortSliderCopyHint";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { SubProviderIcon } from "./SubProviderIcon";
import { ModelEsque, getDisplayModelName, getTriggerDisplayModelName } from "./providerIconUtils";
import {
  resolveProviderInstanceInitials,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { ComposerControl, type ComposerControlSize } from "./ComposerControl";
import { takeOpenTarget, useComposerMenuProps } from "./composerEventScope";
import { shortcutLabelForCommand } from "../../keybindings";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { ComposerEffortSliderForTab, EffortSliderActions } from "./useComposerEffortSlider";
import type { ModelPickerTabDefaultAction } from "./useModelPickerTabDefault";

const OpenRouterRoutesDialog = lazy(() =>
  import("../openRouter/OpenRouterRoutesDialog").then((module) => ({
    default: module.OpenRouterRoutesDialog,
  })),
);

/** Holds the page still behind the open picker; its lifetime is the popup element's. */
function lockBackgroundScroll(popup: HTMLElement | null) {
  if (!popup) return;
  const ownerDocument = popup.ownerDocument;
  const ownerWindow = ownerDocument.defaultView ?? window;
  const { documentElement, body } = ownerDocument;
  const previousDocumentOverscrollBehavior = documentElement.style.overscrollBehavior;
  const previousBodyOverflow = body.style.overflow;
  const previousBodyPaddingRight = body.style.paddingRight;
  const scrollbarWidth = ownerWindow.innerWidth - documentElement.clientWidth;

  documentElement.style.overscrollBehavior = "contain";
  body.style.overflow = "hidden";
  if (scrollbarWidth > 0) {
    body.style.paddingRight = `${scrollbarWidth}px`;
  }

  const shouldAllowOverlayScroll = (target: EventTarget | null) => {
    return (
      isElementOfAnyWindow(target) &&
      target.closest(
        "[data-model-picker-content], [data-model-picker-effort], [data-model-picker-option-menu]",
      )
    );
  };
  const preventBackgroundWheel = (event: WheelEvent) => {
    if (shouldAllowOverlayScroll(event.target)) {
      return;
    }
    event.preventDefault();
  };
  const preventBackgroundTouchMove = (event: TouchEvent) => {
    if (shouldAllowOverlayScroll(event.target)) {
      return;
    }
    event.preventDefault();
  };

  ownerDocument.addEventListener("wheel", preventBackgroundWheel, {
    capture: true,
    passive: false,
  });
  ownerDocument.addEventListener("touchmove", preventBackgroundTouchMove, {
    capture: true,
    passive: false,
  });

  return () => {
    ownerDocument.removeEventListener("wheel", preventBackgroundWheel, { capture: true });
    ownerDocument.removeEventListener("touchmove", preventBackgroundTouchMove, { capture: true });
    documentElement.style.overscrollBehavior = previousDocumentOverscrollBehavior;
    body.style.overflow = previousBodyOverflow;
    body.style.paddingRight = previousBodyPaddingRight;
  };
}

/** Picker state and actions for the docked effort column. */
export const DockedPickerContext = createContext<{
  modelLabel: string;
  sliderActions: EffortSliderActions | null;
  /** Saves what the open provider tab opens with; null on Favorites. */
  tabDefault: ModelPickerTabDefaultAction | null;
  onRequestClose: () => void;
}>({ modelLabel: "", sliderActions: null, tabDefault: null, onRequestClose: () => {} });

/** A pick that brings options along, such as a favorite's saved effort. */
export interface ModelPick {
  readonly options: ReadonlyArray<ProviderOptionSelection>;
}

export const ProviderModelPicker = memo(function ProviderModelPicker(props: {
  environmentId: EnvironmentId | null;
  workspaceCwd?: string | null;
  activeInstanceId: ProviderInstanceId;
  model: string;
  selectedModels?: ReadonlyArray<{ instanceId: ProviderInstanceId; model: string }>;
  onToggleModel?: (instanceId: ProviderInstanceId, model: string, pick?: ModelPick) => void;
  lockedProvider: ProviderDriverKind | null;
  lockedContinuationGroupKey?: string | null;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings?: ResolvedKeybindingsConfig;
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  activeProviderIconClassName?: string;
  instanceIndicatorBackground?: string;
  size?: ComposerControlSize;
  compact?: boolean;
  isComposerOwned?: boolean;
  disabled?: boolean;
  terminalOpen?: boolean;
  open?: boolean;
  popupAlign?: "start" | "end";
  preferActiveProvider?: boolean;
  triggerClassName?: string;
  triggerLabel?: string;
  triggerAriaLabel?: string;
  onOpenChange?: (open: boolean) => void;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  /** Shows a + under the provider rail; the picker closes before this runs. */
  onAddProvider?: () => void;
  getModelDisabledReason?: (instanceId: ProviderInstanceId, model: string) => string | null;
  onInstanceModelChange: (instanceId: ProviderInstanceId, model: string, pick?: ModelPick) => void;
  /** Selects a provider's saved default. The settings picker leaves this unset. */
  onApplyProviderDefault?: (selection: ModelSelection) => void;
  /** The project whose own favorites, if it has any, the picker lists. */
  projectId?: ProjectId | null;
  /**
   * Steps along an effort slider above the search box. Left and Right in an empty search move
   * along it, and pressing or dragging a stop applies it, all without taking focus from the search.
   */
  effortSliderForTab?: ComposerEffortSliderForTab;
  /** Shown after the model name inside the same trigger, such as the effort level. */
  triggerSuffix?: ReactNode;
  /** Names the suffix for the tooltip and screen readers. */
  triggerDetail?: string | null;
  /** Composer shortcuts this trigger answers besides the picker's own. */
  triggerShortcuts?: string;
  /**
   * Docks an effort column beside the list and a footer under both. The popup then stays open
   * until Escape or an outside press, and picking a model moves focus to its levels.
   */
  effortColumn?: ReactNode;
  footer?: ReactNode;
  /**
   * Collapses models that encode thinking effort in their name (e.g. `Gemini 3.8 Flash (High/Medium/Low)`)
   * into one picker entry paired with an effort selector. Defaults to true when an effort column is docked.
   */
  normalizeEffortVariants?: boolean;
}) {
  const composerFloatingLayerProps = useComposerMenuProps();
  const [uncontrolledIsMenuOpen, setUncontrolledIsMenuOpen] = useState(false);
  const isMenuOpen = props.open ?? uncontrolledIsMenuOpen;
  const registry = useContext(RegistryContext);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const refreshModelCatalog = useEffectEvent(() => {
    const environmentId = props.environmentId;
    if (environmentId === null) return;
    // An older server drops the field and probes every provider.
    const config = registry.get(serverEnvironment.configValueAtom(environmentId));
    if (config?.environment.capabilities.modelCatalogRefresh !== true) return;
    void refreshProviders({ environmentId, input: { modelCatalogOnly: true } });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server for newly released models on every open; a parent, a keybinding or the palette can open the picker, so no one handler sees them all
  useEffect(() => {
    if (isMenuOpen) refreshModelCatalog();
  }, [isMenuOpen]);
  const gt = useGT();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  // Touch opens on the popup itself so the on-screen keyboard stays down until the search is tapped.
  const isCoarsePointer = useMediaQuery({ pointer: "coarse" });
  const size = props.size ?? "sm";
  const docked = props.effortColumn !== undefined;
  const normalizeEffortVariants =
    props.normalizeEffortVariants ?? (docked && props.selectedModels === undefined);

  const activeEntry =
    props.instanceEntries.find((entry) => entry.instanceId === props.activeInstanceId) ?? null;

  const activeInstanceId = props.activeInstanceId;
  const selectedInstanceOptions = props.modelOptionsByInstance.get(activeInstanceId) ?? [];
  const selectedModel =
    resolveModelPickerSelectedModel({
      driverKind: activeEntry?.driverKind,
      model: props.model,
      options: selectedInstanceOptions,
    }) ??
    retainedModelWhileProviderLocked(activeEntry, props.model) ??
    (activeEntry?.driverKind === "opencode" || activeEntry?.driverKind === "antigravity"
      ? undefined
      : selectedInstanceOptions[0]);
  const selectedEffortVariant =
    normalizeEffortVariants && selectedModel
      ? resolveEffortModelVariant(selectedInstanceOptions, selectedModel.slug)
      : null;
  const displaySelectedModel =
    selectedModel && selectedEffortVariant
      ? {
          ...selectedModel,
          name: selectedEffortVariant.group.displayName,
          shortName: undefined,
        }
      : selectedModel;
  const triggerTitle = displaySelectedModel
    ? getTriggerDisplayModelName(displaySelectedModel, activeEntry?.driverKind)
    : props.model === ANTIGRAVITY_DEFAULT_MODEL
      ? gt`Choose model`
      : props.model || gt`Choose model`;
  const withUnavailable = (model: string, isUnavailable: boolean | undefined) =>
    isUnavailable ? gt`${{ model }} (Unavailable)` : model;
  const triggerLabel = displaySelectedModel
    ? withUnavailable(getDisplayModelName(displaySelectedModel), displaySelectedModel.isUnavailable)
    : triggerTitle;
  const showInstanceBadge =
    activeEntry !== null && shouldShowInstanceBadge(activeEntry, props.instanceEntries);
  const instanceBadgeText =
    activeEntry !== null && showInstanceBadge
      ? resolveProviderInstanceInitials(activeEntry, props.instanceEntries)
      : undefined;
  const subProviderDisplay = useClientSettings((settings) => settings.modelPickerProviderDisplay);
  const showsTriggerSubProvider = hasProviderDisplay(subProviderDisplay);
  const splitSubProviders = useClientSettings((settings) => settings.modelPickerSplitSubProviders);
  const activeSubProviderSummary =
    activeEntry !== null
      ? analyzeInstanceSubProviders({
          models: selectedInstanceOptions,
          instanceDisplayName: activeEntry.displayName,
          declaredSubProviders: activeEntry.snapshot.subProviders,
        })
      : null;
  const activeResolvedSubProvider =
    activeSubProviderSummary?.isMultiSubProvider && selectedModel
      ? activeSubProviderSummary.bySlug.get(selectedModel.slug)
      : undefined;
  const triggerSubProviderLabel =
    showsTriggerSubProvider && !props.selectedModels && props.triggerLabel === undefined
      ? subProviderDisplay.shortTag
        ? activeResolvedSubProvider?.shortLabel
        : activeResolvedSubProvider?.label
      : undefined;

  const setIsMenuOpen = (open: boolean) => {
    props.onOpenChange?.(open);
    if (props.open === undefined) {
      setUncontrolledIsMenuOpen(open);
    }
  };
  const onRequestClose = () => setIsMenuOpen(false);

  // Its dialog renders outside the popup, which closes when the dialog opens.
  const [openRouterTarget, setOpenRouterTarget] = useState<OpenRouterRoutesTarget | null>(null);
  const modelControls =
    props.selectedModels === undefined ? (
      <>
        <ChatGptSharingControl provider={activeEntry?.snapshot ?? null} />
        {props.disabled ? null : (
          <OpenRouterPickerControl
            environmentId={props.environmentId}
            entry={activeEntry}
            model={props.model}
            onOpen={(target) => {
              setIsMenuOpen(false);
              setOpenRouterTarget(target);
            }}
          />
        )}
      </>
    ) : null;

  /**
   * Focuses the selected reasoning level, else the first level. With `rows: "any"` it falls back
   * to the column's first enabled option. False when nothing took focus.
   */
  const focusEffort = (rows: "levels" | "any") => {
    const column = popupRef.current?.querySelector("[data-model-picker-effort]");
    const level =
      column?.querySelector<HTMLElement>(
        '[data-effort-level][aria-checked="true"]:not(:disabled)',
      ) ?? column?.querySelector<HTMLElement>("[data-effort-level]:not(:disabled)");
    // No aria-checked here: an On switch is checked but is not where focus belongs.
    const row =
      level ??
      (rows === "any"
        ? column?.querySelector<HTMLElement>("[data-effort-row]:not(:disabled)")
        : null);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
    return row != null;
  };
  const openTarget = (target: "effort" | "permissions") => {
    if (target === "effort") {
      focusEffort("any");
      return;
    }
    popupRef.current
      ?.querySelector<HTMLButtonElement>("[data-composer-permissions-trigger]")
      ?.click();
  };

  const handleInstanceModelChange = (
    instanceId: ProviderInstanceId,
    model: string,
    pick?: ModelPick,
  ) => {
    if (props.disabled) return;
    props.onInstanceModelChange(instanceId, model, pick);
    if (!docked) {
      setIsMenuOpen(false);
    }
  };

  const shortcutLabel = props.keybindings
    ? shortcutLabelForCommand(props.keybindings, "modelPicker.toggle")
    : null;
  const selectedEntries = props.selectedModels?.map((selection) => {
    const entry = props.instanceEntries.find(
      (candidate) => candidate.instanceId === selection.instanceId,
    );
    const model = resolveModelPickerSelectedModel({
      driverKind: entry?.driverKind,
      model: selection.model,
      options: props.modelOptionsByInstance.get(selection.instanceId) ?? [],
    });
    return {
      ...selection,
      entry,
      label: model
        ? withUnavailable(getTriggerDisplayModelName(model, entry?.driverKind), model.isUnavailable)
        : selection.model,
      fullLabel: model
        ? withUnavailable(getDisplayModelName(model), model.isUnavailable)
        : selection.model,
    };
  });
  const multipleLabel = selectedEntries
    ? selectedEntries.length === 0
      ? gt`Choose models`
      : selectedEntries.length > 2
        ? gt`${plural(
            { count: selectedEntries.length - 2 },
            {
              one: part`${{
                models: selectedEntries
                  .slice(0, 2)
                  .map((selection) => selection.label)
                  .join(", "),
              }}, ${{ count: selectedEntries.length - 2 }} more`,
              other: part`${{
                models: selectedEntries
                  .slice(0, 2)
                  .map((selection) => selection.label)
                  .join(", "),
              }}, ${{ count: selectedEntries.length - 2 }} more`,
            },
          )}`
        : selectedEntries.map((selection) => selection.label).join(", ")
    : undefined;
  const allModelNames = selectedEntries
    ? selectedEntries.map((selection) => selection.fullLabel).join(", ") || gt`Choose models`
    : undefined;
  const triggerTooltipContent = [
    props.triggerLabel ?? allModelNames ?? triggerLabel,
    !selectedEntries && props.triggerLabel === undefined
      ? activeResolvedSubProvider?.label
      : undefined,
    props.triggerDetail,
    shortcutLabel,
  ]
    .filter(Boolean)
    .join(" · ");

  const triggerText = props.triggerLabel ?? multipleLabel ?? triggerTitle;
  const triggerTextProps = {
    className: cn(
      "min-w-0 flex-1 overflow-hidden truncate",
      // Long names such as "Fusion (Claude Opus 5.5 Medium + SWE-2 High)" would push the composer.
      props.isComposerOwned && (showsTriggerSubProvider ? "max-w-96" : "max-w-56"),
    ),
    "data-chat-provider-model-picker-label": "true",
  } as const;

  const renderDockedLayout = (
    modelList: ReactNode,
    slider: ModelPickerEffortSlider | null,
    sliderActions: EffortSliderActions | null,
    tabDefault: ModelPickerTabDefaultAction | null,
  ) => (
    <DockedPickerContext
      value={{ modelLabel: triggerTitle, sliderActions, tabDefault, onRequestClose }}
    >
      <div className="flex max-h-(--available-height) max-w-(--available-width) flex-col">
        {slider ? (
          <EffortSlider {...slider} />
        ) : sliderActions ? (
          <EffortSliderCopyHint target={sliderActions.settingsTarget} />
        ) : null}
        <div
          className={cn(
            "flex min-h-0 max-sm:h-auto max-sm:flex-col",
            // A tab per provider needs a longer rail.
            splitSubProviders ? "h-120" : "h-86.5",
          )}
        >
          {modelList}
          <div
            data-model-picker-effort
            className="flex min-h-0 w-48 flex-col sm:shrink-0 border-l border-border/70 bg-muted/40 max-sm:h-64 max-sm:w-full max-sm:border-t max-sm:border-l-0"
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" || event.altKey || event.ctrlKey || event.metaKey)
                return;
              event.preventDefault();
              event.stopPropagation();
              searchInputRef.current?.focus();
            }}
          >
            {props.effortColumn}
          </div>
        </div>
        {props.footer}
      </div>
    </DockedPickerContext>
  );

  const picker = (
    <ModelPickerContent
      searchInputRef={searchInputRef}
      environmentId={props.environmentId}
      workspaceCwd={props.workspaceCwd ?? null}
      activeInstanceId={activeInstanceId}
      model={props.model}
      {...(props.selectedModels !== undefined ? { selectedModels: props.selectedModels } : {})}
      {...(props.onToggleModel
        ? {
            onToggleModel: (instanceId: ProviderInstanceId, model: string, pick?: ModelPick) => {
              if (!props.disabled) props.onToggleModel?.(instanceId, model, pick);
            },
          }
        : {})}
      lockedProvider={props.lockedProvider}
      lockedContinuationGroupKey={props.lockedContinuationGroupKey ?? null}
      instanceEntries={props.instanceEntries}
      {...(props.projectId !== undefined ? { projectId: props.projectId } : {})}
      {...(props.preferActiveProvider ? { preferActiveProvider: true } : {})}
      {...(props.keybindings ? { keybindings: props.keybindings } : {})}
      modelOptionsByInstance={props.modelOptionsByInstance}
      terminalOpen={props.terminalOpen ?? false}
      onRequestClose={onRequestClose}
      {...(props.onOpenProviderSetup ? { onOpenProviderSetup: props.onOpenProviderSetup } : {})}
      {...(props.onAddProvider
        ? {
            onAddProvider: () => {
              setIsMenuOpen(false);
              props.onAddProvider?.();
            },
          }
        : {})}
      getModelDisabledReason={(instanceId, model) =>
        props.disabled
          ? gt`Model picker is disabled`
          : (props.getModelDisabledReason?.(instanceId, model) ?? null)
      }
      onInstanceModelChange={handleInstanceModelChange}
      normalizeEffortVariants={normalizeEffortVariants}
      {...(props.onApplyProviderDefault
        ? { onApplyProviderDefault: props.onApplyProviderDefault }
        : {})}
      {...(docked
        ? {
            renderDockedLayout,
            onFocusEffort: () => void focusEffort("any"),
            onPickWithoutEffort: () => window.requestAnimationFrame(() => focusEffort("levels")),
            ...(props.selectedModels === undefined && !props.disabled && props.effortSliderForTab
              ? { effortSliderForTab: props.effortSliderForTab }
              : {}),
            // Inside the fixed height, so switching to or from a ChatGPT plan never resizes it.
            ...(modelControls === null ? {} : { listFooter: modelControls }),
          }
        : {})}
    />
  );

  const popover = (
    <Popover
      open={isMenuOpen}
      onOpenChange={(open) => {
        if (props.disabled) {
          setIsMenuOpen(false);
          return;
        }
        setIsMenuOpen(open);
      }}
      onOpenChangeComplete={(open) => {
        const target = takeOpenTarget(triggerRef.current);
        if (open && docked && target) openTarget(target);
      }}
    >
      <PopoverTrigger
        render={
          <ComposerControl
            ref={triggerRef}
            aria-label={[
              props.triggerAriaLabel ?? props.triggerLabel ?? allModelNames ?? triggerLabel,
              !selectedEntries && props.triggerLabel === undefined
                ? activeResolvedSubProvider?.label
                : undefined,
              props.triggerDetail,
            ]
              .filter(Boolean)
              .join(", ")}
            size={size}
            data-chat-provider-model-picker="true"
            data-composer-shortcut={props.triggerShortcuts}
            onClick={(event) => {
              if (!isMenuOpen || !docked) return;
              const target = takeOpenTarget(triggerRef.current);
              if (!target) return;
              // A shortcut aimed at the open picker moves within it instead of closing it.
              (
                event as typeof event & { preventBaseUIHandler?: () => void }
              ).preventBaseUIHandler?.();
              openTarget(target);
            }}
            className={cn(
              "min-w-0 shrink justify-between whitespace-nowrap",
              props.compact
                ? "max-w-42 shrink-0"
                : !props.isComposerOwned &&
                    (showsTriggerSubProvider ? "max-w-64 sm:max-w-88" : "max-w-48 sm:max-w-56"),
              props.triggerClassName,
            )}
            disabled={props.disabled}
          />
        }
      >
        <span
          className={cn("flex min-w-0 flex-1 items-center", size === "xs" ? "gap-1" : "gap-1.5")}
        >
          {selectedEntries && props.triggerLabel === undefined ? (
            <span
              data-chat-provider-model-picker-icon
              className="flex shrink-0 items-center -space-x-1"
              aria-hidden="true"
            >
              {selectedEntries
                .slice(0, 3)
                .map((selection) =>
                  selection.entry ? (
                    <ProviderInstanceIcon
                      key={`${selection.instanceId}:${selection.model}`}
                      driverKind={selection.entry.driverKind}
                      displayName={selection.entry.displayName}
                      accentColor={selection.entry.accentColor}
                      acpRegistryAgentId={selection.entry.acpRegistryAgentId}
                      acpRegistryIconUrl={selection.entry.acpRegistryIconUrl}
                      className="size-4 rounded-full bg-(--chat-composer-glass-surface,var(--background)) ring-2 ring-(--chat-composer-glass-surface,var(--background))"
                      iconClassName="size-4"
                    />
                  ) : null,
                )}
              {selectedEntries.length > 3 ? (
                <span className="relative z-30 flex size-4 items-center justify-center rounded-full bg-(--chat-composer-glass-surface,var(--background)) text-3xs ring-2 ring-(--chat-composer-glass-surface,var(--background))">
                  +{selectedEntries.length - 3}
                </span>
              ) : null}
            </span>
          ) : activeEntry && props.triggerLabel === undefined ? (
            // Narrow compacted composers hide the provider icon before truncating the name.
            <span data-chat-provider-model-picker-icon className="contents">
              {splitSubProviders && activeResolvedSubProvider ? (
                <SubProviderIcon
                  subProviderKey={activeResolvedSubProvider.key}
                  subProviderLabel={activeResolvedSubProvider.label}
                  driverKind={activeEntry.driverKind}
                  harnessDisplayName={activeEntry.displayName}
                  harnessAccentColor={activeEntry.accentColor}
                  acpRegistryAgentId={activeEntry.acpRegistryAgentId}
                  acpRegistryIconUrl={activeEntry.acpRegistryIconUrl}
                  showHarnessBadge
                  className="h-4"
                  size="compact"
                  iconClassName={cn("size-4 mx-0!", props.activeProviderIconClassName)}
                  indicatorBackground={props.instanceIndicatorBackground ?? "var(--contrast-input)"}
                />
              ) : (
                <ProviderInstanceIcon
                  driverKind={activeEntry.driverKind}
                  displayName={activeEntry.displayName}
                  accentColor={activeEntry.accentColor}
                  acpRegistryAgentId={activeEntry.acpRegistryAgentId}
                  acpRegistryIconUrl={activeEntry.acpRegistryIconUrl}
                  showBadge={showInstanceBadge}
                  badgeText={instanceBadgeText}
                  className="h-4"
                  size="compact"
                  // The control's -mx-0.5 on SVGs would let the tab cover more of the logo.
                  iconClassName={cn("size-4 mx-0!", props.activeProviderIconClassName)}
                  indicatorBackground={props.instanceIndicatorBackground ?? "var(--contrast-input)"}
                />
              )}
            </span>
          ) : null}
          {props.isComposerOwned ? (
            <span {...triggerTextProps}>{triggerText}</span>
          ) : (
            <SharedTooltipTrigger
              render={<span {...triggerTextProps} />}
              label={triggerTooltipContent}
            >
              {triggerText}
            </SharedTooltipTrigger>
          )}
          {triggerSubProviderLabel ? (
            <span
              data-chat-provider-model-picker-subprovider
              className={cn(
                "shrink-0 truncate",
                subProviderDisplay.shortTag
                  ? "max-w-24 rounded bg-foreground/[0.07] px-1.5 py-0.5 text-2xs font-medium leading-none text-muted-foreground"
                  : "max-w-28 text-xs text-muted-foreground/75",
              )}
            >
              {triggerSubProviderLabel}
            </span>
          ) : null}
          {props.triggerSuffix}
          {selectedModel?.isUnavailable && !selectedEntries && props.triggerLabel === undefined ? (
            <Badge variant="outline" size="sm">
              <T context="badge on a model that cannot be selected">Unavailable</T>
            </Badge>
          ) : null}
        </span>
      </PopoverTrigger>
      <PopoverPopup
        {...(props.isComposerOwned ? composerFloatingLayerProps : {})}
        aria-label={gt`Choose model`}
        ref={(popup) => {
          popupRef.current = popup;
          const unlock = lockBackgroundScroll(popup);
          return () => {
            popupRef.current = null;
            unlock?.();
          };
        }}
        initialFocus={isCoarsePointer ? popupRef : searchInputRef}
        align={props.popupAlign ?? "start"}
        // Docked, the popup opens above the composer and slides over it when that space is short,
        // so a short window gets its full height (Floating UI sizes to the viewport) instead of a sliver.
        {...(docked
          ? { side: "top" as const, collisionAvoidance: { side: "shift", align: "shift" } as const }
          : {})}
        className="before:hidden"
        padding="none"
        touchBackdrop
      >
        <ModelPickerStatsProvider
          instanceEntries={props.instanceEntries}
          activeModel={{ instanceId: activeInstanceId, slug: props.model }}
        >
          {picker}
        </ModelPickerStatsProvider>
        {docked ? null : modelControls}
      </PopoverPopup>
    </Popover>
  );
  return (
    <>
      {popover}
      {openRouterTarget !== null && props.environmentId !== null && activeEntry !== null ? (
        <Suspense fallback={null}>
          <OpenRouterRoutesDialog
            environmentId={props.environmentId}
            instanceId={activeInstanceId}
            models={activeEntry.models}
            target={openRouterTarget}
            onSaved={(id, listed) => {
              if (listed) props.onInstanceModelChange(activeInstanceId, `openrouter/${id}`);
            }}
            onClose={() => setOpenRouterTarget(null)}
          />
        </Suspense>
      ) : null}
    </>
  );
});
