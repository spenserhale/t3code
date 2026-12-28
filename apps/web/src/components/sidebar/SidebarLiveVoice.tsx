import { useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { MicIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { toggleLiveVoiceCall, useLiveVoiceHost } from "../../liveVoice/liveVoiceCall";
import { useLiveVoiceStore } from "../../liveVoice/liveVoiceStore";
import type { AppRouter } from "../../router";
import { LiveVoiceControls } from "../LiveVoiceIndicator";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

/** Starts and ends a voice call; hidden while the chosen host cannot take one. */
export function SidebarLiveVoiceButton() {
  const gt = useGT();
  const router = useRouter() as AppRouter;
  const host = useLiveVoiceHost();
  const active = useLiveVoiceStore((state) => state.phase !== "idle");
  if (host === null && !active) return null;
  const label = active ? gt`End voice call` : gt`Talk to your threads`;
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-label={label}
            aria-pressed={active}
            isActive={active}
            onClick={() => toggleLiveVoiceCall(router)}
            size="icon"
          >
            <MicIcon />
          </SidebarMenuButton>
        }
        label={label}
      />
    </SidebarMenuItem>
  );
}

export function SidebarLiveVoicePanel() {
  const gt = useGT();
  const { phase, captions } = useLiveVoiceStore();
  if (phase === "idle") return null;
  return (
    <section
      aria-label={gt`Voice call`}
      className="flex flex-col gap-1.5 rounded-lg bg-sidebar-control-surface py-1.5 ps-3 pe-1.5 text-sidebar-foreground text-xs"
    >
      <LiveVoiceControls size="icon-xs" />
      {/* Bottom-aligned, so a long reply keeps its newest words in view. */}
      <div className="flex max-h-32 flex-col justify-end gap-1 overflow-hidden pe-1.5 pb-0.5">
        {captions.length === 0 ? (
          <p className="text-sidebar-muted-foreground">
            <T>
              Ask what your threads are doing, or tell one what to do next. Your voice and any
              thread text it reads go to OpenAI.
            </T>
          </p>
        ) : (
          captions.map(({ id, role, text }) => (
            <p
              className={cn("break-words", role === "user" && "text-sidebar-muted-foreground")}
              key={id}
            >
              {text}
            </p>
          ))
        )}
      </div>
    </section>
  );
}
