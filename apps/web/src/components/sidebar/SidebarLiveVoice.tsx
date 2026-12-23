import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { MicIcon, XIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { liveVoiceEnvironmentIdAtom, startLiveVoiceCall } from "../../liveVoice/liveVoiceCall";
import {
  dismissLiveVoiceError,
  endLiveVoiceCall,
  useLiveVoiceStore,
} from "../../liveVoice/liveVoiceStore";
import type { AppRouter } from "../../router";
import { LiveVoiceControls } from "../LiveVoiceIndicator";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

/** Starts and ends a voice call; hidden while no connected machine can host one. */
export function SidebarLiveVoiceButton() {
  const gt = useGT();
  const router = useRouter() as AppRouter;
  const environmentId = useAtomValue(liveVoiceEnvironmentIdAtom);
  const active = useLiveVoiceStore((state) => state.phase !== "idle");
  if (environmentId === null && !active) return null;
  const label = active ? gt`End voice call` : gt`Talk to your threads`;
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-label={label}
            aria-pressed={active}
            isActive={active}
            onClick={() => {
              if (active) endLiveVoiceCall();
              else if (environmentId !== null) void startLiveVoiceCall(environmentId, router);
            }}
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
  const { phase, captions, error } = useLiveVoiceStore();
  if (phase === "idle") {
    if (error === null) return null;
    return (
      <div
        className="flex items-start gap-1 rounded-lg bg-destructive/12 py-1.5 ps-3 pe-1.5 text-destructive text-xs"
        role="alert"
      >
        <span className="min-w-0 flex-1 py-0.5 break-words">{error}</span>
        <Button
          aria-label={gt`Dismiss`}
          onClick={dismissLiveVoiceError}
          size="icon-xs"
          variant="ghost"
        >
          <XIcon />
        </Button>
      </div>
    );
  }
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
