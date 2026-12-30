import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderDefaultModelSelection, UnifiedSettings } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor, type ProviderInstanceEntry } from "../../providerInstances";
import type { ModelEsque } from "../chat/providerIconUtils";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
} from "./settingsLayout";

/** Picks the model one provider opens with, and its effort once there is one. */
export function DefaultModelPicker({
  environmentId,
  entry,
  options,
  selection,
  label,
  placeholder,
  disabled,
  getModelDisabledReason,
  onChange,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly entry: ProviderInstanceEntry;
  readonly options: ReadonlyArray<ModelEsque>;
  readonly selection: ProviderDefaultModelSelection | null;
  /** Names the control for screen readers where several share a list. */
  readonly label?: string;
  /** Shown while no model is chosen. */
  readonly placeholder?: string;
  readonly disabled: boolean;
  readonly getModelDisabledReason?: (
    instanceId: ProviderInstanceId,
    model: string,
  ) => string | null;
  readonly onChange: (selection: ProviderDefaultModelSelection) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
      <ProviderModelPicker
        environmentId={environmentId}
        activeInstanceId={entry.instanceId}
        model={selection?.model ?? ""}
        lockedProvider={entry.driverKind}
        instanceEntries={[entry]}
        modelOptionsByInstance={new Map([[entry.instanceId, options]])}
        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
        disabled={disabled}
        {...(selection === null ? { triggerLabel: placeholder ?? gt`Not set` } : {})}
        {...(label === undefined ? {} : { triggerAriaLabel: label })}
        {...(getModelDisabledReason ? { getModelDisabledReason } : {})}
        onInstanceModelChange={(_nextInstanceId, model) => {
          onChange(
            selection?.model === model
              ? {
                  model,
                  ...(selection.options ? { options: [...selection.options] } : {}),
                }
              : { model },
          );
        }}
      />
      {selection ? (
        <TraitsPicker
          provider={entry.driverKind}
          models={entry.models}
          model={selection.model}
          modelOptions={selection.options ?? []}
          allowPromptInjectedEffort={false}
          disabled={disabled}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          onModelOptionsChange={(next) => {
            onChange(
              next !== undefined && next.length > 0
                ? { model: selection.model, options: [...next] }
                : { model: selection.model },
            );
          }}
        />
      ) : null}
    </div>
  );
}

export function ProviderDefaultModelControl({
  environmentId,
  instanceId,
  settings,
  providers,
  readOnly,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly settings: UnifiedSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly readOnly: boolean;
  readonly onChange: (selection: ProviderDefaultModelSelection | null) => void;
}) {
  const gt = useGT();
  const selection = settings.providerModelPreferences?.[instanceId]?.defaultModelSelection ?? null;
  const entries = providerInstanceEntriesFor(providers, settings, null).filter(
    (entry) => entry.instanceId === instanceId,
  );
  const entry = entries[0];
  const modelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    instanceId,
    selection?.model,
  );

  return (
    <SettingsRow
      id={`provider-default-model-${instanceId}`}
      title={gt`Default model`}
      description={gt`Preselected when you switch to this provider. Search stays focused.`}
      resetAction={
        selection !== null && !readOnly ? (
          <SettingResetButton
            ariaLabel={gt`Reset provider default model`}
            onClick={() => onChange(null)}
          />
        ) : null
      }
      control={
        entry ? (
          <DefaultModelPicker
            environmentId={environmentId}
            entry={entry}
            options={modelOptions.get(instanceId) ?? []}
            selection={selection}
            disabled={readOnly}
            onChange={onChange}
          />
        ) : (
          <span className="text-sm text-muted-foreground">{gt`No models available`}</span>
        )
      }
    />
  );
}
