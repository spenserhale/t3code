import { T, useGT, useLocale, useMessages, plural, part } from "gt-react";
import { useLegendListRef } from "~/hooks/useLegendListRef";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type ResolvedKeybindingsConfig,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
} from "@t3tools/contracts/keybindings";
import { ANTIGRAVITY_DEFAULT_MODEL } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { nextEffortSliderStep, selectedEffort } from "@t3tools/client-runtime/effort-slider";
import { resolveSelectableModel } from "@t3tools/shared/model";
import {
  buildEffortModelIndex,
  type EffortModelIndex,
} from "@t3tools/shared/effortModelNormalization";
import { modelPickerTabDefault, modelPickerTabId } from "@t3tools/shared/modelPickerTabs";
import { exhaustedUsageResetDeadlines, isModelUsageExhausted } from "@t3tools/shared/usageLimits";
import { useAtomValue } from "@effect/atom-react";
import {
  formatProviderUpdateRequiredNotice,
  providerUpdateChannelLags,
} from "@t3tools/client-runtime/providerUpdateRequiredModels";
import { groupModelsBySubProvider } from "@t3tools/client-runtime/providerSubProviders";
import { useNavigate } from "@tanstack/react-router";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import {
  memo,
  useState,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronRightIcon } from "lucide-react";
import type { ModelPickerEffortSlider } from "./EffortSlider";
import type { ComposerEffortSliderForTab, EffortSliderActions } from "./useComposerEffortSlider";
import { ModelListRow, type ModelDisabledAction } from "./ModelListRow";
import type { ModelPick } from "./ProviderModelPicker";
import {
  ModelPickerSidebar,
  subProviderTabTitle,
  type ModelPickerSidebarTab,
} from "./ModelPickerSidebar";
import {
  arrangeModelPickerTabs,
  openingSubscriptionTabKey,
  stockModelPickerTabs,
} from "./modelPickerTabs";
import {
  type ModelPickerTabDefaultAction,
  useModelPickerTabDefault,
} from "./useModelPickerTabDefault";
import { providerDefaultForSwitch } from "./providerDefaultSelection";
import { useProviderWorkspaceSnapshotRefresh } from "./useProviderWorkspaceSnapshotRefresh";
import { getProviderStatusMessage, hasProviderSetup } from "./ProviderStatusBanner";
import {
  modelPickerLegacySectionKey,
  modelPickerModelKey,
  modelPickerSubProviderSectionKey,
  modelPickerSubProviderTabKey,
  modelPickerTabInstanceId,
  parseModelPickerLegacySectionKey,
  parseModelPickerModelKey,
  parseModelPickerSubProviderTabKey,
} from "./modelPickerKeys";
import { rankModelPickerSearch } from "@t3tools/client-runtime/model-search";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxSearchInput,
  ComboboxItem,
  ComboboxListVirtualized,
} from "../ui/combobox";
import { ModelEsque } from "./providerIconUtils";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { registerModelPickerContent } from "../../modelPickerVisibility";
import { primaryServerKeybindingsAtom } from "../../state/server";
import {
  modelPickerJumpCommandForIndex,
  modelPickerJumpIndexFromCommand,
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from "../../keybindings";
import { useNowAfterDeadlines } from "~/hooks/useDeadline";
import { useEnvironmentModelShortcuts, useToggleModelFavorite } from "~/hooks/useModelShortcuts";
import { useClientSettings, useEnvironmentModelPreferences } from "~/hooks/useSettings";
import { analyzeInstanceSubProviders, hasProviderDisplay } from "./modelPickerSubProviders";
import { announce } from "~/lib/announce";
import { cn } from "~/lib/utils";
import { getVirtualizedScrollFadeClassName } from "../ui/scroll-area";
import { TooltipProvider } from "../ui/tooltip";
import { InlineButton } from "../ui/button";
import { Badge } from "../ui/badge";
import {
  isProviderInstancePickerReady,
  isProviderInstancePickerVisible,
  resolveProviderInstanceInitials,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { providerModelKey, sortProviderModelItems } from "@t3tools/client-runtime/model-ordering";
import { hasRuntimeModelCatalog } from "../../providerModels";

type ModelPickerItem = {
  slug: string;
  name: string;
  shortName?: string;
  subProvider?: string;
  badge?: "new";
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  instanceDisplayName: string;
  instanceAccentColor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  continuationGroupKey?: string | undefined;
  isLegacy?: boolean | undefined;
  notice?: string;
  isUnavailable?: boolean | undefined;
};

export function resolveModelPickerSelectedModel(input: {
  driverKind: ProviderDriverKind | undefined;
  model: string;
  options: ReadonlyArray<ModelEsque>;
}) {
  if (input.driverKind === "antigravity" && input.model === ANTIGRAVITY_DEFAULT_MODEL) {
    const availableModels = input.options.filter(
      (option) => option.slug !== ANTIGRAVITY_DEFAULT_MODEL && !option.isUnavailable,
    );
    return (
      availableModels.find((option) => option.aliases?.includes(ANTIGRAVITY_DEFAULT_MODEL)) ??
      availableModels.find((option) => option.isDefault)
    );
  }
  return input.options.find((option) => option.slug === input.model);
}

function shouldIncludeModelPickerOption(input: {
  readonly entry: ProviderInstanceEntry;
  readonly option: ModelEsque;
  readonly activeInstanceId: ProviderInstanceId;
  readonly activeModel: string;
}): boolean {
  if (input.entry.driverKind === "antigravity" && input.option.slug === ANTIGRAVITY_DEFAULT_MODEL) {
    return false;
  }
  if (isProviderInstancePickerReady(input.entry)) return true;
  return (
    input.entry.enabled &&
    hasRuntimeModelCatalog(input.entry.driverKind) &&
    input.entry.instanceId === input.activeInstanceId &&
    input.option.slug === input.activeModel &&
    input.option.isUnavailable === true
  );
}

function shouldOfferModelPickerSetup(
  entry: ProviderInstanceEntry,
  options: ReadonlyArray<ModelEsque>,
): boolean {
  return (
    entry.enabled &&
    entry.status !== "disabled" &&
    hasProviderSetup(entry.snapshot) &&
    (!isProviderInstancePickerReady(entry) ||
      !entry.installed ||
      entry.snapshot.auth.status === "unauthenticated" ||
      !options.some((option) => !option.isUnavailable))
  );
}

function adjacentModelPickerProvider(input: {
  tabs: ReadonlyArray<ModelPickerSidebarTab>;
  selectedTabKey: string;
  direction: 1 | -1;
  disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
}): string {
  const providers: Array<string> = [
    "favorites",
    ...input.tabs
      .filter((tab) => {
        if (input.disabledInstanceIds?.has(tab.entry.instanceId)) return false;
        if (tab.kind === "subProvider") {
          return isProviderInstancePickerReady(tab.entry) && tab.unavailableReason === undefined;
        }
        return (
          isProviderInstancePickerReady(tab.entry) ||
          input.selectableUnavailableInstanceIds?.has(tab.entry.instanceId)
        );
      })
      .map((tab) => tab.key),
  ];
  const index = providers.indexOf(input.selectedTabKey);
  return providers[
    index < 0
      ? input.direction === 1
        ? 0
        : providers.length - 1
      : (index + input.direction + providers.length) % providers.length
  ]!;
}

const EMPTY_MODEL_JUMP_LABELS = new Map<string, string>();
const MODEL_LIST_ESTIMATED_ITEM_SIZE = 32;
// Rendered heights in `--spacing` units. Chrome is the search box and list padding, plus a 1px border.
const ROW_UNITS = 8;
const ROW_SEPARATOR_UNITS = 0.5;
const LIST_CHROME_UNITS = 15.5;

function ModelListSeparator() {
  return <div className="h-0.5" />;
}

function modelJumpLabelsByKey(
  modelKeys: ReadonlyArray<string>,
  keybindings: ResolvedKeybindingsConfig,
  terminalOpen: boolean,
): ReadonlyMap<string, string> {
  const shortcutLabelOptions = {
    platform: navigator.platform,
    context: { terminalFocus: false, terminalOpen, modelPickerOpen: true },
  };
  const mapping = new Map<string, string>();
  for (const [index, modelKey] of modelKeys.entries()) {
    const command = modelPickerJumpCommandForIndex(index);
    const label = command && shortcutLabelForCommand(keybindings, command, shortcutLabelOptions);
    if (label) {
      mapping.set(modelKey, label);
    }
  }
  return mapping.size > 0 ? mapping : EMPTY_MODEL_JUMP_LABELS;
}

function ModelPickerProviderNotices({
  setupEntries,
  updateRequiredNotices,
  emptyLabel,
  onRequestClose,
  onOpenProviderSetup,
}: {
  setupEntries: ReadonlyArray<ProviderInstanceEntry>;
  emptyLabel: ReactNode;
  updateRequiredNotices: ReadonlyArray<{
    instanceId: ProviderInstanceId;
    notice: string;
    canUpdateInSettings: boolean;
  }>;
  onRequestClose: (() => void) | undefined;
  onOpenProviderSetup: ((instanceId: ProviderInstanceId) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  return (
    <>
      {setupEntries.length > 0 ? (
        <div className="max-h-44 shrink-0 overflow-y-auto border-t border-border/70 p-2">
          {setupEntries.map((entry) => (
            <div key={entry.instanceId} className="px-1 py-1.5 text-xs leading-snug">
              <p className="line-clamp-3 text-muted-foreground">
                {getProviderStatusMessage(entry.snapshot, messages)}
              </p>
              <InlineButton
                className="mt-1"
                onClick={() => {
                  onRequestClose?.();
                  onOpenProviderSetup?.(entry.instanceId);
                }}
              >
                {setupEntries.length > 1
                  ? gt`Set up ${{ provider: entry.displayName }}`
                  : gt`Open provider setup`}
              </InlineButton>
            </div>
          ))}
        </div>
      ) : (
        <ComboboxEmpty className="empty:h-0">{emptyLabel}</ComboboxEmpty>
      )}
      {updateRequiredNotices.map(({ instanceId, notice, canUpdateInSettings }) => (
        <p
          key={instanceId}
          className="shrink-0 border-t border-border/70 px-3 py-2 text-xs leading-snug text-muted-foreground"
        >
          {notice}
          {canUpdateInSettings ? (
            <>
              {" "}
              <InlineButton
                onClick={() => {
                  onRequestClose?.();
                  void navigate({ to: "/settings/providers" });
                }}
              >
                <T>Provider settings</T>
              </InlineButton>
            </>
          ) : null}
        </p>
      ))}
    </>
  );
}

function ModelPickerList({
  listRef,
  itemKeys,
  extraData,
  renderItem,
}: {
  listRef: RefObject<LegendListRef | null>;
  itemKeys: ReadonlyArray<string>;
  extraData: unknown;
  renderItem: (props: { item: string; index: number }) => ReactNode;
}) {
  const gt = useGT();
  const [showTopScrollFade, setShowTopScrollFade] = useState(false);
  const [showBottomScrollFade, setShowBottomScrollFade] = useState(false);
  const updateScrollFades = () => {
    const metrics = listRef.current?.getState();
    if (!metrics) return;
    setShowTopScrollFade(!metrics.isAtStart);
    setShowBottomScrollFade(!metrics.isAtEnd);
  };
  const scrollRef = useLegendListRef(listRef, updateScrollFades);

  return (
    <div
      className={cn(
        "relative min-h-0 overflow-hidden pr-px",
        itemKeys.length > 0 ? "flex-1" : "h-0",
      )}
    >
      <ComboboxListVirtualized aria-label={gt`Models`}>
        <LegendList<string>
          ref={scrollRef}
          data={itemKeys}
          extraData={extraData}
          keyExtractor={(modelKey) => modelKey}
          renderItem={renderItem}
          estimatedItemSize={MODEL_LIST_ESTIMATED_ITEM_SIZE}
          drawDistance={480}
          recycleItems
          contentContainerClassName="pl-2 pr-px"
          ItemSeparatorComponent={ModelListSeparator}
          onLayout={updateScrollFades}
          onScroll={updateScrollFades}
          onReady={updateScrollFades}
          className={cn(
            "scrollbar-gutter-stable h-full overflow-x-hidden overscroll-y-contain py-1.5 [&::-webkit-scrollbar-track]:my-2",
            getVirtualizedScrollFadeClassName({
              top: showTopScrollFade,
              bottom: showBottomScrollFade,
            }),
          )}
        />
      </ComboboxListVirtualized>
    </div>
  );
}

// Capture gives picker shortcuts priority over the composer.
function WindowKeyDownListener({ onKeyDown }: { onKeyDown: (event: KeyboardEvent) => void }) {
  const view = useOwnerWindow();
  const handleKeyDown = useEffectEvent(onKeyDown);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes a capture-phase window keydown listener for the picker's lifetime
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKeyDown(event);
    view.addEventListener("keydown", listener, true);
    return () => {
      view.removeEventListener("keydown", listener, true);
    };
  }, [view]);
  return null;
}

const EMPTY_DEADLINES: ReadonlyArray<number> = [];

export const ModelPickerContent = memo(function ModelPickerContent(props: {
  environmentId: EnvironmentId | null;
  /** Keeps the open provider tab's catalog fresh for this directory. */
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
  terminalOpen: boolean;
  onRequestClose?: () => void;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  getModelDisabledReason?: (instanceId: ProviderInstanceId, model: string) => string | null;
  getModelDisabledAction?: (
    instanceId: ProviderInstanceId,
    model: string,
  ) => ModelDisabledAction | null;
  onInstanceModelChange: (instanceId: ProviderInstanceId, model: string, pick?: ModelPick) => void;
  /** Lists the favorites this project sees: its own override of them, else the environment's. */
  projectId?: ProjectId | null;
  preferActiveProvider?: boolean;
  scopedInstanceId?: ProviderInstanceId | undefined;
  effortSliderForTab?: ComposerEffortSliderForTab;
  /** Selects a provider's saved default when the sidebar switches onto that provider. */
  onApplyProviderDefault?: (selection: ModelSelection) => void;
  /** The owning popup moves focus here when it opens (its `initialFocus`). */
  searchInputRef: RefObject<HTMLInputElement | null>;
  renderDockedLayout?: (
    modelList: ReactNode,
    slider: ModelPickerEffortSlider | null,
    sliderActions: EffortSliderActions | null,
    tabDefault: ModelPickerTabDefaultAction | null,
  ) => ReactNode;
  onPickWithoutEffort?: () => void;
  /** Right at the end of the search text moves into the popup's effort column. */
  onFocusEffort?: () => void;
  /** Closes the list column, inside the popup's fixed height. */
  listFooter?: ReactNode;
  onAddProvider?: () => void;
  /** Collapses effort-in-name model variants into one picker row per base model. */
  normalizeEffortVariants?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const {
    searchInputRef,
    keybindings: providedKeybindings,
    modelOptionsByInstance,
    instanceEntries,
    getModelDisabledReason,
    onInstanceModelChange,
    onToggleModel,
    onApplyProviderDefault,
    onRequestClose,
    onOpenProviderSetup,
    normalizeEffortVariants = false,
  } = props;
  const docked = props.renderDockedLayout !== undefined;
  const [searchQuery, setSearchQuery] = useState("");
  const modelListRef = useRef<LegendListRef | null>(null);
  const pickerContentRef = useRef<HTMLDivElement>(null);
  const view = useOwnerWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this picker's mount to global keydown handlers
  useLayoutEffect(() => registerModelPickerContent(view.document), [view]);
  const highlightedModelKeyRef = useRef<string | null>(null);
  const pendingScrollKeyRef = useRef<string | null>(null);
  const { favorites, effortSliderSupported, settings } = useEnvironmentModelShortcuts(
    props.environmentId,
    props.projectId ?? null,
  );
  const { providerModelPreferences } = useEnvironmentModelPreferences(props.environmentId);
  const hideExhaustedModelShortcuts = useClientSettings((s) => s.hideExhaustedModelShortcuts);
  const limitClockMs = useNowAfterDeadlines(
    hideExhaustedModelShortcuts
      ? exhaustedUsageResetDeadlines(instanceEntries.map((entry) => entry.snapshot))
      : EMPTY_DEADLINES,
  );
  // Bumped when a provider default is applied so the list remounts and highlights that model.
  const [highlightEpoch, setHighlightEpoch] = useState(0);
  const entryByInstanceId = new Map(instanceEntries.map((entry) => [entry.instanceId, entry]));
  const activeEntry = entryByInstanceId.get(props.activeInstanceId);
  const activeModel = resolveModelPickerSelectedModel({
    driverKind: activeEntry?.driverKind,
    model: props.model,
    options: modelOptionsByInstance.get(props.activeInstanceId) ?? [],
  });
  const activeModelSlug =
    activeModel?.slug ?? (props.model === ANTIGRAVITY_DEFAULT_MODEL ? "" : props.model);
  const includedModelsByInstance = (() => {
    const map = new Map<ProviderInstanceId, ModelEsque[]>();
    for (const [instanceId, models] of modelOptionsByInstance) {
      const entry = entryByInstanceId.get(instanceId);
      if (!entry) continue;
      const seenSlugs = new Set<string>();
      const included: ModelEsque[] = [];
      for (const model of models) {
        if (
          seenSlugs.has(model.slug) ||
          !shouldIncludeModelPickerOption({
            entry,
            option: model,
            activeInstanceId: props.activeInstanceId,
            activeModel: activeModelSlug,
          })
        ) {
          continue;
        }
        seenSlugs.add(model.slug);
        included.push(model);
      }
      map.set(instanceId, included);
    }
    return map;
  })();
  const effortIndexByInstance = (() => {
    const map = new Map<ProviderInstanceId, EffortModelIndex<ModelEsque>>();
    if (!normalizeEffortVariants) return map;
    for (const [instanceId, models] of includedModelsByInstance) {
      map.set(instanceId, buildEffortModelIndex(models));
    }
    return map;
  })();
  const canonicalSlugFor = (instanceId: ProviderInstanceId, slug: string): string =>
    effortIndexByInstance.get(instanceId)?.byRawSlug.get(slug)?.group.representativeSlug ?? slug;
  const activeCanonicalSlug = activeModelSlug
    ? canonicalSlugFor(props.activeInstanceId, activeModelSlug)
    : "";
  const activeModelKey = activeCanonicalSlug
    ? modelPickerModelKey(props.activeInstanceId, activeCanonicalSlug)
    : null;
  const selectedModelKeys = props.selectedModels?.map((selection) => {
    const entry = entryByInstanceId.get(selection.instanceId);
    const model = resolveModelPickerSelectedModel({
      driverKind: entry?.driverKind,
      model: selection.model,
      options: modelOptionsByInstance.get(selection.instanceId) ?? [],
    });
    return modelPickerModelKey(
      selection.instanceId,
      canonicalSlugFor(selection.instanceId, model?.slug ?? selection.model),
    );
  });
  const selectedModelKeySet = new Set(
    selectedModelKeys ?? (activeModelKey ? [activeModelKey] : []),
  );
  const activeInstanceHasSelectableUnavailableModel =
    activeEntry !== undefined &&
    (modelOptionsByInstance.get(props.activeInstanceId) ?? []).some((option) =>
      shouldIncludeModelPickerOption({
        entry: activeEntry,
        option,
        activeInstanceId: props.activeInstanceId,
        activeModel: activeModelSlug,
      }),
    ) &&
    !isProviderInstancePickerReady(activeEntry);
  const activeInstanceNeedsSetup =
    onOpenProviderSetup !== undefined &&
    activeEntry !== undefined &&
    shouldOfferModelPickerSetup(
      activeEntry,
      modelOptionsByInstance.get(props.activeInstanceId) ?? [],
    );
  const subProviderDisplay = useClientSettings((settings) => settings.modelPickerProviderDisplay);
  const splitSubProviders = useClientSettings((settings) => settings.modelPickerSplitSubProviders);
  const openingProviderTabKey =
    (splitSubProviders
      ? openingSubscriptionTabKey({
          entry: activeEntry,
          options: modelOptionsByInstance.get(props.activeInstanceId) ?? [],
          model: activeModelSlug,
          hidden: settings?.modelPickerTabs?.hidden,
        })
      : null) ?? props.activeInstanceId;
  const [selectedTabKey, setSelectedTabKey] = useState<string>(() => {
    if (
      props.preferActiveProvider ||
      props.lockedProvider !== null ||
      activeInstanceHasSelectableUnavailableModel ||
      activeInstanceNeedsSetup
    ) {
      return openingProviderTabKey;
    }
    const hasPickableFavorite = favorites.some((favorite) => {
      const entry = entryByInstanceId.get(favorite.provider);
      return (
        entry !== undefined &&
        !(
          hideExhaustedModelShortcuts &&
          isModelUsageExhausted(entry.snapshot, favorite.model, limitClockMs)
        ) &&
        (modelOptionsByInstance.get(favorite.provider) ?? []).some(
          (option) =>
            option.slug === favorite.model &&
            shouldIncludeModelPickerOption({
              entry,
              option,
              activeInstanceId: props.activeInstanceId,
              activeModel: activeModelSlug,
            }),
        )
      );
    });
    return hasPickableFavorite ? "favorites" : openingProviderTabKey;
  });
  const selectedInstanceId = modelPickerTabInstanceId(selectedTabKey);
  const { scanning: workspaceModelsScanning } = useProviderWorkspaceSnapshotRefresh({
    environmentId: props.environmentId,
    gitCwd: props.workspaceCwd ?? null,
    instanceId: selectedInstanceId === "favorites" ? undefined : selectedInstanceId,
  });
  const tabDriver =
    selectedInstanceId === "favorites"
      ? null
      : (entryByInstanceId.get(selectedInstanceId)?.driverKind ?? null);
  const selectedSubscription = parseModelPickerSubProviderTabKey(selectedTabKey);
  const effort = props.effortSliderForTab?.(
    tabDriver && {
      driver: tabDriver,
      subscriptionTabId: selectedSubscription
        ? modelPickerTabId(selectedSubscription.instanceId, selectedSubscription.subProviderKey)
        : null,
    },
  );
  const slider = effort?.slider ?? null;
  const rawFavoritesSet = new Set(
    favorites.map((fav) => providerModelKey(fav.provider, fav.model)),
  );
  const favoritesSet = new Set(
    favorites.map((fav) =>
      providerModelKey(fav.provider, canonicalSlugFor(fav.provider, fav.model)),
    ),
  );
  const activeEffortGroup = activeModelSlug
    ? (effortIndexByInstance.get(props.activeInstanceId)?.byRawSlug.get(activeModelSlug)?.group ??
      null)
    : null;
  const activeIsLegacy = activeEffortGroup ? activeEffortGroup.isLegacy : activeModel?.isLegacy;
  const [expandedLegacyTabs, setExpandedLegacyTabs] = useState(
    () =>
      new Set<string>(
        activeIsLegacy &&
          !favoritesSet.has(providerModelKey(props.activeInstanceId, activeCanonicalSlug))
          ? [selectedTabKey]
          : [],
      ),
  );
  // The thread's backend opens expanded, so its models show without a click.
  const [expandedSubProviderKeys, setExpandedSubProviderKeys] = useState(
    () =>
      new Set<string>(
        activeModel?.subProvider
          ? [modelPickerSubProviderSectionKey(props.activeInstanceId, activeModel.subProvider)]
          : [],
      ),
  );
  const serverKeybindings = useAtomValue(primaryServerKeybindingsAtom);
  const keybindings = providedKeybindings ?? serverKeybindings;
  const [searchHeight, setSearchHeight] = useState(0);
  const toggleFavorite = useToggleModelFavorite(props.environmentId, props.projectId ?? null);
  const favoriteByKey = new Map(
    favorites.map((favorite) => [providerModelKey(favorite.provider, favorite.model), favorite]),
  );

  const handleToggleFavorite = (instanceId: ProviderInstanceId, modelSlug: string) => {
    const group = effortIndexByInstance.get(instanceId)?.byRawSlug.get(modelSlug)?.group;
    if (!group) {
      toggleFavorite(instanceId, modelSlug);
      return;
    }
    const favoritedMemberSlugs = group.variants
      .map((variant) => variant.slug)
      .filter((slug) => rawFavoritesSet.has(providerModelKey(instanceId, slug)));
    if (favoritedMemberSlugs.length > 0) {
      for (const slug of favoritedMemberSlugs) {
        toggleFavorite(instanceId, slug);
      }
      return;
    }
    const preferredSlug =
      instanceId === props.activeInstanceId &&
      group.variants.some((variant) => variant.slug === activeModelSlug)
        ? activeModelSlug
        : group.representativeSlug;
    toggleFavorite(instanceId, preferredSlug);
  };

  const focusSearchInput = () => {
    searchInputRef.current?.focus({ preventScroll: true });
  };

  const handleSelectInstance = (tabKey: string) => {
    const subTab = parseModelPickerSubProviderTabKey(tabKey);
    const nextInstanceId = modelPickerTabInstanceId(tabKey);
    const subscriptionKeyOf = (instanceId: ProviderInstanceId, model: string) => {
      const entry = instanceEntries.find((candidate) => candidate.instanceId === instanceId);
      return entry
        ? analyzeInstanceSubProviders({
            models: modelOptionsByInstance.get(instanceId) ?? [],
            instanceDisplayName: entry.displayName,
            declaredSubProviders: entry.snapshot.subProviders,
          }).bySlug.get(model)?.key
        : undefined;
    };
    const selection =
      props.selectedModels !== undefined || !onApplyProviderDefault
        ? null
        : providerDefaultForSwitch({
            nextInstanceId,
            activeInstanceId: props.activeInstanceId,
            ...(subTab
              ? {
                  subscription: {
                    defaultSelection: modelPickerTabDefault(
                      settings,
                      modelPickerTabId(subTab.instanceId, subTab.subProviderKey),
                    ),
                    listsActiveModel:
                      subTab.instanceId === props.activeInstanceId &&
                      subscriptionKeyOf(subTab.instanceId, activeModelSlug) ===
                        subTab.subProviderKey,
                  },
                }
              : {}),
            preferences: providerModelPreferences,
            isSelectable: (candidateInstanceId, model) => {
              const entry = entryByInstanceId.get(candidateInstanceId);
              const options = modelOptionsByInstance.get(candidateInstanceId) ?? [];
              const option = options.find((candidate) => candidate.slug === model);
              if (!entry || !option) return false;
              if (
                !shouldIncludeModelPickerOption({
                  entry,
                  option,
                  activeInstanceId: props.activeInstanceId,
                  activeModel: activeModelSlug,
                })
              ) {
                return false;
              }
              if (
                subTab &&
                subscriptionKeyOf(candidateInstanceId, model) !== subTab.subProviderKey
              ) {
                return false;
              }
              return !getModelDisabledReason?.(candidateInstanceId, model);
            },
          });
    if (selection) {
      const option = (modelOptionsByInstance.get(selection.instanceId) ?? []).find(
        (candidate) => candidate.slug === selection.model,
      );
      if (option?.isLegacy) {
        setExpandedLegacyTabs((expanded) => {
          if (expanded.has(tabKey)) return expanded;
          const next = new Set(expanded);
          next.add(tabKey);
          return next;
        });
      }
      if (option?.subProvider && !subTab) {
        const key = modelPickerSubProviderSectionKey(selection.instanceId, option.subProvider);
        setExpandedSubProviderKeys((expanded) => {
          if (expanded.has(key)) return expanded;
          const next = new Set(expanded);
          next.add(key);
          return next;
        });
      }
      pendingScrollKeyRef.current = modelPickerModelKey(
        selection.instanceId,
        canonicalSlugFor(selection.instanceId, selection.model),
      );
      // Enter follows the highlighted row. Pin it until the remounted list highlights the default.
      highlightedModelKeyRef.current = pendingScrollKeyRef.current;
      setHighlightEpoch((epoch) => epoch + 1);
      onApplyProviderDefault?.(selection);
    }
    setSelectedTabKey(tabKey);
    // Focusing the search on touch raises the on-screen keyboard on every provider tap.
    if (view.matchMedia("(pointer: coarse)").matches) return;
    view.requestAnimationFrame(() => {
      focusSearchInput();
    });
  };

  const toggleLegacySection = (tabKey: string) => {
    setExpandedLegacyTabs((expanded) => {
      const next = new Set(expanded);
      if (next.has(tabKey)) {
        next.delete(tabKey);
      } else {
        next.add(tabKey);
      }
      return next;
    });
  };

  const toggleSubProviderSection = (key: string) => {
    setExpandedSubProviderKeys((expanded) => {
      const next = new Set(expanded);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };

  const handleModelSelect = (
    modelSlug: string,
    instanceId: ProviderInstanceId,
    additive = false,
  ): string | null => {
    const group = effortIndexByInstance.get(instanceId)?.byRawSlug.get(modelSlug)?.group;
    const targetSlug = (() => {
      if (!group) return modelSlug;
      if (
        instanceId === props.activeInstanceId &&
        group.variants.some((variant) => variant.slug === activeModelSlug)
      ) {
        return activeModelSlug;
      }
      if (selectedInstanceId === "favorites") {
        const favoritedVariant = group.variants.find((variant) =>
          rawFavoritesSet.has(providerModelKey(instanceId, variant.slug)),
        );
        if (favoritedVariant) return favoritedVariant.slug;
      }
      return group.representativeSlug;
    })();
    if (getModelDisabledReason?.(instanceId, targetSlug)) {
      return null;
    }
    const options = modelOptionsByInstance.get(instanceId);
    if (!options) {
      return null;
    }
    const entry = entryByInstanceId.get(instanceId);
    if (!entry) {
      return null;
    }
    const resolvedModel = resolveSelectableModel(entry.driverKind, targetSlug, options);
    if (!resolvedModel) return null;
    // A favorite opens at its saved effort, whether it is picked alone or added to several models.
    const savedOptions = effortSliderSupported
      ? favoriteByKey.get(providerModelKey(instanceId, resolvedModel))?.options
      : undefined;
    const pick = savedOptions?.length ? { options: savedOptions } : undefined;
    if (additive && onToggleModel) {
      onToggleModel(instanceId, resolvedModel, pick);
      return resolvedModel;
    }
    onInstanceModelChange(instanceId, resolvedModel, pick);
    // The search box keeps focus rather than the effort column when the pick brought its own
    // effort, and while the slider is up, since the person is steering from there.
    if (pick || slider) focusSearchInput();
    else props.onPickWithoutEffort?.();
    return resolvedModel;
  };

  const modelJumpShortcutContext = {
    terminalFocus: false,
    terminalOpen: props.terminalOpen,
    modelPickerOpen: true,
  } as const;
  const lockedProvider = props.lockedProvider;
  const lockedContinuationGroupKey = props.lockedContinuationGroupKey;
  const canOpenProviderSetup = onOpenProviderSetup !== undefined;

  const matchesLockedProvider = (
    entry: Pick<ProviderInstanceEntry, "driverKind" | "continuationGroupKey">,
  ): boolean => {
    if (lockedProvider === null) return true;
    if (entry.driverKind !== lockedProvider) return false;
    if (!lockedContinuationGroupKey) return true;
    return entry.continuationGroupKey === lockedContinuationGroupKey;
  };

  const selectableUnavailableInstanceIds = (() => {
    const instanceIds = new Set<ProviderInstanceId>();
    if (activeInstanceHasSelectableUnavailableModel) {
      instanceIds.add(props.activeInstanceId);
    }
    if (canOpenProviderSetup) {
      for (const entry of instanceEntries) {
        if (
          shouldOfferModelPickerSetup(entry, modelOptionsByInstance.get(entry.instanceId) ?? [])
        ) {
          instanceIds.add(entry.instanceId);
        }
      }
    }
    return instanceIds.size > 0 ? instanceIds : undefined;
  })();

  const flatModels = (() => {
    const out: ModelPickerItem[] = [];
    for (const [instanceId, models] of includedModelsByInstance) {
      const entry = entryByInstanceId.get(instanceId);
      if (!entry) {
        continue;
      }
      const instanceMeta = {
        instanceId,
        driverKind: entry.driverKind,
        instanceDisplayName: entry.displayName,
        ...(entry.accentColor ? { instanceAccentColor: entry.accentColor } : {}),
        ...(entry.acpRegistryAgentId ? { acpRegistryAgentId: entry.acpRegistryAgentId } : {}),
        ...(entry.acpRegistryIconUrl ? { acpRegistryIconUrl: entry.acpRegistryIconUrl } : {}),
        ...(entry.continuationGroupKey ? { continuationGroupKey: entry.continuationGroupKey } : {}),
      };
      const effortIndex = effortIndexByInstance.get(instanceId);
      if (effortIndex) {
        for (const normalized of effortIndex.entries) {
          if (normalized.kind === "group") {
            const { group } = normalized;
            const hasNewBadge = group.variants.some((variant) => variant.model.badge === "new");
            const isUnavailable = group.variants.every(
              (variant) => variant.model.isUnavailable === true,
            );
            out.push({
              slug: group.representativeSlug,
              name: group.displayName,
              ...(group.subProvider ? { subProvider: group.subProvider } : {}),
              ...(hasNewBadge ? { badge: "new" as const } : {}),
              ...(group.isLegacy ? { isLegacy: true } : {}),
              ...(group.defaultVariant.model.notice
                ? { notice: group.defaultVariant.model.notice }
                : {}),
              ...(isUnavailable ? { isUnavailable: true } : {}),
              ...instanceMeta,
            });
          } else {
            const { model } = normalized;
            out.push({
              slug: model.slug,
              name: model.name,
              ...(model.shortName ? { shortName: model.shortName } : {}),
              ...(model.subProvider ? { subProvider: model.subProvider } : {}),
              ...(model.badge ? { badge: model.badge } : {}),
              ...(model.isLegacy ? { isLegacy: true } : {}),
              ...(model.notice ? { notice: model.notice } : {}),
              ...(model.isUnavailable ? { isUnavailable: true } : {}),
              ...instanceMeta,
            });
          }
        }
        continue;
      }
      for (const model of models) {
        out.push({
          slug: model.slug,
          name: model.name,
          ...(model.shortName ? { shortName: model.shortName } : {}),
          ...(model.subProvider ? { subProvider: model.subProvider } : {}),
          ...(model.badge ? { badge: model.badge } : {}),
          ...(model.isLegacy ? { isLegacy: true } : {}),
          ...(model.notice ? { notice: model.notice } : {}),
          ...(model.isUnavailable ? { isUnavailable: true } : {}),
          ...instanceMeta,
        });
      }
    }
    return out;
  })();

  const isFavoriteHiddenByLimit = (instanceId: ProviderInstanceId, slug: string) =>
    hideExhaustedModelShortcuts &&
    isModelUsageExhausted(entryByInstanceId.get(instanceId)?.snapshot, slug, limitClockMs);

  const subProvidersByInstance = new Map(
    instanceEntries.flatMap((entry) =>
      entry.snapshot.subProviders?.length
        ? [[entry.instanceId, entry.snapshot.subProviders] as const]
        : [],
    ),
  );
  const subProviderSummaryByInstance = new Map(
    instanceEntries.map((entry) => [
      entry.instanceId,
      analyzeInstanceSubProviders({
        models: flatModels.filter((model) => model.instanceId === entry.instanceId),
        instanceDisplayName: entry.displayName,
        declaredSubProviders: entry.snapshot.subProviders,
      }),
    ]),
  );
  const splitInstanceIds = new Set(
    splitSubProviders
      ? instanceEntries
          .filter(
            (entry) =>
              isProviderInstancePickerReady(entry) &&
              subProviderSummaryByInstance.get(entry.instanceId)?.isMultiSubProvider === true,
          )
          .map((entry) => entry.instanceId)
      : [],
  );
  const isLocked = lockedProvider !== null;
  const isSearching = searchQuery.trim().length > 0;
  // Fit the tallest tab so switching tabs never resizes the popup and moves the rail under the cursor.
  const tallestTabUnits = (() => {
    const unitsByTab = new Map<string, number>();
    const addRow = (tab: string) => {
      const previous = unitsByTab.get(tab);
      unitsByTab.set(
        tab,
        previous === undefined ? ROW_UNITS : previous + ROW_SEPARATOR_UNITS + ROW_UNITS,
      );
    };
    const tabsWithLegacyRow = new Set<string>();
    for (const model of flatModels) {
      if (!matchesLockedProvider(model)) continue;
      const isFavorite = favoritesSet.has(providerModelKey(model.instanceId, model.slug));
      if (isFavorite && !isFavoriteHiddenByLimit(model.instanceId, model.slug)) addRow("favorites");
      const splitSubProvider = splitInstanceIds.has(model.instanceId)
        ? subProviderSummaryByInstance.get(model.instanceId)?.bySlug.get(model.slug)
        : undefined;
      const targetTabs = [
        model.instanceId,
        ...(splitSubProvider
          ? [modelPickerSubProviderTabKey(model.instanceId, splitSubProvider.key)]
          : []),
      ];
      for (const targetTab of targetTabs) {
        if (model.isLegacy && !isFavorite) {
          tabsWithLegacyRow.add(targetTab);
        } else {
          addRow(targetTab);
        }
      }
    }
    for (const tab of tabsWithLegacyRow) addRow(tab);
    for (const [instanceId, subProviders] of subProvidersByInstance) {
      for (const _subProvider of subProviders) addRow(instanceId);
    }
    return Math.max(0, ...unitsByTab.values());
  })();
  const lockedDisabledInstanceIds = (() => {
    if (!isLocked) {
      return undefined;
    }
    const disabled = new Set<ProviderInstanceId>();
    for (const entry of instanceEntries) {
      if (!matchesLockedProvider(entry)) {
        disabled.add(entry.instanceId);
      }
    }
    return disabled;
  })();
  const sidebarInstanceEntries = (() => {
    const enabledEntries = instanceEntries.filter(isProviderInstancePickerVisible);
    if (!isLocked) {
      return enabledEntries;
    }
    const available: ProviderInstanceEntry[] = [];
    const disabled: ProviderInstanceEntry[] = [];
    for (const entry of enabledEntries) {
      if (matchesLockedProvider(entry)) {
        available.push(entry);
      } else {
        disabled.push(entry);
      }
    }
    return [...available, ...disabled];
  })();
  const sidebarTabs = arrangeModelPickerTabs(
    stockModelPickerTabs(sidebarInstanceEntries, (entry) =>
      splitInstanceIds.has(entry.instanceId)
        ? subProviderSummaryByInstance.get(entry.instanceId)
        : undefined,
    ),
    settings?.modelPickerTabs,
    lockedDisabledInstanceIds,
  );
  const sidebarTabByKey = new Map(sidebarTabs.map((tab) => [tab.key, tab] as const));
  const effectiveSelectedTabKey =
    selectedTabKey === "favorites" || sidebarTabByKey.has(selectedTabKey)
      ? selectedTabKey
      : selectedInstanceId !== "favorites" && sidebarTabByKey.has(selectedInstanceId)
        ? selectedInstanceId
        : ((selectedSubscription === null
            ? undefined
            : sidebarTabs.find((tab) => tab.entry.instanceId === selectedInstanceId)?.key) ??
          selectedTabKey);
  const selectedSubProviderTab = parseModelPickerSubProviderTabKey(effectiveSelectedTabKey);
  const effectiveSelectedInstanceId = modelPickerTabInstanceId(effectiveSelectedTabKey);
  // A provider tab is a filter, so a search keeps to it and the rail stays to leave it by.
  const showSidebar = (!isSearching || selectedSubProviderTab !== null) && sidebarTabs.length > 0;
  const isInSelectedSubProvider = (model: ModelPickerItem) =>
    selectedSubProviderTab === null ||
    (model.instanceId === selectedSubProviderTab.instanceId &&
      subProviderSummaryByInstance.get(model.instanceId)?.bySlug.get(model.slug)?.key ===
        selectedSubProviderTab.subProviderKey);
  const selectedTabListsActiveModel =
    effectiveSelectedInstanceId === props.activeInstanceId &&
    (selectedSubProviderTab === null ||
      subProviderSummaryByInstance.get(props.activeInstanceId)?.bySlug.get(activeModelSlug)?.key ===
        selectedSubProviderTab.subProviderKey);
  const tabDefault = useModelPickerTabDefault({
    environmentId: props.environmentId,
    tab: selectedTabListsActiveModel ? sidebarTabByKey.get(effectiveSelectedTabKey) : undefined,
    selection: effort?.actions?.selection ?? null,
  });
  const instanceOrder = instanceEntries.map((entry) => entry.instanceId);

  const filteredModels = (() => {
    let result = flatModels;

    if (searchQuery.trim()) {
      const candidates = result.filter(
        (m) => matchesLockedProvider(m) && isInSelectedSubProvider(m),
      );
      return rankModelPickerSearch(candidates, searchQuery, (model) => ({
        name: model.name,
        slug: model.slug,
        ...(model.shortName ? { shortName: model.shortName } : {}),
        ...(model.subProvider ? { subProvider: model.subProvider } : {}),
        driverKind: model.driverKind,
        providerDisplayName: model.instanceDisplayName,
        isFavorite: favoritesSet.has(providerModelKey(model.instanceId, model.slug)),
      }));
    }

    if (lockedProvider !== null) {
      result = result.filter((m) => matchesLockedProvider(m));
    }

    if (effectiveSelectedTabKey === "favorites") {
      result = result.filter(
        (m) =>
          favoritesSet.has(providerModelKey(m.instanceId, m.slug)) &&
          !isFavoriteHiddenByLimit(m.instanceId, m.slug),
      );
    } else if (selectedSubProviderTab) {
      result = result.filter(isInSelectedSubProvider);
    } else {
      result = result.filter((m) => m.instanceId === effectiveSelectedInstanceId);
    }

    return sortProviderModelItems(result, {
      favoriteModelKeys: favoritesSet,
      groupFavorites: effectiveSelectedTabKey !== "favorites",
      // Favorites keep the order the person gave them.
      ...(effectiveSelectedTabKey === "favorites"
        ? { explicitOrder: [...favoriteByKey.keys()] }
        : {}),
      instanceOrder: effectiveSelectedTabKey === "favorites" ? instanceOrder : [],
    });
  })();

  const hiddenExhaustedFavoritesCount =
    effectiveSelectedTabKey === "favorites" && !isSearching && hideExhaustedModelShortcuts
      ? flatModels.filter(
          (m) =>
            matchesLockedProvider(m) &&
            favoritesSet.has(providerModelKey(m.instanceId, m.slug)) &&
            isFavoriteHiddenByLimit(m.instanceId, m.slug),
        ).length
      : 0;

  const legacySection = (() => {
    if (isSearching || effectiveSelectedTabKey === "favorites") {
      return null;
    }
    const currentModels: ModelPickerItem[] = [];
    const legacyModels: ModelPickerItem[] = [];
    for (const model of filteredModels) {
      const isLegacy =
        model.isLegacy && !favoritesSet.has(providerModelKey(model.instanceId, model.slug));
      (isLegacy ? legacyModels : currentModels).push(model);
    }
    if (legacyModels.length === 0) {
      return null;
    }
    return {
      key: modelPickerLegacySectionKey(effectiveSelectedTabKey),
      currentModels,
      legacyModels,
      isExpanded: expandedLegacyTabs.has(effectiveSelectedTabKey),
    };
  })();

  // A provider whose models run on several backends, such as fx, lists each
  // backend as a collapsible heading. Search, Favorites, and split sub-provider tabs stay flat.
  const subProviderSections = (() => {
    const subProviders =
      isSearching || effectiveSelectedTabKey === "favorites" || selectedSubProviderTab !== null
        ? undefined
        : subProvidersByInstance.get(effectiveSelectedInstanceId as ProviderInstanceId);
    if (!subProviders || effectiveSelectedInstanceId === "favorites") return null;
    const { ungrouped, groups } = groupModelsBySubProvider(
      filteredModels,
      subProviders,
      (model) => model.subProvider,
    );
    return {
      ungrouped,
      sections: groups.map(({ subProvider, models }) => {
        const key = modelPickerSubProviderSectionKey(effectiveSelectedInstanceId, subProvider.name);
        return {
          key,
          name: subProvider.name,
          unavailableReason: subProvider.unavailableReason,
          models,
          isExpanded: expandedSubProviderKeys.has(key),
        };
      }),
    };
  })();
  const subProviderSectionByKey = new Map(
    subProviderSections?.sections.map((section) => [section.key, section] as const),
  );

  const visibleModels = (() => {
    if (subProviderSections) {
      return [
        ...subProviderSections.ungrouped,
        ...subProviderSections.sections.flatMap((section) =>
          section.isExpanded ? section.models : [],
        ),
      ];
    }
    if (!legacySection) {
      return filteredModels;
    }
    return [
      ...legacySection.currentModels,
      ...(legacySection.isExpanded ? legacySection.legacyModels : []),
    ];
  })();

  const selectedEntry =
    effectiveSelectedInstanceId === "favorites"
      ? undefined
      : entryByInstanceId.get(effectiveSelectedInstanceId);
  const providerSetupEntries =
    !isSearching && canOpenProviderSetup
      ? instanceEntries.filter(
          (entry) =>
            matchesLockedProvider(entry) &&
            shouldOfferModelPickerSetup(
              entry,
              modelOptionsByInstance.get(entry.instanceId) ?? [],
            ) &&
            (selectedEntry
              ? entry.instanceId === selectedEntry.instanceId
              : filteredModels.length === 0),
        )
      : [];

  const updateRequiredNotices = instanceEntries.flatMap((entry) => {
    const shown = isSearching
      ? matchesLockedProvider(entry)
      : entry.instanceId === selectedEntry?.instanceId;
    const notice = shown
      ? formatProviderUpdateRequiredNotice(entry.snapshot, searchQuery, messages, locale)
      : null;
    return notice
      ? [
          {
            instanceId: entry.instanceId,
            notice,
            canUpdateInSettings: !providerUpdateChannelLags(entry.snapshot, searchQuery),
          },
        ]
      : [];
  });

  const modelJumpModelKeys = visibleModels
    .filter((model) => !getModelDisabledReason?.(model.instanceId, model.slug))
    .slice(0, MODEL_PICKER_JUMP_KEYBINDING_COMMANDS.length)
    .map((model) => modelPickerModelKey(model.instanceId, model.slug));
  const allItemKeys = ((): string[] => [
    ...flatModels.map((model) => modelPickerModelKey(model.instanceId, model.slug)),
    ...new Set([
      ...flatModels
        .filter((model) => model.isLegacy)
        .map((model) => modelPickerLegacySectionKey(model.instanceId)),
      ...(legacySection ? [legacySection.key] : []),
    ]),
    ...[...subProvidersByInstance].flatMap(([instanceId, subProviders]) =>
      subProviders.map((subProvider) =>
        modelPickerSubProviderSectionKey(instanceId, subProvider.name),
      ),
    ),
  ])();
  const filteredItemKeys = ((): string[] => {
    const keyOf = (model: ModelPickerItem) => modelPickerModelKey(model.instanceId, model.slug);
    if (subProviderSections) {
      return [
        ...subProviderSections.ungrouped.map(keyOf),
        ...subProviderSections.sections.flatMap((section) => [
          section.key,
          ...(section.isExpanded ? section.models.map(keyOf) : []),
        ]),
      ];
    }
    const modelKeys = visibleModels.map(keyOf);
    // The toggle trails the list, so expanding it reveals older models above it.
    return legacySection ? [...modelKeys, legacySection.key] : modelKeys;
  })();
  const filteredModelByKey = ((): ReadonlyMap<string, ModelPickerItem> =>
    new Map(
      visibleModels.map(
        (model) => [modelPickerModelKey(model.instanceId, model.slug), model] as const,
      ),
    ))();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the provider default into the virtualized list once that provider's tab renders it
  useEffect(() => {
    const key = pendingScrollKeyRef.current;
    if (key === null) return;
    const index = filteredItemKeys.indexOf(key);
    pendingScrollKeyRef.current = null;
    if (index < 0) return;
    void modelListRef.current?.scrollIndexIntoView?.({ index, animated: false });
  }, [filteredItemKeys, modelListRef, pendingScrollKeyRef]);

  const modelJumpLabelByKey = modelJumpLabelsByKey(
    modelJumpModelKeys,
    keybindings,
    props.terminalOpen,
  );
  const badgedInstanceIds = new Set(
    instanceEntries
      .filter((entry) => shouldShowInstanceBadge(entry, instanceEntries))
      .map((entry) => entry.instanceId),
  );
  const badgeTextByInstanceId = new Map(
    instanceEntries
      .filter((entry) => badgedInstanceIds.has(entry.instanceId))
      .map(
        (entry) =>
          [entry.instanceId, resolveProviderInstanceInitials(entry, instanceEntries)] as const,
      ),
  );
  const favoriteEffortLabels = new Map<string, string>();
  if (effortSliderSupported) {
    for (const model of visibleModels) {
      const saved = favoriteByKey.get(providerModelKey(model.instanceId, model.slug))?.options;
      if (!saved?.length) continue;
      const effort = selectedEffort(
        entryByInstanceId.get(model.instanceId)?.models.find((m) => m.slug === model.slug),
        saved,
      );
      if (effort && saved.some((option) => option.id === effort.descriptorId)) {
        favoriteEffortLabels.set(modelPickerModelKey(model.instanceId, model.slug), effort.label);
      }
    }
  }
  const modelListExtraData = {
    badgedInstanceIds,
    badgeTextByInstanceId,
    favoritesSet,
    favoriteEffortLabels,
    modelJumpLabelByKey,
    activeModelKey,
    selectedModelKeySet,
    subProviderDisplay,
    splitSubProviders,
  };

  const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.keyCode === 229 ||
      isCommandPaletteOpen(view)
    ) {
      return;
    }

    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      context: modelJumpShortcutContext,
    });
    if (command === "modelPicker.previousProvider" || command === "modelPicker.nextProvider") {
      event.preventDefault();
      event.stopPropagation();
      const next = adjacentModelPickerProvider({
        tabs: sidebarTabs,
        selectedTabKey: effectiveSelectedTabKey,
        direction: command === "modelPicker.nextProvider" ? 1 : -1,
        disabledInstanceIds: lockedDisabledInstanceIds,
        selectableUnavailableInstanceIds,
      });
      setSearchQuery("");
      handleSelectInstance(next);
      const nextTab = sidebarTabByKey.get(next);
      announce(
        next === "favorites"
          ? gt`Favorites`
          : nextTab?.kind === "subProvider"
            ? subProviderTabTitle(nextTab.subProviderLabel, nextTab.entry.displayName)
            : (entryByInstanceId.get(next as ProviderInstanceId)?.displayName ?? next),
        "model-picker",
      );
      return;
    }
    const jumpIndex = modelPickerJumpIndexFromCommand(command ?? "");
    if (jumpIndex === null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    const targetModelKey = modelJumpModelKeys[jumpIndex];
    if (!targetModelKey) {
      return;
    }
    const model = parseModelPickerModelKey(targetModelKey);
    if (!model) {
      return;
    }
    const selectedSlug = handleModelSelect(model.slug, model.instanceId);
    if (selectedSlug === null) return;
    const name = flatModels.find(
      (item) => item.slug === selectedSlug && item.instanceId === model.instanceId,
    )?.name;
    announce(gt`Model: ${{ name: name ?? selectedSlug }}`, "model-picker");
  };

  const renderLayout = (modelList: ReactNode) =>
    props.renderDockedLayout
      ? props.renderDockedLayout(modelList, slider, effort?.actions ?? null, tabDefault)
      : modelList;
  return renderLayout(
    <TooltipProvider>
      <WindowKeyDownListener onKeyDown={onWindowKeyDown} />
      <div
        ref={pickerContentRef}
        className={cn(
          "relative flex w-screen flex-row overflow-hidden",
          subProviderDisplay.wide ? "max-w-128" : "max-w-90",
          docked ? "max-sm:h-56 max-sm:w-full max-sm:max-w-none" : "max-h-86.5",
        )}
        // Docked, the popup sets the height; a minimum here would overflow short windows.
        style={
          docked
            ? undefined
            : isSearching
              ? { height: searchHeight }
              : {
                  minHeight: `min(calc(var(--spacing) * ${tallestTabUnits + LIST_CHROME_UNITS} + 1px), calc(var(--spacing) * 86.5))`,
                }
        }
        data-model-picker-content="true"
      >
        {showSidebar && (
          <ModelPickerSidebar
            selectedInstanceId={effectiveSelectedTabKey}
            onSelectInstance={handleSelectInstance}
            onFocusSearch={focusSearchInput}
            instanceEntries={sidebarInstanceEntries}
            sidebarTabs={sidebarTabs}
            showGroupDividers={!settings?.modelPickerTabs?.order?.length}
            badgeTextByInstanceId={badgeTextByInstanceId}
            showFavorites
            {...(props.onAddProvider ? { onAddProvider: props.onAddProvider } : {})}
            {...(selectableUnavailableInstanceIds ? { selectableUnavailableInstanceIds } : {})}
            {...(lockedDisabledInstanceIds
              ? {
                  disabledInstanceIds: lockedDisabledInstanceIds,
                  getDisabledInstanceTooltip: (entry: ProviderInstanceEntry) =>
                    gt`${{ provider: entry.displayName }} is unavailable in this thread. Start a new thread to switch providers.`,
                }
              : {})}
          />
        )}

        <Combobox<string, boolean>
          key={highlightEpoch}
          inline
          items={allItemKeys}
          filteredItems={filteredItemKeys}
          inputValue={searchQuery}
          filter={null}
          autoHighlight
          open
          virtualized
          multiple={onToggleModel !== undefined}
          value={onToggleModel ? [...selectedModelKeySet] : activeModelKey}
          onItemHighlighted={(modelKey, eventDetails) => {
            highlightedModelKeyRef.current = typeof modelKey === "string" ? modelKey : null;
            if (eventDetails.reason === "keyboard" && eventDetails.index >= 0) {
              void modelListRef.current?.scrollIndexIntoView?.({
                index: eventDetails.index,
                animated: false,
              });
            }
          }}
          onValueChange={(value, details) => {
            const modelKey = Array.isArray(value)
              ? (value.find((key) => !selectedModelKeySet.has(key)) ??
                [...selectedModelKeySet].find((key) => !value.includes(key)))
              : value;
            if (typeof modelKey !== "string") {
              return;
            }
            const legacyInstanceId = parseModelPickerLegacySectionKey(modelKey);
            if (legacyInstanceId) {
              toggleLegacySection(legacyInstanceId);
              return;
            }
            if (subProviderSectionByKey.has(modelKey)) {
              toggleSubProviderSection(modelKey);
              return;
            }
            const model = parseModelPickerModelKey(modelKey);
            if (model) {
              handleModelSelect(
                model.slug,
                model.instanceId,
                "shiftKey" in details.event && details.event.shiftKey === true,
              );
            }
          }}
        >
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/40",
              showSidebar && "border-l border-border/70",
            )}
          >
            <ComboboxSearchInput
              ref={searchInputRef}
              placeholder={gt`Search models...`}
              value={searchQuery}
              onChange={(e) => {
                if (!isSearching) setSearchHeight(pickerContentRef.current?.offsetHeight ?? 0);
                setSearchQuery(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) {
                  (e as typeof e & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
                  e.stopPropagation();
                  return;
                }
                if (
                  slider &&
                  searchQuery.length === 0 &&
                  (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
                  !e.altKey &&
                  !e.ctrlKey &&
                  !e.metaKey &&
                  !e.shiftKey
                ) {
                  // With nothing typed there is no caret to move, so Left and Right slide.
                  (e as typeof e & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
                  e.preventDefault();
                  e.stopPropagation();
                  const step = nextEffortSliderStep(
                    slider.stops,
                    slider.activeIndex,
                    e.key === "ArrowRight" ? 1 : -1,
                  );
                  if (step !== null) slider.onSelect(step);
                  return;
                }
                if (
                  showSidebar &&
                  !e.altKey &&
                  !e.ctrlKey &&
                  !e.metaKey &&
                  ((e.key === "ArrowLeft" && !e.shiftKey && searchQuery.length === 0) ||
                    (e.key === "Tab" && e.shiftKey))
                ) {
                  const sidebar = e.currentTarget
                    .closest("[data-model-picker-content]")
                    ?.querySelector("[data-model-picker-sidebar]");
                  const button =
                    sidebar?.querySelector<HTMLButtonElement>(
                      'button[aria-pressed="true"]:not(:disabled)',
                    ) ?? sidebar?.querySelector<HTMLButtonElement>("button:not(:disabled)");
                  if (button) {
                    e.preventDefault();
                    e.stopPropagation();
                    button.focus();
                    return;
                  }
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  onRequestClose?.();
                  return;
                }
                if (
                  props.onFocusEffort &&
                  e.key === "ArrowRight" &&
                  !e.altKey &&
                  !e.ctrlKey &&
                  !e.metaKey &&
                  !e.shiftKey &&
                  e.currentTarget.selectionStart === searchQuery.length
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  // The column shows the selected model's effort, so a highlighted model is picked
                  // first, and focus then moves to that model's levels once the column shows them.
                  const focusEffort = props.onFocusEffort;
                  const highlighted = highlightedModelKeyRef.current
                    ? parseModelPickerModelKey(highlightedModelKeyRef.current)
                    : null;
                  const pickedNew =
                    highlighted !== null &&
                    highlightedModelKeyRef.current !== activeModelKey &&
                    handleModelSelect(highlighted.slug, highlighted.instanceId) !== null;
                  if (pickedNew) view.requestAnimationFrame(focusEffort);
                  else focusEffort();
                  return;
                }
                if (e.key === "Enter" && highlightedModelKeyRef.current) {
                  (e as typeof e & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
                  e.preventDefault();
                  e.stopPropagation();
                  const legacyInstanceId = parseModelPickerLegacySectionKey(
                    highlightedModelKeyRef.current,
                  );
                  if (legacyInstanceId) {
                    toggleLegacySection(legacyInstanceId);
                    return;
                  }
                  if (subProviderSectionByKey.has(highlightedModelKeyRef.current)) {
                    toggleSubProviderSection(highlightedModelKeyRef.current);
                    return;
                  }
                  const model = parseModelPickerModelKey(highlightedModelKeyRef.current);
                  if (model) {
                    handleModelSelect(model.slug, model.instanceId, e.shiftKey);
                  }
                  return;
                }
                e.stopPropagation();
              }}
              onMouseDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
            />

            <ModelPickerList
              listRef={modelListRef}
              itemKeys={filteredItemKeys}
              extraData={modelListExtraData}
              renderItem={({ item: modelKey, index }) => {
                if (legacySection?.key === modelKey) {
                  return (
                    <ComboboxItem
                      hideIndicator
                      index={index}
                      value={modelKey}
                      aria-expanded={legacySection.isExpanded}
                      className="group w-full cursor-pointer"
                    >
                      <span className="text-sm leading-snug text-muted-foreground group-hover:text-foreground group-data-highlighted:text-foreground">
                        {legacySection.isExpanded
                          ? gt({ context: "collapses the list of older models" })`Show less`
                          : gt({ context: "expands the list of older models" })`Show more`}
                      </span>
                    </ComboboxItem>
                  );
                }
                const subProviderSection = subProviderSectionByKey.get(modelKey);
                if (subProviderSection) {
                  const unavailable = subProviderSection.unavailableReason !== undefined;
                  return (
                    <ComboboxItem
                      hideIndicator
                      index={index}
                      value={modelKey}
                      disabled={unavailable}
                      aria-expanded={unavailable ? undefined : subProviderSection.isExpanded}
                      className="group w-full cursor-pointer"
                    >
                      <div className="min-w-0 flex-1 text-left">
                        <div className="flex min-w-0 items-center gap-2">
                          <div className="min-w-0 truncate text-sm font-normal leading-snug">
                            {subProviderSection.name}
                          </div>
                          {unavailable ? (
                            <Badge variant="outline" size="sm">
                              {gt({ context: "backend cannot be used right now" })`Unavailable`}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="mt-1 text-xs font-normal leading-snug text-muted-foreground">
                          {subProviderSection.unavailableReason ??
                            gt`${plural(
                              { count: subProviderSection.models.length },
                              {
                                one: part`${{ count: subProviderSection.models.length }} model`,
                                other: part`${{ count: subProviderSection.models.length }} models`,
                              },
                            )}`}
                        </div>
                      </div>
                      {unavailable ? null : (
                        <ChevronRightIcon
                          className={cn(
                            "size-4 shrink-0 transition-transform",
                            subProviderSection.isExpanded && "rotate-90",
                          )}
                        />
                      )}
                    </ComboboxItem>
                  );
                }
                const model = filteredModelByKey.get(modelKey);
                if (!model) {
                  return null;
                }
                const disabledReason =
                  getModelDisabledReason?.(model.instanceId, model.slug) ?? null;
                const disabledAction =
                  disabledReason && !model.isUnavailable
                    ? props.getModelDisabledAction?.(model.instanceId, model.slug)
                    : null;
                const instanceSummary = subProviderSummaryByInstance.get(model.instanceId);
                const resolvedSubProvider = instanceSummary?.bySlug.get(model.slug);
                const rowSubProvider =
                  (hasProviderDisplay(subProviderDisplay) || splitSubProviders) &&
                  instanceSummary?.isMultiSubProvider
                    ? (resolvedSubProvider?.label ?? model.subProvider)
                    : model.subProvider;
                const useSubProviderRowIcon =
                  splitSubProviders &&
                  instanceSummary?.isMultiSubProvider === true &&
                  resolvedSubProvider !== undefined;
                const hideSubProviderLabel = selectedSubProviderTab !== null;
                return (
                  <ModelListRow
                    key={modelKey}
                    index={index}
                    slug={model.slug}
                    name={model.name}
                    subProvider={rowSubProvider}
                    subProviderShortLabel={resolvedSubProvider?.shortLabel}
                    subProviderIconKey={useSubProviderRowIcon ? resolvedSubProvider.key : undefined}
                    showHarnessBadge={
                      effectiveSelectedTabKey === "favorites" ||
                      (isSearching && selectedSubProviderTab === null)
                    }
                    subProviderIconLabel={
                      useSubProviderRowIcon ? resolvedSubProvider.label : undefined
                    }
                    subProviderDisplay={subProviderDisplay}
                    isMultiSubProviderInstance={instanceSummary?.isMultiSubProvider}
                    hideSubProviderLabel={hideSubProviderLabel}
                    instanceId={model.instanceId}
                    driverKind={model.driverKind}
                    providerDisplayName={model.instanceDisplayName}
                    hideHarnessBranding={model.instanceId === props.scopedInstanceId}
                    providerAccentColor={model.instanceAccentColor}
                    acpRegistryAgentId={model.acpRegistryAgentId}
                    acpRegistryIconUrl={model.acpRegistryIconUrl}
                    isFavorite={favoritesSet.has(providerModelKey(model.instanceId, model.slug))}
                    favoriteEffort={favoriteEffortLabels.get(modelKey) ?? null}
                    isSelected={
                      selectedModelKeys !== undefined
                        ? selectedModelKeySet.has(modelKey)
                        : modelKey === activeModelKey
                    }
                    favoriteStarOnHover={effectiveSelectedTabKey === "favorites" && !isSearching}
                    showInstanceBadge={badgedInstanceIds.has(model.instanceId)}
                    providerBadgeText={badgeTextByInstanceId.get(model.instanceId)}
                    showNewBadge={model.badge === "new"}
                    unavailable={model.isUnavailable === true}
                    notice={model.notice}
                    jumpLabel={modelJumpLabelByKey.get(modelKey) ?? null}
                    disabledReason={disabledReason}
                    disabledAction={
                      disabledAction
                        ? {
                            ...disabledAction,
                            onClick: () => {
                              focusSearchInput();
                              disabledAction.onClick();
                            },
                          }
                        : null
                    }
                    onToggleFavorite={handleToggleFavorite}
                  />
                );
              }}
            />
            <ModelPickerProviderNotices
              setupEntries={providerSetupEntries}
              updateRequiredNotices={updateRequiredNotices}
              emptyLabel={
                effectiveSelectedTabKey === "favorites" && !isSearching ? (
                  hiddenExhaustedFavoritesCount > 0 ? (
                    gt`All favorites are at their usage limit`
                  ) : (
                    gt`No favorites yet`
                  )
                ) : workspaceModelsScanning ? (
                  gt`Searching project models...`
                ) : isSearching && selectedSubProviderTab !== null ? (
                  <>
                    {gt`No models found`}{" "}
                    <InlineButton
                      onClick={() => handleSelectInstance(selectedSubProviderTab.instanceId)}
                    >
                      {gt`Search all models`}
                    </InlineButton>
                  </>
                ) : (
                  gt`No models found`
                )
              }
              onRequestClose={onRequestClose}
              onOpenProviderSetup={onOpenProviderSetup}
            />
            {hiddenExhaustedFavoritesCount > 0 && visibleModels.length > 0 ? (
              <div
                data-testid="hidden-exhausted-favorites-notice"
                className="shrink-0 border-t border-border/50 px-3 py-1.5 text-xs text-muted-foreground"
              >
                {gt`${plural(
                  { count: hiddenExhaustedFavoritesCount },
                  {
                    one: part`${{ count: hiddenExhaustedFavoritesCount }} favorite hidden (at usage limit)`,
                    other: part`${{ count: hiddenExhaustedFavoritesCount }} favorites hidden (at usage limit)`,
                  },
                )}`}
              </div>
            ) : null}
            {props.listFooter}
          </div>
        </Combobox>
      </div>
    </TooltipProvider>,
  );
});
