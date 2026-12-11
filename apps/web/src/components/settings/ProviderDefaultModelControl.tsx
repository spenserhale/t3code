import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderDefaultModelSelection, UnifiedSettings } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
} from "./settingsLayout";

export function ProviderDefaultModelControl({
  environmentId,
  instanceId,
  driverKind,
  settings,
  providers,
  readOnly,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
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
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            <ProviderModelPicker
              environmentId={environmentId}
              activeInstanceId={instanceId}
              model={selection?.model ?? ""}
              lockedProvider={driverKind}
              instanceEntries={entries}
              modelOptionsByInstance={modelOptions}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              disabled={readOnly}
              {...(selection === null ? { triggerLabel: gt`Not set` } : {})}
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
                disabled={readOnly}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) => {
                  onChange(
                    options !== undefined && options.length > 0
                      ? { model: selection.model, options: [...options] }
                      : { model: selection.model },
                  );
                }}
              />
            ) : null}
          </div>
        ) : (
          <span className="text-sm text-muted-foreground">{gt`No models available`}</span>
        )
      }
    />
  );
}
