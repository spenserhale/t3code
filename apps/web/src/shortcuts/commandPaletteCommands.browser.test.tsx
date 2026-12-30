import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { useCommandPaletteMount, useCommandPaletteStore } from "../commandPaletteStore";
import { useThemeEditorStore } from "../components/settings/themeEditorStore";
import {
  IDLE_LIVE_VOICE,
  registerLiveVoiceCall,
  useLiveVoiceStore,
} from "../liveVoice/liveVoiceStore";
import { installCommandPaletteCommands } from "./commandPaletteCommands";

const keybindings = compileResolvedKeybindingsConfig([
  { key: "mod+k", command: "commandPalette.toggle" },
  { key: "mod+alt+shift+t", command: "themeEditor.toggle" },
  { key: "mod+u", command: "usage.open" },
  { key: "mod+alt+m", command: "liveVoice.toggleMute" },
]);

function MountedPalette() {
  useCommandPaletteMount();
  return null;
}

function setup() {
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  useThemeEditorStore.setState(useThemeEditorStore.getInitialState(), true);
}

describe("command palette shortcuts", () => {
  it("open the palette while it is mounted, keep it open on repeat, and it closes when it unmounts", async () => {
    setup();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(<MountedPalette />, { router: "/" });
    using commands = new DisposableStack();
    commands.defer(
      installCommandPaletteCommands(screen.router!, { keybindings: () => keybindings }),
    );

    await userEvent.keyboard("{Control>}k{/Control}");
    expect(useCommandPaletteStore.getState().open).toBe(true);

    const repeatEvent = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(repeatEvent);
    expect(repeatEvent.defaultPrevented).toBe(true);
    expect(useCommandPaletteStore.getState().open).toBe(true);

    await screen.rerender(<div />);
    expect(useCommandPaletteStore.getState().open).toBe(false);
  });

  it("mutes a voice call on each press, and leaves the key alone without a call", async () => {
    setup();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(<MountedPalette />, { router: "/" });
    using cleanup = new DisposableStack();
    cleanup.defer(
      installCommandPaletteCommands(screen.router!, { keybindings: () => keybindings }),
    );
    cleanup.defer(() => {
      registerLiveVoiceCall(null);
      useLiveVoiceStore.setState(IDLE_LIVE_VOICE);
    });
    const setMuted = vi.fn();
    const press = (repeat = false) => {
      const event = new KeyboardEvent("keydown", {
        key: "m",
        code: "KeyM",
        ctrlKey: true,
        altKey: true,
        repeat,
        bubbles: true,
        cancelable: true,
      });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    };

    expect(press()).toBe(false);
    expect(useLiveVoiceStore.getState().muted).toBe(false);

    registerLiveVoiceCall({ end: vi.fn(), setMuted });
    useLiveVoiceStore.setState({ ...IDLE_LIVE_VOICE, phase: "live" });
    expect(press()).toBe(true);
    expect(press(true)).toBe(true);
    expect(useLiveVoiceStore.getState().muted).toBe(true);
    expect(press()).toBe(true);
    expect(setMuted.mock.calls).toEqual([[true], [false]]);
  });
});
