import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecretReference } from "@t3tools/contracts/secretReference";
import {
  isSecretReference,
  type SettingsSecretValue,
} from "@t3tools/contracts/settingsSecretValue";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";

import { useModelStatsAvailable } from "../../hooks/useModelStats";
import {
  updateClientSettings,
  useClientSettings,
  usePrimarySettings,
  useUpdatePrimarySettings,
} from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Button, InlineButton } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";

const hasKey = (key: SettingsSecretValue) => (typeof key === "string" ? key.length > 0 : true);

export function ModelStatsSettings() {
  const scopeKind = useOptionalSettingsScope()?.scope.kind;
  const available = useModelStatsAvailable();
  // Neither setting belongs to a project: one is this device's, the other the primary server's.
  if (!available || scopeKind === "project" || scopeKind === "checkout") return null;
  return <ModelStatsSettingsSection />;
}

function ModelStatsSettingsSection() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const environmentId = usePrimaryEnvironmentId();
  const inPicker = useClientSettings((settings) => settings.modelStatsInPicker);

  return (
    <SettingsSection id="model-stats" title={gt`Model scores`}>
      <SettingsRow
        devicePreference
        {...setting("model-stats-in-picker")}
        description={
          <T>Shows Artificial Analysis benchmark scores next to models in the model picker.</T>
        }
        control={
          <Switch
            checked={inPicker}
            onCheckedChange={(checked) =>
              void updateClientSettings({ modelStatsInPicker: Boolean(checked) })
            }
            aria-label={gt`Show model scores in the model picker`}
          />
        }
      />
      {environmentId === null ? null : <ArtificialAnalysisKeyRow environmentId={environmentId} />}
    </SettingsSection>
  );
}

function ArtificialAnalysisKeyRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const saved = usePrimarySettings((settings) => settings.artificialAnalysisApiKey);
  const updateSettings = useUpdatePrimarySettings();
  const secretSources = useSecretSources(environmentId);
  const [pending, setPending] = useState<{
    readonly key: string;
    readonly draft: string | SecretReference;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const isSaved = hasKey(saved);
  const sourceKey = JSON.stringify(saved);
  const draft = pending?.key === sourceKey ? pending.draft : isSecretReference(saved) ? saved : "";
  const submission = typeof draft === "string" ? draft.trim() : draft;

  const save = (key: SettingsSecretValue) => {
    setSaving(true);
    updateSettings(
      { artificialAnalysisApiKey: key },
      {
        onSaved: () => {
          setSaving(false);
          setPending(null);
        },
        onFailed: () => setSaving(false),
      },
    );
  };

  return (
    <SettingsRow
      {...setting("artificial-analysis-api-key")}
      description={
        <>
          <T>
            The Coding Agent Index needs no key. A key adds the Intelligence Index, which covers
            more models.
          </T>{" "}
          <InlineButton
            render={
              <a
                href="https://artificialanalysis.ai/documentation"
                target="_blank"
                rel="noreferrer noopener"
              />
            }
          >
            <T>Get a key</T>
            <ExternalLinkIcon aria-hidden className="size-3" />
          </InlineButton>
        </>
      }
    >
      <form
        className="flex flex-wrap items-start gap-2 pb-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (submission !== "") save(submission);
        }}
      >
        {/* Locked while saving: a successful save clears the draft, which would drop edits made mid-request. */}
        <fieldset disabled={saving} className="contents">
          <div className="min-w-0 flex-1 basis-64">
            <SecretSourceInput
              size="sm"
              aria-label={gt`Artificial Analysis API key`}
              environmentId={environmentId}
              configured={isSaved && !isSecretReference(saved)}
              value={draft}
              sources={secretSources}
              onChange={(event) => setPending({ key: sourceKey, draft: event.target.value })}
              onSecretChange={(secret) => setPending({ key: sourceKey, draft: secret ?? "" })}
            />
          </div>
          <div className="flex shrink-0 gap-2">
            {isSaved ? (
              <Button size="xs" variant="outline" onClick={() => save("")}>
                <T>Remove</T>
              </Button>
            ) : null}
            <Button type="submit" size="xs" disabled={submission === ""}>
              <T>Save</T>
            </Button>
          </div>
        </fieldset>
      </form>
    </SettingsRow>
  );
}
