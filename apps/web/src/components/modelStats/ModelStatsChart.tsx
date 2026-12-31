import type { ModelStatRow, ModelStatsMetric } from "@t3tools/contracts/modelStats";
import {
  formatModelStatCost,
  formatModelStatScore,
  modelStatLabel,
} from "@t3tools/shared/modelStats";
import { T, useGT, Var } from "gt-react";
import { useState, type KeyboardEvent } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import {
  formatCostTick,
  LABEL_FONT_SIZE,
  LABEL_LINE_HEIGHT,
  modelStatHeadRow,
  modelStatLabelLines,
  modelStatsVisiblePoints,
  modelStatPointKey,
  modelStatsScales,
  placeModelStatLabels,
  type LabelRequest,
  type ModelStatsChartData,
  type ModelStatsInstance,
  type ModelStatsOwnership,
  type PricedModelStatRow,
} from "./modelStatsChart.logic";

export const MODEL_STATS_VIEW_WIDTH = 580;
export const MODEL_STATS_VIEW_HEIGHT = 320;
const PLOT = { left: 44, right: 566, top: 10, bottom: 278 } as const;
const LABEL_BOUNDS = { x0: PLOT.left + 2, y0: PLOT.top - 4, x1: PLOT.right, y1: PLOT.bottom - 2 };
const POINT_RADIUS = 4.5;
const FADED_OPACITY = 0.25;

// Names of the source's indices, kept as the source prints them.
export const MODEL_STATS_INDEX_NAMES: Record<ModelStatsMetric, string> = {
  codingAgent: "Coding Agent Index",
  intelligence: "Intelligence Index",
};

interface ChartPoint {
  readonly key: string;
  readonly row: PricedModelStatRow;
  readonly x: number;
  readonly y: number;
  readonly color: string;
  readonly hollow: boolean;
  readonly faded: boolean;
  readonly ownership: ModelStatsOwnership;
}

export function ModelStatsChart({
  data,
  metric,
  highlight,
}: {
  readonly data: ModelStatsChartData;
  readonly metric: ModelStatsMetric;
  readonly highlight: ModelStatsInstance | null;
}) {
  const gt = useGT();
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ readonly index: number; readonly visible: boolean }>({
    index: 0,
    visible: false,
  });
  const { axes } = data;
  if (axes === null) return null;
  const scales = modelStatsScales(axes, PLOT);
  const indexName = MODEL_STATS_INDEX_NAMES[metric];

  const toPoint = (
    row: PricedModelStatRow,
    ownership: ModelStatsOwnership,
    faded: boolean,
  ): ChartPoint => ({
    key: modelStatPointKey(row),
    row,
    x: scales.x(row.costPerTaskUsd),
    y: scales.y(row.score),
    color: ownership.instance.color,
    hollow: ownership.borrowedAgent !== undefined,
    faded,
    ownership,
  });

  const visible = modelStatsVisiblePoints(data, highlight);
  const { lines } = visible;
  const basePoints = visible.basePoints.map(({ row, ownership }) =>
    toPoint(row, ownership, highlight !== null),
  );
  const linePoints = visible.linePoints.map(({ row, ownership }) => toPoint(row, ownership, false));
  const points = [...basePoints, ...linePoints];
  const pointByKey = new Map(points.map((point) => [point.key, point]));
  const navigable = points.toSorted((a, b) => a.x - b.x || b.y - a.y);

  const labelRequests: Array<LabelRequest> = [];
  const request = (row: ModelStatRow, lines: ReadonlyArray<string>) => {
    const point = pointByKey.get(modelStatPointKey(row));
    if (point) labelRequests.push({ key: point.key, x: point.x, y: point.y, lines });
  };
  if (highlight === null) {
    // The frontier keeps its labels where the chart is crowded.
    const frontier = new Set<ModelStatRow>(data.frontier);
    const rank = (row: ModelStatRow) => (frontier.has(row) ? 0 : 1);
    for (const { row } of data.basePoints.toSorted(
      (a, b) => rank(a.row) - rank(b.row) || b.row.score - a.row.score,
    )) {
      request(row, modelStatLabelLines(modelStatLabel(row)));
    }
  } else {
    const heads = lines.map((line) => modelStatHeadRow(line.rows));
    for (const head of heads) if (head) request(head, modelStatLabelLines(modelStatLabel(head)));
    for (const row of lines
      .flatMap((line) => line.rows.filter((row) => !heads.includes(row)))
      .toSorted((a, b) => b.score - a.score)) {
      request(row, [row.effort ?? row.model]);
    }
  }
  const labels = placeModelStatLabels(
    labelRequests,
    points.filter((point) => !point.faded),
    LABEL_BOUNDS,
  );

  const focusIndex = Math.min(focus.index, navigable.length - 1);
  const focused = focus.visible ? navigable[focusIndex] : undefined;
  const active = (hoverKey === null ? undefined : pointByKey.get(hoverKey)) ?? focused;

  const moveFocus = (event: KeyboardEvent<SVGCircleElement>, index: number) => {
    const next = (index + navigable.length) % navigable.length;
    const svg = event.currentTarget.ownerSVGElement;
    event.preventDefault();
    setFocus({ index: next, visible: true });
    svg?.querySelectorAll<SVGCircleElement>("[data-model-stats-hit]")[next]?.focus();
  };

  const frontierPath = data.frontier
    .map((row) => `${scales.x(row.costPerTaskUsd)},${scales.y(row.score)}`)
    .join(" ");

  return (
    <div
      className="relative mx-auto max-h-full"
      style={{ aspectRatio: `${MODEL_STATS_VIEW_WIDTH} / ${MODEL_STATS_VIEW_HEIGHT}` }}
    >
      <svg
        className="block size-full select-none"
        viewBox={`0 0 ${MODEL_STATS_VIEW_WIDTH} ${MODEL_STATS_VIEW_HEIGHT}`}
        role="group"
        aria-label={gt`${{ index: indexName }} against cost per task`}
      >
        {axes.score.ticks.map((tick) => (
          <g key={`y${tick}`}>
            <line
              x1={PLOT.left}
              x2={PLOT.right}
              y1={scales.y(tick)}
              y2={scales.y(tick)}
              className="stroke-border"
              strokeWidth={1}
            />
            <text
              x={PLOT.left - 6}
              y={scales.y(tick)}
              dy="0.32em"
              textAnchor="end"
              fontSize={LABEL_FONT_SIZE}
              className="fill-muted-foreground tabular-nums"
              aria-hidden
            >
              {tick}
            </text>
          </g>
        ))}
        {axes.cost.ticks.map((tick) => (
          <g key={`x${tick}`}>
            <line
              x1={scales.x(tick)}
              x2={scales.x(tick)}
              y1={PLOT.top}
              y2={PLOT.bottom}
              className="stroke-border"
              strokeOpacity={0.6}
              strokeWidth={1}
            />
            <text
              x={scales.x(tick)}
              y={PLOT.bottom + 14}
              textAnchor="middle"
              fontSize={LABEL_FONT_SIZE}
              className="fill-muted-foreground tabular-nums"
              aria-hidden
            >
              {formatCostTick(tick)}
            </text>
          </g>
        ))}
        <text
          x={(PLOT.left + PLOT.right) / 2}
          y={PLOT.bottom + 32}
          textAnchor="middle"
          fontSize={LABEL_FONT_SIZE}
          className="fill-muted-foreground"
          aria-hidden
        >
          {gt`Cost per task (USD, log scale)`}
        </text>
        <text
          transform={`translate(12 ${(PLOT.top + PLOT.bottom) / 2}) rotate(-90)`}
          textAnchor="middle"
          fontSize={LABEL_FONT_SIZE}
          className="fill-muted-foreground"
          aria-hidden
        >
          {indexName}
        </text>

        {data.frontier.length > 1 ? (
          <polyline
            points={frontierPath}
            fill="none"
            className="stroke-muted-foreground"
            strokeWidth={1.5}
            strokeDasharray="0.5 4"
            strokeLinecap="round"
            strokeOpacity={highlight === null ? 1 : 0.5}
            data-model-stats-frontier=""
          />
        ) : null}

        {basePoints.map((point) => (
          <ChartMark key={point.key} point={point} />
        ))}
        {lines.map((line) => (
          <polyline
            key={line.key}
            points={line.rows
              .map((row) => `${scales.x(row.costPerTaskUsd)},${scales.y(row.score)}`)
              .join(" ")}
            fill="none"
            style={{ stroke: highlight?.color }}
            strokeWidth={1.25}
            strokeOpacity={0.7}
            strokeLinejoin="round"
          />
        ))}
        {linePoints.map((point) => (
          <ChartMark key={point.key} point={point} />
        ))}

        {labels.map((label) => (
          <text
            key={label.key}
            x={label.x}
            y={label.y}
            textAnchor={label.anchor}
            fontSize={LABEL_FONT_SIZE}
            className="pointer-events-none fill-foreground stroke-popover [paint-order:stroke]"
            strokeWidth={3}
            strokeLinejoin="round"
            data-model-stats-label=""
            aria-hidden
          >
            {label.lines.map((line) => (
              <tspan key={line} x={label.x} dy={line === label.lines[0] ? 0 : LABEL_LINE_HEIGHT}>
                {line}
              </tspan>
            ))}
          </text>
        ))}

        {navigable.map((point, index) => (
          <circle
            key={point.key}
            cx={point.x}
            cy={point.y}
            r={10}
            fill="transparent"
            className={cn(
              "cursor-default outline-none",
              focused?.key === point.key && "stroke-ring",
            )}
            strokeWidth={2}
            tabIndex={index === focusIndex ? 0 : -1}
            role="img"
            aria-label={gt`${{ label: modelStatLabel(point.row) }}: ${{ index: indexName }} ${{ score: formatModelStatScore(point.row.score) }}, ${{ cost: formatModelStatCost(point.row.costPerTaskUsd) }} per task`}
            data-model-stats-hit=""
            onPointerEnter={() => setHoverKey(point.key)}
            onPointerLeave={() =>
              setHoverKey((current) => (current === point.key ? null : current))
            }
            onFocus={(event) =>
              setFocus({ index, visible: event.currentTarget.matches(":focus-visible") })
            }
            onBlur={() => setFocus((current) => ({ ...current, visible: false }))}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight" || event.key === "ArrowDown")
                moveFocus(event, index + 1);
              else if (event.key === "ArrowLeft" || event.key === "ArrowUp")
                moveFocus(event, index - 1);
              else if (event.key === "Home") moveFocus(event, 0);
              else if (event.key === "End") moveFocus(event, navigable.length - 1);
            }}
          />
        ))}
      </svg>
      {active ? <ChartTooltip point={active} indexName={indexName} /> : null}
    </div>
  );
}

function ChartMark({ point }: { readonly point: ChartPoint }) {
  return (
    <circle
      cx={point.x}
      cy={point.y}
      r={POINT_RADIUS}
      className={point.hollow ? "fill-popover" : "stroke-popover"}
      style={point.hollow ? { stroke: point.color } : { fill: point.color }}
      strokeWidth={point.hollow ? 1.75 : 1.5}
      opacity={point.faded ? FADED_OPACITY : 1}
      data-model-stats-point=""
      data-faded={point.faded ? "" : undefined}
      data-hollow={point.hollow ? "" : undefined}
    />
  );
}

function ChartTooltip({
  point,
  indexName,
}: {
  readonly point: ChartPoint;
  readonly indexName: string;
}) {
  function positionTooltip(tooltip: HTMLDivElement | null) {
    const plot = tooltip?.parentElement;
    if (!tooltip || !plot) return;
    const place = () => {
      const gap = 12;
      const width = plot.clientWidth;
      const height = plot.clientHeight;
      const x = (point.x / MODEL_STATS_VIEW_WIDTH) * width;
      const y = (point.y / MODEL_STATS_VIEW_HEIGHT) * height;
      const w = tooltip.offsetWidth;
      const h = tooltip.offsetHeight;
      const fitsRight = x + gap + w <= width;
      const fitsLeft = x - gap >= w;
      const left = fitsRight ? x + gap : fitsLeft ? x - gap - w : x - w / 2;
      const top = fitsRight || fitsLeft ? y - h / 2 : y < height / 2 ? y + gap : y - h - gap;
      // Position the box itself. A translated box can still enlarge the scrollable area.
      tooltip.style.left = `${Math.max(0, Math.min(left, width - w))}px`;
      tooltip.style.top = `${Math.max(0, Math.min(top, height - h))}px`;
    };
    place();
    return observeResize([plot, tooltip], place);
  }

  const borrowedAgent = point.ownership.borrowedAgent;
  return (
    <div
      ref={positionTooltip}
      role="tooltip"
      className="surface-glass pointer-events-none absolute top-0 left-0 z-10 w-max max-w-[min(16rem,100%)] rounded-xl border border-border/50 px-2.5 py-2 text-xs wrap-anywhere shadow-lg"
    >
      <div className="mb-1 font-medium text-foreground">{modelStatLabel(point.row)}</div>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 text-muted-foreground">
        <span>{indexName}</span>
        <span className="text-end text-foreground tabular-nums">
          {formatModelStatScore(point.row.score)}
        </span>
        <span>
          <T>Cost per task</T>
        </span>
        <span className="text-end text-foreground tabular-nums">
          {formatModelStatCost(point.row.costPerTaskUsd)}
        </span>
      </div>
      {borrowedAgent === undefined ? null : (
        <div className="mt-1 border-t border-border pt-1 text-muted-foreground">
          <T>
            Measured in <Var>{borrowedAgent}</Var>, not in{" "}
            <Var>{point.ownership.instance.name}</Var>
          </T>
        </div>
      )}
    </div>
  );
}
