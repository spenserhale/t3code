import { useAtomValue } from "@effect/atom-react";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { T, useGT } from "gt-react";
import { AudioLinesIcon, MicIcon, MicOffIcon, PhoneOffIcon } from "lucide-react";
import { useEffect } from "react";

import { shortcutLabelForCommand } from "../keybindings";
import {
  endLiveVoiceCall,
  toggleLiveVoiceMute,
  useLiveVoiceStore,
} from "../liveVoice/liveVoiceStore";
import { cn } from "../lib/utils";
import { primaryServerKeybindingsAtom } from "../state/server";
import { VOICE_LEVEL_PILL_SURFACE } from "./chat/VoiceInputPill";
import { Button } from "./ui/button";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { useSidebarVisibility } from "./ui/sidebar";

/** What the call is doing, with mute and hang up. */
export function LiveVoiceControls({ size }: { size: "icon-xs" | "icon-sm-pill" }) {
  const gt = useGT();
  const phase = useLiveVoiceStore((state) => state.phase);
  const muted = useLiveVoiceStore((state) => state.muted);
  const working = useLiveVoiceStore((state) => state.working);
  const muteLabel = muted ? gt`Unmute microphone` : gt`Mute microphone`;
  const endLabel = gt`End voice call`;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const withShortcut = (label: string, command: KeybindingCommand) => {
    const shortcut = shortcutLabelForCommand(keybindings, command);
    return shortcut ? `${label} (${shortcut})` : label;
  };
  return (
    <div className="flex items-center gap-1.5">
      <AudioLinesIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate font-medium" role="status">
        {phase === "connecting" ? (
          <T>Connecting…</T>
        ) : working ? (
          <T>Working…</T>
        ) : muted ? (
          <T>Muted</T>
        ) : (
          <T>Listening</T>
        )}
      </span>
      <SharedTooltipTrigger
        render={
          <Button
            aria-label={muteLabel}
            aria-pressed={muted}
            onClick={toggleLiveVoiceMute}
            size={size}
            variant="ghost"
          />
        }
        label={withShortcut(muteLabel, "liveVoice.toggleMute")}
      >
        {muted ? <MicOffIcon /> : <MicIcon />}
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        render={
          <Button aria-label={endLabel} onClick={endLiveVoiceCall} size={size} variant="ghost" />
        }
        label={withShortcut(endLabel, "liveVoice.toggle")}
      >
        <PhoneOffIcon />
      </SharedTooltipTrigger>
    </div>
  );
}

/** Keeps a live microphone visible and in reach while the sidebar's call panel is out of view. */
export function LiveVoiceIndicator() {
  const gt = useGT();
  const active = useLiveVoiceStore((state) => state.phase !== "idle");
  if (!active) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-100 flex justify-center px-4">
      <section
        aria-label={gt`Voice call`}
        className={cn(
          VOICE_LEVEL_PILL_SURFACE,
          "pointer-events-auto max-w-full rounded-full p-0.5 ps-3 text-sm [-webkit-app-region:no-drag]",
        )}
      >
        <LiveVoiceControls size="icon-sm-pill" />
      </section>
    </div>
  );
}

/**
 * Sits above the app's pages. The Welcome page has no sidebar and no other place for the call, so
 * it gets the indicator. Pages without the app shell, such as /pair or the error page, unmount
 * this, and the call ends with it because nothing there could show or stop a live microphone.
 */
export function LiveVoiceHost({ isWelcome }: { isWelcome: boolean }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ends the call when a route without the app shell, such as /pair, unmounts this host
  useEffect(() => endLiveVoiceCall, []);
  return isWelcome ? <LiveVoiceIndicator /> : null;
}

/** The indicator for the chat page, which already shows the panel while its sidebar is open. */
export function SidebarHiddenLiveVoiceIndicator() {
  return useSidebarVisibility() ? null : <LiveVoiceIndicator />;
}
