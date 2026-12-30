import {
  longThreadCost,
  openRouterAliasIdProblem,
  openRouterModelId,
  openRouterModelName,
  type OpenRouterPreset,
  openRouterPresetOf,
  openRouterPresetSort,
  openRouterVariantsAllowedBy,
  pickOpenRouterRoutes,
  quickTasksCost,
  rankOpenRouterRoutes,
  suggestOpenRouterAliasId,
} from "@t3tools/client-runtime/open-router-routes";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENROUTER_ALIAS_MAX_ROUTES,
  type OpenRouterAlias,
  type OpenRouterRoute,
} from "@t3tools/contracts/openRouterRoutes";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import { useId, useState } from "react";

import { cn } from "~/lib/utils";
import { openRouterEnvironment } from "~/state/openRouter";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { CatalogCombobox } from "../settings/CatalogCombobox";
import { FieldProblem } from "../settings/SettingsItemRow";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { toastManager } from "../ui/toast";
import { Toggle } from "../ui/toggle";
import { ToggleGroup } from "../ui/toggle-group";
import { formatOpenRouterUsd } from "./openRouterFormat";
import { useOpenRouterAliases } from "./useOpenRouterAliases";

/** What the dialog is open for: a model to pin (null asks for one), or a saved name to change. */
export interface OpenRouterRoutesTarget {
  readonly modelId: string | null;
  readonly alias: OpenRouterAlias | null;
}

const PRESETS: ReadonlyArray<OpenRouterPreset> = ["coding", "single", "fast"];
const NO_ROUTES: ReadonlyArray<OpenRouterRoute> = [];
const MISSING = "–";

function NumberCell({
  strong = false,
  children,
}: {
  readonly strong?: boolean;
  readonly children: string;
}) {
  return (
    <TableCell className="text-right">
      <span className={cn("tabular-nums", strong ? "font-medium" : "text-muted-foreground")}>
        {children}
      </span>
    </TableCell>
  );
}

/**
 * Shows what every provider OpenRouter has for a model charges now, and saves a model name in
 * OpenCode's config that only uses the one to three chosen.
 */
export function OpenRouterRoutesDialog({
  environmentId,
  instanceId,
  models,
  target,
  onSaved,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  /** Everything this OpenCode offers; the dialog picks out OpenRouter's. */
  readonly models: ReadonlyArray<Pick<ServerProviderModel, "slug" | "name">>;
  readonly target: OpenRouterRoutesTarget;
  /** `listed` says whether OpenCode already offers the name. */
  readonly onSaved?: (id: string, listed: boolean) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const formId = useId();
  const { alias } = target;
  const { aliases } = useOpenRouterAliases({ environmentId, instanceId });
  const saveAlias = useAtomCommand(openRouterEnvironment.saveAlias, { reportFailure: false });

  const [modelId, setModelId] = useState(alias?.modelId ?? target.modelId ?? "");
  const [preset, setPreset] = useState<OpenRouterPreset>(
    alias === null ? "coding" : openRouterPresetOf(alias),
  );
  const [zeroDataRetention, setZeroDataRetention] = useState(alias?.zeroDataRetention ?? true);
  // Null follows the preset, so a new preset or model brings its own picks and names.
  const [pins, setPins] = useState<ReadonlyArray<string> | null>(alias?.routes ?? null);
  const [idDraft, setIdDraft] = useState<string | null>(alias?.id ?? null);
  const [nameDraft, setNameDraft] = useState<string | null>(alias?.name ?? null);
  const [filter, setFilter] = useState("");
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const query = useEnvironmentQuery(
    modelId === ""
      ? null
      : openRouterEnvironment.routes({ environmentId, input: { instanceId, modelId } }),
  );
  const routes = query.data?.routes ?? NO_ROUTES;
  const offered = zeroDataRetention ? routes.filter((route) => route.zeroDataRetention) : routes;
  const pinned = (pins ?? pickOpenRouterRoutes(offered, preset)).filter((tag) =>
    offered.some((route) => route.tag === tag),
  );
  const gone =
    query.data === null
      ? []
      : (alias?.routes ?? []).filter((tag) => !routes.some((route) => route.tag === tag));
  const ranked = rankOpenRouterRoutes(offered, preset);
  const needle = filter.trim().toLowerCase();
  const rows = [...ranked, ...offered.filter((route) => !ranked.includes(route))].filter(
    (route) =>
      route.tag.toLowerCase().includes(needle) || route.providerName.toLowerCase().includes(needle),
  );
  const measured = routes.some((route) => route.tokensPerSecond !== undefined);
  const variants = pinned.flatMap((tag) => openRouterVariantsAllowedBy(tag, routes));

  const aliasIds = new Set(aliases.map((entry) => entry.id));
  const taken = new Set(aliasIds);
  const catalog: Array<{ readonly id: string; readonly name: string }> = [];
  for (const model of models) {
    const id = openRouterModelId(model.slug);
    if (id === null) continue;
    taken.add(id);
    if (!aliasIds.has(id)) catalog.push({ id, name: model.name });
  }
  if (alias !== null) taken.delete(alias.id);

  const presetLabels: Record<OpenRouterPreset, string> = {
    coding: gt({ context: "what a model name is for" })`Coding`,
    single: gt({ context: "what a model name is for" })`Quick tasks`,
    fast: gt({ context: "what a model name is for" })`Fast`,
  };
  const presetHints: Record<OpenRouterPreset, string> = {
    coding: gt`Keeps a thread on one provider, so its cached context stays cheap. Best over many turns.`,
    single: gt`Sends each request to the cheapest of these. Best for short, unrelated tasks.`,
    fast: gt`Sends each request to the one writing the most tokens per second.`,
  };
  const modelName = openRouterModelName(query.data?.modelName ?? modelId);
  const id = idDraft ?? (modelId === "" ? "" : suggestOpenRouterAliasId(modelId, preset, taken));
  const name = nameDraft ?? (modelId === "" ? "" : `${modelName} ${presetLabels[preset]}`);
  const idProblem = modelId === "" ? null : openRouterAliasIdProblem(id, taken);
  const canSave =
    query.data !== null && pinned.length > 0 && idProblem === null && name.trim() !== "" && !saving;

  const usd = (value: number) => formatOpenRouterUsd(value, locale);
  const whole = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const seconds = new Intl.NumberFormat(locale, {
    style: "unit",
    unit: "second",
    unitDisplay: "narrow",
    maximumFractionDigits: 1,
  });

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setFailure(null);
    const sort = openRouterPresetSort(preset);
    const result = await saveAlias({
      environmentId,
      input: {
        instanceId,
        ...(alias === null ? {} : { previousId: alias.id }),
        id,
        name: name.trim(),
        modelId,
        routes: pinned,
        ...(sort === undefined ? {} : { sort }),
        zeroDataRetention,
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result))
        setFailure(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    const { listed } = result.value;
    onClose();
    onSaved?.(id, listed);
    toastManager.add({
      type: listed ? "success" : "warning",
      title: gt`Saved ${{ name: `openrouter/${id}` }}`,
      ...(listed
        ? {}
        : {
            description: gt`OpenCode does not list it yet. If it does not appear, restart OpenCode.`,
          }),
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>
            {alias === null ? (
              <T>Pin OpenRouter providers</T>
            ) : (
              gt`Edit ${{ name: `openrouter/${alias.id}` }}`
            )}
          </DialogTitle>
          <DialogDescription>
            <T>
              Adds a model name to OpenCode that only uses the providers you choose. It works in
              OpenCode’s own terminal app too.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <fieldset disabled={saving} className="contents">
              {target.modelId === null && alias === null ? (
                <div className="grid gap-1.5">
                  <Label htmlFor={`${formId}-model`}>
                    <T>Model</T>
                  </Label>
                  <CatalogCombobox
                    id={`${formId}-model`}
                    items={catalog}
                    value={modelId}
                    onChange={(next) => {
                      setModelId(next);
                      setPins(null);
                    }}
                    label={gt`Model`}
                    placeholder={gt`Choose an OpenRouter model`}
                    empty={<T>No OpenRouter models found.</T>}
                  />
                </div>
              ) : (
                <p className="text-sm">
                  <span className="font-medium">{modelName}</span>{" "}
                  <code className="text-xs text-muted-foreground">{modelId}</code>
                </p>
              )}

              <div className="grid gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <ToggleGroup
                    aria-label={gt`What the model name is for`}
                    value={[preset]}
                    onValueChange={(next) => {
                      const value = PRESETS.find((candidate) => candidate === next[0]);
                      if (value === undefined) return;
                      setPreset(value);
                      setPins(null);
                    }}
                  >
                    {PRESETS.map((value) => (
                      <Toggle key={value} value={value}>
                        {presetLabels[value]}
                      </Toggle>
                    ))}
                  </ToggleGroup>
                  <label className="flex cursor-pointer items-center gap-2 text-xs">
                    <Checkbox
                      checked={zeroDataRetention}
                      onCheckedChange={(checked) => setZeroDataRetention(checked)}
                    />
                    <T>Zero data retention only</T>
                  </label>
                </div>
                <p className="text-xs text-muted-foreground">{presetHints[preset]}</p>
              </div>

              {modelId === "" ? null : query.data === null ? (
                query.error === null ? (
                  <p className="flex h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
                    <Spinner />
                    <T>Loading current rates</T>
                  </p>
                ) : (
                  <div className="flex h-40 flex-col items-center justify-center gap-2">
                    <p role="alert" className="text-sm text-destructive">
                      {query.error}
                    </p>
                    <Button type="button" size="sm" variant="outline" onClick={query.refresh}>
                      <T>Try again</T>
                    </Button>
                  </div>
                )
              ) : (
                <div className="grid gap-2">
                  <div className="flex items-center justify-between gap-3">
                    <Input
                      type="search"
                      size="sm"
                      className="max-w-56"
                      aria-label={gt`Filter providers`}
                      placeholder={gt`Filter providers`}
                      value={filter}
                      onChange={(event) => setFilter(event.target.value)}
                    />
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {pinned.length === 0
                        ? gt`Choose one to three providers`
                        : gt`${{ count: pinned.length }} of ${{ max: OPENROUTER_ALIAS_MAX_ROUTES }} chosen`}
                    </p>
                  </div>
                  <div className="overflow-hidden rounded-lg border *:data-[slot=table-container]:max-h-72 *:data-[slot=table-container]:overflow-y-auto [&_thead]:sticky [&_thead]:top-0 [&_thead]:z-10 [&_thead]:bg-popover">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>
                            <T>Provider</T>
                          </TableHead>
                          <TableHead className="text-right">
                            <T>Long thread</T>
                          </TableHead>
                          <TableHead className="text-right">
                            <T>1,000 quick tasks</T>
                          </TableHead>
                          <TableHead className="text-right">
                            <T context="price of tokens sent to a model">Input</T>
                          </TableHead>
                          <TableHead className="text-right">
                            <T context="price of repeated tokens sent to a model">Cached</T>
                          </TableHead>
                          <TableHead className="text-right">
                            <T context="price of tokens a model writes">Output</T>
                          </TableHead>
                          <TableHead className="text-right">
                            <T>Tokens/s</T>
                          </TableHead>
                          <TableHead className="text-right">
                            <T>First token</T>
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {rows.map((route) => {
                          const checked = pinned.includes(route.tag);
                          const checkboxId = `${formId}-${route.tag}`;
                          return (
                            <TableRow key={route.tag} data-state={checked ? "selected" : undefined}>
                              <TableCell>
                                <label
                                  htmlFor={checkboxId}
                                  className="flex cursor-pointer items-center gap-2"
                                >
                                  <Checkbox
                                    id={checkboxId}
                                    checked={checked}
                                    disabled={
                                      !checked && pinned.length === OPENROUTER_ALIAS_MAX_ROUTES
                                    }
                                    onCheckedChange={(next) =>
                                      setPins(
                                        next
                                          ? [...pinned, route.tag]
                                          : pinned.filter((tag) => tag !== route.tag),
                                      )
                                    }
                                  />
                                  <span className="font-medium">{route.providerName}</span>
                                  <code className="text-3xs text-muted-foreground">
                                    {route.tag}
                                  </code>
                                  {route.zeroDataRetention ? null : (
                                    <Badge variant="outline" size="sm">
                                      <T>Keeps data</T>
                                    </Badge>
                                  )}
                                  {route.tools ? null : (
                                    <Badge variant="outline" size="sm">
                                      <T>No tools</T>
                                    </Badge>
                                  )}
                                </label>
                              </TableCell>
                              <NumberCell strong>{usd(longThreadCost(route))}</NumberCell>
                              <NumberCell strong>{usd(quickTasksCost(route))}</NumberCell>
                              <NumberCell>{usd(route.inputPrice)}</NumberCell>
                              <NumberCell>
                                {route.cacheReadPrice === undefined
                                  ? MISSING
                                  : usd(route.cacheReadPrice)}
                              </NumberCell>
                              <NumberCell>{usd(route.outputPrice)}</NumberCell>
                              <NumberCell>
                                {route.tokensPerSecond === undefined
                                  ? MISSING
                                  : whole.format(route.tokensPerSecond)}
                              </NumberCell>
                              <NumberCell>
                                {route.latencyMs === undefined
                                  ? MISSING
                                  : seconds.format(route.latencyMs / 1000)}
                              </NumberCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                    {rows.length === 0 ? (
                      <p className="p-6 text-center text-xs text-muted-foreground">
                        {offered.length === 0 && routes.length > 0 ? (
                          <T>No provider of this model promises zero data retention.</T>
                        ) : (
                          <T>No providers found.</T>
                        )}
                      </p>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Prices are per million tokens. A long thread is 770K new, 16.2M cached and 41K
                      written tokens. A quick task reads 10K and writes 1K.
                    </T>{" "}
                    {measured ? null : (
                      <T>
                        OpenRouter shows speeds only to a signed-in key. Turn on Show in Usage for
                        this OpenCode to use its key.
                      </T>
                    )}
                  </p>
                  {gone.length > 0 ? (
                    <p className="text-xs text-warning-foreground">
                      <T>
                        OpenRouter no longer lists <Var>{gone.join(", ")}</Var>.
                      </T>
                    </p>
                  ) : null}
                  {variants.length > 0 ? (
                    <p className="text-xs text-warning-foreground">
                      <T>
                        A plain provider name also allows its variants, at their own prices:{" "}
                        <Var>{variants.join(", ")}</Var>.
                      </T>
                    </p>
                  ) : null}
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid content-start gap-1.5">
                  <Label htmlFor={`${formId}-id`}>
                    <T>Model name</T>
                  </Label>
                  <InputGroup>
                    <InputGroupAddon>
                      <span className="text-sm text-muted-foreground">openrouter/</span>
                    </InputGroupAddon>
                    <InputGroupInput
                      id={`${formId}-id`}
                      dir="ltr"
                      size="sm"
                      autoComplete="off"
                      spellCheck={false}
                      value={id}
                      aria-invalid={idProblem !== null}
                      onChange={(event) => setIdDraft(event.target.value)}
                    />
                  </InputGroup>
                  <FieldProblem>
                    {idProblem === "taken"
                      ? gt`OpenCode already has a model with this name.`
                      : idProblem === "invalid"
                        ? gt`Use lowercase letters, numbers, dots, dashes and underscores.`
                        : null}
                  </FieldProblem>
                </div>
                <div className="grid content-start gap-1.5">
                  <Label htmlFor={`${formId}-name`}>
                    <T>Shown as</T>
                  </Label>
                  <Input
                    id={`${formId}-name`}
                    size="sm"
                    maxLength={120}
                    value={name}
                    onChange={(event) => setNameDraft(event.target.value)}
                  />
                </div>
              </div>
              <FieldProblem>{failure}</FieldProblem>
            </fieldset>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="ghost" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} aria-busy={saving} disabled={!canSave}>
            {saving ? <Spinner /> : null}
            {saving ? gt`Saving` : onSaved ? gt`Save and use` : gt`Save`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
