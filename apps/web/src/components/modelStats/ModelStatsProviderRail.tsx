import { Toolbar } from "@base-ui/react/toolbar";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { shouldShowInstanceBadge, type ProviderInstanceEntry } from "../../providerInstances";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function ModelStatsProviderRail({
  entries,
  highlightedId,
  pinnedId,
  onPreview,
  onPreviewEnd,
  onTogglePin,
}: {
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly highlightedId: string | null;
  readonly pinnedId: string | null;
  readonly onPreview: (instanceId: string) => void;
  readonly onPreviewEnd: (instanceId: string) => void;
  readonly onTogglePin: (instanceId: string) => void;
}) {
  const gt = useGT();
  return (
    <Toolbar.Root
      className="w-11 shrink-0 overflow-y-auto overscroll-contain bg-muted/30 [scrollbar-width:none]"
      aria-label={gt`Providers`}
      orientation="vertical"
    >
      <div className="flex flex-col gap-1 p-1">
        {entries.map((entry) => {
          const pinned = pinnedId === entry.instanceId;
          const highlighted = highlightedId === entry.instanceId;
          return (
            <Tooltip key={entry.instanceId}>
              <TooltipTrigger
                render={
                  <Toolbar.Button
                    type="button"
                    className={cn(
                      "relative isolate flex aspect-square w-full cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none",
                      highlighted && "bg-foreground/10",
                      pinned &&
                        "after:absolute after:top-1/2 after:right-0 after:h-5 after:w-0.75 after:-translate-y-1/2 after:rounded-full after:bg-primary",
                    )}
                    aria-label={entry.displayName}
                    aria-pressed={pinned}
                    data-model-stats-provider={entry.instanceId}
                    onClick={() => onTogglePin(entry.instanceId)}
                    onPointerEnter={() => onPreview(entry.instanceId)}
                    onPointerLeave={() => onPreviewEnd(entry.instanceId)}
                    onFocus={(event) => {
                      if (event.currentTarget.matches(":focus-visible"))
                        onPreview(entry.instanceId);
                    }}
                    onBlur={() => onPreviewEnd(entry.instanceId)}
                  >
                    <ProviderInstanceIcon
                      driverKind={entry.driverKind}
                      displayName={entry.displayName}
                      accentColor={entry.accentColor}
                      acpRegistryAgentId={entry.acpRegistryAgentId}
                      acpRegistryIconUrl={entry.acpRegistryIconUrl}
                      showBadge={shouldShowInstanceBadge(entry, entries)}
                      className="z-30 size-6"
                      iconClassName="size-5"
                      indicatorBackground={highlighted ? "var(--muted)" : "var(--background)"}
                      {...(entry.accentColor
                        ? { badgeClassName: "h-3 min-w-3 px-0.5 text-5xs" }
                        : {})}
                    />
                  </Toolbar.Button>
                }
              />
              <TooltipPopup side="right" sideOffset={8} align="center">
                {entry.displayName}
              </TooltipPopup>
            </Tooltip>
          );
        })}
      </div>
    </Toolbar.Root>
  );
}
