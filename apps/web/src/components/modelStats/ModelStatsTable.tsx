import type { ModelStatsMetric } from "@t3tools/contracts/modelStats";
import { formatModelStatCost } from "@t3tools/shared/modelStats";
import { T, useGT, Var } from "gt-react";

import { Switch } from "../ui/switch";
import { MODEL_STATS_INDEX_NAMES } from "./ModelStatsChart";
import {
  modelStatPointKey,
  modelStatsVisiblePoints,
  type ModelStatsChartData,
  type ModelStatsInstance,
} from "./modelStatsChart.logic";

export function ModelStatsTable({
  data,
  metric,
  highlight,
  frontierOnly,
  onFrontierOnlyChange,
}: {
  readonly data: ModelStatsChartData;
  readonly metric: ModelStatsMetric;
  readonly highlight: ModelStatsInstance | null;
  readonly frontierOnly: boolean;
  readonly onFrontierOnlyChange: (checked: boolean) => void;
}) {
  const gt = useGT();
  const { basePoints, linePoints } = modelStatsVisiblePoints(data, highlight);
  const points = [...basePoints, ...linePoints];
  // The dotted line always belongs to the default points, even when extra efforts are visible.
  const frontier = new Set(data.frontier);
  const rows = points
    .filter(({ row }) => !frontierOnly || frontier.has(row))
    .sort((a, b) => b.row.score - a.row.score || a.row.costPerTaskUsd - b.row.costPerTaskUsd);

  return (
    <div className="flex h-80 max-h-full w-full flex-col">
      <div className="@container flex items-center gap-2 px-2 pb-2">
        <label className="flex cursor-pointer items-center gap-2">
          <Switch size="sm" checked={frontierOnly} onCheckedChange={onFrontierOnlyChange} />
          <T>Pareto frontier only</T>
        </label>
        <span className="hidden text-muted-foreground @sm:inline">{gt`Best score for the cost`}</span>
        <span className="ms-auto shrink-0 text-muted-foreground tabular-nums">
          {rows.length} / {points.length}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <table
          aria-label={MODEL_STATS_INDEX_NAMES[metric]}
          className="w-full table-fixed text-start tabular-nums"
        >
          <thead className="sticky top-0 z-10 bg-popover text-muted-foreground">
            <tr className="border-b border-border/60">
              <th scope="col" className="px-2 py-1.5 text-start font-medium">
                <T>Model</T>
              </th>
              <th
                scope="col"
                aria-sort="descending"
                className="w-1/5 px-2 py-1.5 text-end font-medium wrap-anywhere"
              >
                <T>Score</T>
              </th>
              <th scope="col" className="w-1/4 px-2 py-1.5 text-end font-medium wrap-anywhere">
                <T>Cost per task</T>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {rows.map(({ row, ownership }) => (
              <tr
                key={modelStatPointKey(row)}
                className="hover:bg-muted/40 data-faded:opacity-50"
                data-faded={highlight !== null && ownership.instance !== highlight ? "" : undefined}
              >
                <th scope="row" className="px-2 py-1.5 text-start font-normal">
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className="size-2 shrink-0 rounded-full border-2"
                      style={{
                        borderColor: ownership.instance.color,
                        backgroundColor: ownership.borrowedAgent
                          ? undefined
                          : ownership.instance.color,
                      }}
                    />
                    <div className="min-w-0 wrap-anywhere">
                      <div className="font-medium">
                        {row.model}
                        {row.effort ? (
                          <span className="font-normal text-muted-foreground"> ({row.effort})</span>
                        ) : null}
                      </div>
                      <div className="text-muted-foreground">
                        {ownership.borrowedAgent ? (
                          <T>
                            <Var>{ownership.instance.name}</Var> · Measured in{" "}
                            <Var>{ownership.borrowedAgent}</Var>
                          </T>
                        ) : (
                          (row.agent ?? row.creator ?? ownership.instance.name)
                        )}
                      </div>
                    </div>
                  </div>
                </th>
                <td className="px-2 text-end">{row.score.toFixed(1)}</td>
                <td className="px-2 text-end">{formatModelStatCost(row.costPerTaskUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
