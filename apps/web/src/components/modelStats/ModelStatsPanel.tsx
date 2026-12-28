import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { ModelStatsMetric, ModelStatsSnapshot } from "@t3tools/contracts/modelStats";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import type { ModelStatsState } from "../../hooks/useModelStats";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { providerLogoColor } from "../chat/ProviderInstanceIcon";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  MODEL_STATS_INDEX_NAMES,
  MODEL_STATS_VIEW_HEIGHT,
  MODEL_STATS_VIEW_WIDTH,
  ModelStatsChart,
} from "./ModelStatsChart";
import { ModelStatsProviderRail } from "./ModelStatsProviderRail";
import { ModelStatsTable } from "./ModelStatsTable";
import { buildModelStatsChartData, type ModelStatsInstance } from "./modelStatsChart.logic";

const DisplayOptions = Schema.Struct({
  view: Schema.Literals(["graph", "table"]),
  frontierOnly: Schema.Boolean,
});
const DEFAULT_DISPLAY: typeof DisplayOptions.Type = { view: "graph", frontierOnly: false };

const SOURCE_NAME = "Artificial Analysis";
const SOURCE_URL = "https://artificialanalysis.ai/agents/coding-agents";

export interface ModelStatsPanelProps {
  readonly snapshot: ModelStatsSnapshot | null;
  readonly status: ModelStatsState["status"];
  /** The model picker's provider rail: enabled instances in picker order. */
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  /** When the popover opened. The "checked … ago" stamp is relative to it and does not tick. */
  readonly nowMs: number | null;
  readonly onOpenSettings?: () => void;
}

const selectMetric = (settings: ClientSettings) => settings.modelStatsMetric;

function toModelStatsInstance(entry: ProviderInstanceEntry): ModelStatsInstance {
  return {
    id: entry.instanceId,
    driver: entry.driverKind,
    name: entry.displayName,
    color: entry.accentColor ?? providerLogoColor(entry.driverKind) ?? "var(--foreground)",
    models: entry.models,
  };
}

export function ModelStatsPanel({
  snapshot,
  status,
  instanceEntries,
  nowMs,
  onOpenSettings,
}: ModelStatsPanelProps) {
  const gt = useGT();
  const messages = useMessages();
  const metric = useClientSettings(selectMetric);
  const [display, setDisplay] = useLocalStorage(
    "t3code:model-stats-display:v1",
    DEFAULT_DISPLAY,
    DisplayOptions,
  );
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const instances = instanceEntries.map(toModelStatsInstance);
  const source = snapshot?.[metric];
  const data =
    source === undefined || source.rows.length === 0
      ? null
      : buildModelStatsChartData({ rows: source.rows, instances });
  const highlightId = previewId ?? pinnedId;
  const highlight = instances.find((instance) => instance.id === highlightId) ?? null;

  const content =
    source === undefined
      ? status === "unavailable"
        ? "failed"
        : "loading"
      : metric === "intelligence" && source.status === "missingKey"
        ? "missingKey"
        : data === null
          ? source.status === "ok"
            ? "empty"
            : "failed"
          : data.axes === null
            ? "empty"
            : "scores";

  const when =
    content === "scores" && source?.fetchedAt !== undefined && nowMs !== null
      ? formatRelativeTimeLabel(source.fetchedAt, messages, nowMs)
      : "";
  const stamp =
    when === ""
      ? null
      : source?.status === "failed"
        ? gt`Checked ${{ when }}, last refresh failed`
        : gt`Checked ${{ when }}`;

  const changeMetric = (next: ReadonlyArray<unknown>) => {
    const value = next[0];
    if (value === "codingAgent" || value === "intelligence") {
      void updateClientSettings({ modelStatsMetric: value satisfies ModelStatsMetric });
    }
  };

  return (
    <div className="flex max-h-(--available-height) w-[min(40rem,calc(100vw-1rem))] max-w-full flex-col overflow-y-auto text-xs">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border/60 px-3 py-2">
        <h2 className="font-medium text-foreground text-sm">
          <T>Model scores</T>
        </h2>
        <ToggleGroup
          aria-label={gt`Benchmark`}
          variant="segmented"
          value={[metric]}
          onValueChange={changeMetric}
        >
          <Toggle value="codingAgent">{gt`Coding agent`}</Toggle>
          <Toggle value="intelligence">{gt`Intelligence`}</Toggle>
        </ToggleGroup>
        <ToggleGroup
          aria-label={gt`Score view`}
          variant="segmented"
          value={[display.view]}
          onValueChange={([view]) => {
            if (view === "graph" || view === "table") setDisplay({ ...display, view });
          }}
        >
          <Toggle value="graph">{gt`Graph`}</Toggle>
          <Toggle value="table">{gt`Table`}</Toggle>
        </ToggleGroup>
        {stamp === null ? null : (
          <span className="ms-auto text-muted-foreground tabular-nums">{stamp}</span>
        )}
      </div>

      <div className="flex min-h-0">
        {instanceEntries.length > 0 ? (
          <ModelStatsProviderRail
            entries={instanceEntries}
            highlightedId={highlightId}
            pinnedId={pinnedId}
            onPreview={setPreviewId}
            onPreviewEnd={(id) => setPreviewId((current) => (current === id ? null : current))}
            onTogglePin={(id) => setPinnedId((current) => (current === id ? null : id))}
          />
        ) : null}
        <div className="relative min-w-0 flex-1 p-2">
          {content === "scores" && data !== null ? (
            display.view === "table" ? (
              <ModelStatsTable
                data={data}
                metric={metric}
                highlight={highlight}
                frontierOnly={display.frontierOnly}
                onFrontierOnlyChange={(frontierOnly) => setDisplay({ ...display, frontierOnly })}
              />
            ) : (
              <>
                <ModelStatsChart data={data} metric={metric} highlight={highlight} />
                {highlight !== null &&
                (data.linesByInstance.get(highlight.id)?.length ?? 0) === 0 ? (
                  <p className="pointer-events-none absolute inset-x-0 top-3 text-center text-muted-foreground">
                    {gt`No scores for the models of ${{ provider: highlight.name }}`}
                  </p>
                ) : null}
              </>
            )
          ) : (
            <PanelMessage busy={content === "loading"}>
              {content === "loading" ? (
                <span className="sr-only">{gt`Loading scores`}</span>
              ) : content === "missingKey" ? (
                <T>
                  Add an <Var>{SOURCE_NAME}</Var> API key in{" "}
                  <Link
                    to="/settings/threads"
                    className="text-foreground underline underline-offset-2"
                    onClick={onOpenSettings}
                  >
                    Settings
                  </Link>{" "}
                  to load the <Var>{MODEL_STATS_INDEX_NAMES.intelligence}</Var>.
                </T>
              ) : content === "failed" ? (
                <T>
                  Could not load scores. They are fetched again on the next open after 15 minutes.
                </T>
              ) : (
                <T>No scores to show yet.</T>
              )}
            </PanelMessage>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 px-3 py-2 text-muted-foreground">
        {content === "scores" ? (
          <ModelStatsLegend metric={metric} graph={display.view === "graph"} />
        ) : null}
        <span className="ms-auto">
          <T>
            Data:{" "}
            <a
              href={SOURCE_URL}
              target="_blank"
              rel="noreferrer noopener"
              className="text-foreground underline underline-offset-2"
            >
              <Var>{SOURCE_NAME}</Var>
            </a>
          </T>
        </span>
      </div>
    </div>
  );
}

function PanelMessage({
  busy,
  children,
}: {
  readonly busy: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      className="flex w-full items-center justify-center rounded-md bg-muted/30 px-8 text-center text-muted-foreground"
      style={{ aspectRatio: `${MODEL_STATS_VIEW_WIDTH} / ${MODEL_STATS_VIEW_HEIGHT}` }}
      role="status"
      aria-busy={busy}
    >
      <p className="max-w-80 text-pretty">{children}</p>
    </div>
  );
}

function LegendSwatch({ children }: { readonly children: ReactNode }) {
  return (
    <svg className="size-3 shrink-0" viewBox="0 0 12 12" aria-hidden>
      {children}
    </svg>
  );
}

function ModelStatsLegend({
  metric,
  graph,
}: {
  readonly metric: ModelStatsMetric;
  readonly graph: boolean;
}) {
  return (
    <>
      {metric === "codingAgent" ? (
        <>
          <span className="flex items-center gap-1.5">
            <LegendSwatch>
              <circle cx={6} cy={6} r={4} className="fill-foreground" />
            </LegendSwatch>
            <T>Own harness</T>
          </span>
          <span className="flex items-center gap-1.5">
            <LegendSwatch>
              <circle
                cx={6}
                cy={6}
                r={3.5}
                fill="none"
                className="stroke-foreground"
                strokeWidth={1.75}
              />
            </LegendSwatch>
            <T>Borrowed harness</T>
          </span>
        </>
      ) : null}
      {graph ? (
        <span className="flex items-center gap-1.5">
          <LegendSwatch>
            <line
              x1={1}
              x2={11}
              y1={6}
              y2={6}
              className="stroke-muted-foreground"
              strokeWidth={1.5}
              strokeDasharray="0.5 3"
              strokeLinecap="round"
            />
          </LegendSwatch>
          <T>Best score for the cost</T>
        </span>
      ) : null}
    </>
  );
}
