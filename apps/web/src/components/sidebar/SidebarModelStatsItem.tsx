import type { ServerProvider } from "@t3tools/contracts/server";
import { useGT } from "gt-react";
import { BrainIcon } from "lucide-react";
import { useState } from "react";

import { useModelStats, useModelStatsAvailable } from "../../hooks/useModelStats";
import { usePrimarySettings } from "../../hooks/useSettings";
import {
  isProviderInstancePickerVisible,
  providerInstanceEntriesFor,
} from "../../providerInstances";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { ModelStatsPanel, type ModelStatsPanelProps } from "../modelStats/ModelStatsPanel";
import { Popover, PopoverCreateHandle, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

export function SidebarModelStatsItem() {
  return useModelStatsAvailable() ? <SidebarModelStatsButton /> : null;
}

function SidebarModelStatsButton() {
  const gt = useGT();
  const label = gt`Model scores`;
  const [handle] = useState(() => PopoverCreateHandle());
  const [openedAtMs, setOpenedAtMs] = useState<number | null>(null);
  const [pinned, setPinned] = useState(false);
  const { snapshot, status } = useModelStats({ enabled: openedAtMs !== null });
  const { isMobile, setOpenMobile } = useSidebarMobile();

  return (
    <SidebarMenuItem className="shrink-0">
      <Popover
        handle={handle}
        onOpenChange={(open, details) => {
          const press = details.reason === "trigger-press";
          // Base UI closes a hover-opened popover on a later press; here that press pins it.
          if (!open && ((press && !pinned) || (details.reason === "trigger-hover" && pinned))) {
            details.cancel();
            if (press) setPinned(true);
            return;
          }
          setPinned(open && (press || pinned));
          if (open) setOpenedAtMs(Date.now());
        }}
      >
        <PopoverTrigger
          closeDelay={150}
          handle={handle}
          openOnHover
          render={
            <SidebarMenuButton aria-label={label} size="icon">
              <BrainIcon />
            </SidebarMenuButton>
          }
        />
        <PopoverPopup align="start" aria-label={label} padding="none" side="top" tooltipStyle>
          <SidebarModelStatsPanel
            nowMs={openedAtMs}
            onOpenSettings={() => {
              handle.close();
              if (isMobile) setOpenMobile(false);
            }}
            snapshot={snapshot}
            status={status}
          />
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
}

/** Mounted only while open, so provider pushes do not re-render the closed button. */
function SidebarModelStatsPanel(props: Omit<ModelStatsPanelProps, "instanceEntries">) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const providersByEnvironment = useEnvironmentProviders();
  const settings = usePrimarySettings();
  const providers =
    (primaryEnvironmentId === null
      ? undefined
      : providersByEnvironment.get(primaryEnvironmentId)) ?? EMPTY_PROVIDERS;
  const instanceEntries = providerInstanceEntriesFor(providers, settings, null).filter(
    isProviderInstancePickerVisible,
  );
  return <ModelStatsPanel {...props} instanceEntries={instanceEntries} />;
}
