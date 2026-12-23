import { create } from "zustand";

interface LiveVoiceCaption {
  readonly id: number;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly done: boolean;
}

interface LiveVoiceState {
  readonly phase: "idle" | "connecting" | "live";
  readonly muted: boolean;
  /** The background model is using its tools. */
  readonly working: boolean;
  readonly captions: ReadonlyArray<LiveVoiceCaption>;
  readonly error: string | null;
}

export const IDLE_LIVE_VOICE: LiveVoiceState = {
  phase: "idle",
  muted: false,
  working: false,
  captions: [],
  error: null,
};
const MAX_CAPTIONS = 4;

export const useLiveVoiceStore = create<LiveVoiceState>()(() => IDLE_LIVE_VOICE);

interface ActiveLiveVoiceCall {
  readonly end: () => void;
  readonly setMuted: (muted: boolean) => void;
}
let activeCall: ActiveLiveVoiceCall | null = null;

export function registerLiveVoiceCall(call: ActiveLiveVoiceCall | null) {
  activeCall = call;
}

export const endLiveVoiceCall = () => activeCall?.end();

export const dismissLiveVoiceError = () => useLiveVoiceStore.setState({ error: null });

export function toggleLiveVoiceMute() {
  const muted = !useLiveVoiceStore.getState().muted;
  activeCall?.setMuted(muted);
  useLiveVoiceStore.setState({ muted });
}

export function addLiveVoiceCaption({ role, text, done }: Omit<LiveVoiceCaption, "id">) {
  useLiveVoiceStore.setState(({ captions }) => {
    // Both sides can talk at once, so each continues its own last caption.
    const index = captions.findLastIndex((caption) => caption.role === role && !caption.done);
    const open = captions[index];
    if (open === undefined) {
      if (text === "") return {};
      const id = (captions.at(-1)?.id ?? 0) + 1;
      return { captions: [...captions, { id, role, text, done }].slice(-MAX_CAPTIONS) };
    }
    return {
      captions: captions.with(index, { ...open, text: done ? text : open.text + text, done }),
    };
  });
}
