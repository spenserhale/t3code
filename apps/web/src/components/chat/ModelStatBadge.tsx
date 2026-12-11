import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { ModelStatDisplay } from "./modelPickerStats";

export function ModelStatBadge(props: { stat: ModelStatDisplay | null; className?: string }) {
  const gt = useGT();
  const { stat } = props;
  if (!stat) return null;
  const description =
    stat.borrowedAgent !== undefined
      ? gt`Measured in ${{ agent: stat.borrowedAgent }}`
      : stat.metric === "codingAgent"
        ? gt({ context: "name of a model benchmark score" })`Coding Agent Index`
        : gt({ context: "name of a model benchmark score" })`Intelligence Index`;
  return (
    <SharedTooltipTrigger
      render={
        <span
          data-model-stat
          className={cn(
            "shrink-0 text-end text-muted-foreground/70 text-xs tabular-nums",
            props.className,
          )}
        />
      }
      label={description}
    >
      {stat.text}
      <span className="sr-only">, {description}</span>
    </SharedTooltipTrigger>
  );
}
