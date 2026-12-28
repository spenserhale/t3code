import type { EffortSliderStepView } from "@t3tools/client-runtime/effort-slider";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createContext, use, type ReactNode } from "react";

import { useModelStats } from "~/hooks/useModelStats";
import { useClientSettings } from "~/hooks/useSettings";
import type { ProviderInstanceEntry } from "../../providerInstances";
import {
  modelPickerStats,
  modelStatEffortDisplay,
  modelStatEfforts,
  modelStatPickDisplay,
  modelStatPickEffort,
  modelStatRangeDisplay,
  type ModelPickerStats,
} from "./modelPickerStats";
import { ModelStatBadge } from "./ModelStatBadge";

export type ModelStatStep = Pick<EffortSliderStepView, "selection" | "effort">;

interface ModelPickerStatsValue {
  readonly stats: ModelPickerStats;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  /** The model the effort column configures. */
  readonly activeModel: { readonly instanceId: ProviderInstanceId; readonly slug: string };
}

const ModelPickerStatsContext = createContext<ModelPickerStatsValue | null>(null);

/** Mounted inside the open popup, so a closed picker asks for nothing. */
export function ModelPickerStatsProvider(props: {
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  activeModel: ModelPickerStatsValue["activeModel"];
  children: ReactNode;
}) {
  const enabled = useClientSettings((settings) => settings.modelStatsInPicker);
  const metric = useClientSettings((settings) => settings.modelStatsMetric);
  const { snapshot, status } = useModelStats({ enabled });
  const value =
    enabled && status === "ready" && snapshot
      ? {
          stats: modelPickerStats(snapshot[metric].rows, metric),
          instanceEntries: props.instanceEntries,
          activeModel: props.activeModel,
        }
      : null;
  return <ModelPickerStatsContext value={value}>{props.children}</ModelPickerStatsContext>;
}

function resolveModel(
  value: ModelPickerStatsValue,
  instanceId: ProviderInstanceId,
  slug: string,
  name?: string,
) {
  const entry = value.instanceEntries.find((candidate) => candidate.instanceId === instanceId);
  if (!entry) return null;
  const serverModel = entry.models.find((candidate) => candidate.slug === slug);
  return {
    serverModel,
    model: {
      driver: entry.driverKind,
      slug,
      name: name ?? serverModel?.name ?? slug,
      aliases: serverModel?.aliases,
    },
  };
}

/** A favorite opens at one effort, so it shows one score; other models show their range. */
export function ModelListRowStat(props: {
  row: {
    readonly instanceId: ProviderInstanceId;
    readonly slug: string;
    readonly name: string;
    readonly isFavorite: boolean;
    readonly favoriteEffort?: string | null | undefined;
  };
}) {
  const value = use(ModelPickerStatsContext);
  const { row } = props;
  const resolved = value && resolveModel(value, row.instanceId, row.slug, row.name);
  if (!value || !resolved) return null;
  const stat = row.isFavorite
    ? modelStatPickDisplay(
        value.stats,
        resolved.model,
        modelStatPickEffort(resolved.serverModel, row.favoriteEffort),
        modelStatEfforts(resolved.serverModel),
      )
    : modelStatRangeDisplay(value.stats, resolved.model);
  return <ModelStatBadge stat={stat} />;
}

export function ActiveModelEffortStat(props: { effort: string }) {
  const value = use(ModelPickerStatsContext);
  const resolved =
    value && resolveModel(value, value.activeModel.instanceId, value.activeModel.slug);
  if (!value || !resolved) return null;
  const stat = modelStatEffortDisplay(
    value.stats,
    resolved.model,
    props.effort,
    modelStatEfforts(resolved.serverModel),
  );
  return <ModelStatBadge stat={stat} />;
}

export function EffortSliderStopStat(props: { step: ModelStatStep | undefined }) {
  const value = use(ModelPickerStatsContext);
  const { step } = props;
  const resolved =
    value && step && resolveModel(value, step.selection.instanceId, step.selection.model);
  if (!value || !step || !resolved) return null;
  const stat = modelStatPickDisplay(
    value.stats,
    resolved.model,
    step.effort,
    modelStatEfforts(resolved.serverModel),
  );
  return <ModelStatBadge stat={stat} className="ms-1 text-3xs" />;
}
