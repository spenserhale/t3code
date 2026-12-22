import {
  type EnvironmentId,
  isProviderCheckoutInvestigationCapable,
  type ProviderInstanceId,
  type ServerProviders,
  textGeneratorForSelection,
  type UnifiedSettings,
} from "@t3tools/contracts";

import { mSource, msg, useGT } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { mergeEnvironmentSettings } from "../../hooks/useSettings";
import {
  getCustomModelOptionsByInstance,
  getTextGenerationModelOptionsByInstance,
} from "../../modelSelection";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import {
  useEnvironmentProvidersIgnoringCheckedAt,
  useEnvironments,
} from "../../state/environments";
import { useSettingsScope } from "./SettingsScopeContext";
import type { ScopedSettingsTarget } from "./scopedSettings";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";

function modelCatalogForTarget(
  target: ScopedSettingsTarget,
  providers: ServerProviders,
  settings: UnifiedSettings,
  textGeneration: boolean,
) {
  const entries = applyProviderInstanceSettings(
    deriveProviderInstanceEntries(providers),
    target.settings,
    target.projectId,
  );
  const optionsForInstance = textGeneration
    ? getTextGenerationModelOptionsByInstance
    : getCustomModelOptionsByInstance;
  const options = optionsForInstance(
    mergeEnvironmentSettings(target.settings, settings),
    providers,
  );
  return new Map(
    entries
      .filter((entry) => entry.enabled && entry.isAvailable)
      .map((entry) => [
        entry.instanceId,
        {
          driver: entry.driverKind,
          models: new Set(
            (options.get(entry.instanceId) ?? [])
              .filter((option) => !option.isUnavailable)
              .map((option) => option.slug),
          ),
        },
      ]),
  );
}

export function useScopedModelUnavailableEnvironments(
  settings: UnifiedSettings,
  entries: readonly ProviderInstanceEntry[],
  textGeneration = false,
  requireCheckoutInvestigation = false,
) {
  const { targets } = useSettingsScope();
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const labels = new Map(
    environments.map((environment) => [
      environment.environmentId,
      settingsScopeEnvironmentLabel(environment, environments),
    ]),
  );
  const catalogs = new Map(
    targets.flatMap((target) => {
      const providers = providersByEnvironment.get(target.environmentId);
      if (!providers) return [];
      const eligibleProviders = requireCheckoutInvestigation
        ? providers.filter(isProviderCheckoutInvestigationCapable)
        : providers;
      return [[target, modelCatalogForTarget(target, eligibleProviders, settings, textGeneration)]];
    }),
  );
  return (instanceId: ProviderInstanceId, model: string): ReadonlyMap<EnvironmentId, string> => {
    const sourceEntry = entries.find((entry) => entry.instanceId === instanceId);
    const shownGenerator = textGeneratorForSelection(settings, instanceId);
    const unavailable = new Map<EnvironmentId, string>();
    for (const candidate of targets) {
      if (unavailable.has(candidate.environmentId)) continue;
      const label = labels.get(candidate.environmentId) ?? candidate.label;
      const generator = textGeneratorForSelection(candidate.settings, instanceId);
      if (shownGenerator !== undefined || generator !== undefined) {
        // Only the shown environment's model list is loaded; elsewhere it must reach the same API.
        if (
          !generator?.enabled ||
          generator.kind !== shownGenerator?.kind ||
          generator.baseUrl !== shownGenerator.baseUrl
        ) {
          unavailable.set(candidate.environmentId, label);
        }
        continue;
      }
      const catalog = catalogs.get(candidate);
      if (!catalog) continue;
      const entry = catalog.get(instanceId);
      if (!entry || entry.driver !== sourceEntry?.driverKind || !entry.models.has(model)) {
        unavailable.set(candidate.environmentId, label);
      }
    }
    return unavailable;
  };
}

export function scopedModelDisabledReason(
  unavailable: ReadonlyMap<EnvironmentId, string>,
  resolve: MessageResolver = mSource,
) {
  return unavailable.size > 0
    ? resolve(
        msg`This model is unavailable on ${{ environment: [...unavailable.values()].join(", ") }}.`,
      )
    : null;
}

export function useScopedModelDisabledReason(
  settings: UnifiedSettings,
  entries: readonly ProviderInstanceEntry[],
  textGeneration = false,
  requireCheckoutInvestigation = false,
) {
  const unavailableEnvironments = useScopedModelUnavailableEnvironments(
    settings,
    entries,
    textGeneration,
    requireCheckoutInvestigation,
  );
  const gt = useGT();
  return (instanceId: ProviderInstanceId, model: string) => {
    const unavailable = unavailableEnvironments(instanceId, model);
    if (unavailable.size === 0) return null;
    const environment = [...unavailable.values()].join(", ");
    return environment
      ? gt`This model is unavailable on ${{ environment }}. Select that environment to choose its model separately.`
      : gt`This model is unavailable on a selected environment. Select that environment to choose its model separately.`;
  };
}
