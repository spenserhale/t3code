import {
  openRouterAliasDrift,
  openRouterModelId,
} from "@t3tools/client-runtime/open-router-routes";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenRouterAlias } from "@t3tools/contracts/openRouterRoutes";
import type { ServerProvider } from "@t3tools/contracts/server";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { openRouterEnvironment } from "~/state/openRouter";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { RemoveSettingsItemDialog } from "../settings/SettingsItemRow";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { OpenRouterRoutesDialog, type OpenRouterRoutesTarget } from "./OpenRouterRoutesDialog";
import { useOpenRouterAliases, useOpenRouterSupport } from "./useOpenRouterAliases";

/** The OpenRouter model names in an OpenCode instance's config, for those that know OpenRouter. */
export function OpenRouterAliasesSection(props: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly readOnly: boolean;
}) {
  const supported = useOpenRouterSupport(props.environmentId, props.provider.driver);
  return supported && props.provider.enabled ? <OpenRouterAliases {...props} /> : null;
}

function OpenRouterAliases({
  environmentId,
  provider,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { instanceId } = provider;
  const { aliases, configPath, turnedOff, hidesModels, loaded, error } = useOpenRouterAliases({
    environmentId,
    instanceId,
  });
  const removeAlias = useAtomCommand(openRouterEnvironment.removeAlias, { reportFailure: false });
  const turnOn = useAtomCommand(openRouterEnvironment.turnOn, { reportFailure: false });
  const [target, setTarget] = useState<OpenRouterRoutesTarget | null>(null);
  const [removing, setRemoving] = useState<OpenRouterAlias | null>(null);
  const hideModels = useAtomCommand(openRouterEnvironment.hideModels, { reportFailure: false });
  const [askingToHide, setAskingToHide] = useState(false);
  const [turningOn, setTurningOn] = useState(false);
  const [savingHide, setSavingHide] = useState<boolean | null>(null);

  const offersOpenRouter = provider.models.some((model) => openRouterModelId(model.slug) !== null);
  // Most OpenCodes have no OpenRouter key: nothing here is for them.
  if (!offersOpenRouter && !turnedOff && aliases.length === 0) return null;

  const succeeded = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    }
    return false;
  };
  const remove = async (alias: OpenRouterAlias) =>
    succeeded(
      gt`Could not remove ${{ name: `openrouter/${alias.id}` }}`,
      await removeAlias({ environmentId, input: { instanceId, id: alias.id } }),
    );
  const turnOnOpenRouter = async (hide?: boolean) => {
    setAskingToHide(false);
    setTurningOn(true);
    const result = await turnOn({
      environmentId,
      input: { instanceId, ...(hide === undefined ? {} : { hideModels: hide }) },
    });
    setTurningOn(false);
    if (succeeded(gt`Could not turn on OpenRouter`, result) && hide) {
      toastManager.add({
        type: "success",
        title: gt`OpenRouter is on, with its models hidden`,
        description: gt`Turn on the ones you want under Models.`,
      });
    }
  };
  const changeHidden = async (hide: boolean) => {
    setSavingHide(hide);
    const result = await hideModels({ environmentId, input: { instanceId, hide } });
    setSavingHide(null);
    succeeded(gt`Could not change which OpenRouter models show`, result);
  };

  return (
    <>
      <SettingsSection
        title="OpenRouter"
        description={gt`Choose which models show, and add names such as openrouter/deepseek-coding that only use the providers you pick.`}
        headerAction={
          readOnly || !loaded || turnedOff ? undefined : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setTarget({ modelId: null, alias: null })}
            >
              <T>Pin providers</T>
            </Button>
          )
        }
      >
        {turnedOff ? (
          <SettingsRow
            title={gt`OpenRouter is turned off in OpenCode`}
            description={gt`OpenCode’s config lists it as a disabled provider, so it offers none of OpenRouter’s models.`}
            control={
              readOnly ? undefined : (
                <Button
                  size="sm"
                  variant="outline"
                  aria-busy={turningOn}
                  disabled={turningOn}
                  onClick={() =>
                    hidesModels === null ? void turnOnOpenRouter() : setAskingToHide(true)
                  }
                >
                  {turningOn ? <Spinner /> : null}
                  <T>Turn on</T>
                </Button>
              )
            }
          />
        ) : null}
        {turnedOff || hidesModels === null ? null : (
          <SettingsRow
            title={gt`Hide models until you turn them on`}
            description={gt`OpenRouter has hundreds, and adds more. Turn on the ones you want under Models. Favorites and names you add here still show.`}
            control={
              <Switch
                aria-label={gt`Hide models until you turn them on`}
                aria-busy={savingHide !== null}
                checked={savingHide ?? hidesModels}
                disabled={readOnly || savingHide !== null}
                onCheckedChange={(hide) => void changeHidden(hide)}
              />
            }
          />
        )}
        {aliases.map((alias) => (
          <AliasRow
            key={alias.id}
            environmentId={environmentId}
            instanceId={instanceId}
            alias={alias}
            readOnly={readOnly}
            onEdit={() => setTarget({ modelId: alias.modelId, alias })}
            onRemove={() => setRemoving(alias)}
          />
        ))}
        {aliases.length === 0 && !turnedOff ? (
          <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4">
            {error ?? (loaded ? gt`No model names yet.` : gt`Loading`)}
          </p>
        ) : null}
      </SettingsSection>
      <AlertDialog open={askingToHide} onOpenChange={setAskingToHide}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Hide OpenRouter’s models by default?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                OpenRouter has hundreds of models, and they would crowd your model picker. We
                recommend hiding them all, then turning on just the ones you want under Models.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="ghost" onClick={() => setAskingToHide(false)}>
              <T>Cancel</T>
            </Button>
            <Button variant="outline" onClick={() => void turnOnOpenRouter(false)}>
              <T>Show all models</T>
            </Button>
            <Button onClick={() => void turnOnOpenRouter(true)}>
              <T>Hide all models</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      {target === null ? null : (
        <OpenRouterRoutesDialog
          environmentId={environmentId}
          instanceId={instanceId}
          models={provider.models}
          target={target}
          onClose={() => setTarget(null)}
        />
      )}
      {removing === null ? null : (
        <RemoveSettingsItemDialog
          name={`openrouter/${removing.id}`}
          description={
            <T>
              Threads that use it need another model. This edits{" "}
              <Var>{configPath ?? "opencode.json"}</Var>.
            </T>
          }
          onRemove={() => remove(removing)}
          onClose={() => setRemoving(null)}
        />
      )}
    </>
  );
}

function AliasRow({
  environmentId,
  instanceId,
  alias,
  readOnly,
  onEdit,
  onRemove,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ServerProvider["instanceId"];
  readonly alias: OpenRouterAlias;
  readonly readOnly: boolean;
  readonly onEdit: () => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const { data } = useEnvironmentQuery(
    openRouterEnvironment.routes({
      environmentId,
      input: { instanceId, modelId: alias.modelId },
    }),
  );
  const drift = data === null ? null : openRouterAliasDrift(alias, data.routes);
  const name = `openrouter/${alias.id}`;
  return (
    <SettingsRow
      title={name}
      description={`${alias.modelId} · ${alias.routes.join(", ")}`}
      status={
        drift === null ? undefined : drift.gone.length === alias.routes.length ? (
          <span className="text-destructive">
            <T>OpenRouter lists none of its providers any more, so it cannot answer.</T>
          </span>
        ) : drift.gone.length > 0 ? (
          <T>
            OpenRouter no longer lists <Var>{drift.gone.join(", ")}</Var>.
          </T>
        ) : drift.pricesChanged ? (
          <T>Prices changed since you saved it. Edit and save to update its costs.</T>
        ) : undefined
      }
      control={
        readOnly ? undefined : (
          <div className="flex items-center gap-1">
            <Button size="sm" variant="outline" aria-label={gt`Edit ${{ name }}`} onClick={onEdit}>
              <T>Edit</T>
            </Button>
            <Button
              size="sm"
              variant="ghost-muted"
              aria-label={gt`Remove ${{ name }}`}
              onClick={onRemove}
            >
              <T>Remove</T>
            </Button>
          </div>
        )
      }
    />
  );
}
