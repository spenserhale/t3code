import { effortSliderIsShown, stableListKeys } from "@t3tools/client-runtime/effort-slider";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { createModelSelection } from "@t3tools/shared/model";
import { modelPickerTabSlider } from "@t3tools/shared/modelPickerTabs";
import { resolveProviderEffortSlider } from "@t3tools/shared/modelShortcuts";
import { exhaustedUsageResetDeadlines } from "@t3tools/shared/usageLimits";

import { useNowAfterDeadlines } from "~/hooks/useDeadline";
import { useEnvironmentModelShortcuts } from "~/hooks/useModelShortcuts";
import { useClientSettings } from "~/hooks/useSettings";
import { announce } from "~/lib/announce";
import type { ModelPickerEffortSlider } from "./EffortSlider";
import {
  type ComposerEffortSliderContext,
  currentEffortOf,
  findActiveComposerEffortStep,
  resolveComposerEffortSteps,
} from "./composerEffortSlider.logic";
import type { ProviderModelSelectOptions } from "./useComposerSelection";

/** The picker's shortcuts for the effort slider, shown with the selected model's effort levels. */
export interface EffortSliderActions {
  readonly selection: ModelSelection;
  /** What the settings link opens: the project's own list when it is the one in use. */
  readonly settingsTarget: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId | null;
    readonly projectOverrides: boolean;
    readonly driver: ProviderDriverKind | null;
    /** The subscription whose own slider the link edits, where the environment keeps those. */
    readonly subscriptionTabId?: string | null;
  };
}

/** The picker tab a slider is for. Null is Favorites. */
export type EffortSliderTab = {
  readonly driver: ProviderDriverKind;
  /** Set on one subscription's tab, as settings name it. */
  readonly subscriptionTabId: string | null;
} | null;

export type ComposerEffortSliderForTab = (tab: EffortSliderTab) => {
  slider: ModelPickerEffortSlider | null;
  actions: EffortSliderActions | null;
} | null;

function describeEffort(modelLabel: string, effortLabel: string | null) {
  return effortLabel === null ? modelLabel : `${modelLabel}, ${effortLabel.toLowerCase()} effort`;
}

const EMPTY_DEADLINES: ReadonlyArray<number> = [];

/**
 * The slider the composer's model picker shows for the configured steps, and the shortcuts that
 * build it. Both are null where the environment does not keep a slider, and while several models
 * are selected, since stepping would then discard that selection.
 */
export function useComposerEffortSlider(
  input: ComposerEffortSliderContext & {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId | null;
    readonly suspended: boolean;
    readonly selectedModelSelection: ModelSelection;
    /** What the provider reports a started thread runs at, which the effort control shows. */
    readonly reportedModelSelection: ModelSelection | null | undefined;
    readonly onProviderModelSelect: (
      instanceId: ModelSelection["instanceId"],
      model: string,
      options?: ProviderModelSelectOptions,
    ) => void;
  },
): ComposerEffortSliderForTab {
  const { environmentId, projectId, selectedModelSelection } = input;
  const shortcuts = useEnvironmentModelShortcuts(environmentId, projectId);
  const hideExhaustedModelShortcuts = useClientSettings((s) => s.hideExhaustedModelShortcuts);
  const limitClockMs = useNowAfterDeadlines(
    hideExhaustedModelShortcuts
      ? exhaustedUsageResetDeadlines(input.instanceEntries.map((entry) => entry.snapshot))
      : EMPTY_DEADLINES,
  );
  return (tab) => {
    if (!shortcuts.effortSliderSupported || input.suspended) return null;

    const driver = shortcuts.providerEffortSlidersSupported && tab ? tab.driver : null;
    const subscriptionTabId = shortcuts.modelPickerTabsSupported
      ? (tab?.subscriptionTabId ?? null)
      : null;
    const subscriptionSteps =
      subscriptionTabId === null
        ? null
        : modelPickerTabSlider(shortcuts.settings, subscriptionTabId);
    const providerSlider =
      shortcuts.settings && driver !== null
        ? resolveProviderEffortSlider(shortcuts.settings, projectId, driver)
        : null;
    const sliderDriver = subscriptionSteps || providerSlider ? driver : null;
    const configured = subscriptionSteps ?? providerSlider?.steps ?? shortcuts.effortSlider;
    const steps = resolveComposerEffortSteps(
      configured,
      input,
      sliderDriver,
      hideExhaustedModelShortcuts ? limitClockMs : null,
    );
    const activeIndex = findActiveComposerEffortStep(
      steps,
      selectedModelSelection,
      input.instanceEntries,
      input.reportedModelSelection,
    );
    const active = activeIndex === null ? null : steps[activeIndex];
    const current = currentEffortOf(
      selectedModelSelection,
      input.instanceEntries,
      input.reportedModelSelection,
    );
    const stopKeys = stableListKeys(steps.map((step) => step.identity));

    const slider: ModelPickerEffortSlider | null = effortSliderIsShown(steps)
      ? {
          stops: steps.map((step, index) => ({
            key: stopKeys[index]!,
            modelLabel: step.modelLabel,
            effortLabel: step.effortLabel,
            unusableReason: step.unusableReason,
            step,
          })),
          activeIndex,
          valueText: active
            ? describeEffort(active.modelLabel, active.effortLabel)
            : "No step chosen",
          onSelect: (index) => {
            const step = steps[index];
            if (!step || step.unusableReason !== null || index === activeIndex) return;
            input.onProviderModelSelect(step.selection.instanceId, step.selection.model, {
              focusComposer: false,
              ...(step.selection.options?.length ? { modelOptions: step.selection.options } : {}),
            });
            announce(describeEffort(step.modelLabel, step.effortLabel), "effort-slider");
          },
        }
      : null;

    return {
      slider,
      actions: {
        selection: createModelSelection(
          selectedModelSelection.instanceId,
          selectedModelSelection.model,
          current.effort
            ? [{ id: current.effort.descriptorId, value: current.effort.value }]
            : undefined,
        ),
        settingsTarget: {
          environmentId,
          projectId,
          // A subscription's slider belongs to the environment, so its link never opens a project.
          projectOverrides:
            subscriptionTabId === null &&
            (providerSlider?.source ?? shortcuts.effortSliderSource) === "project",
          driver,
          subscriptionTabId,
        },
      },
    };
  };
}
