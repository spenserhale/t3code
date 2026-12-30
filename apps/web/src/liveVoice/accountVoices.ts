import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts/rpc";

import { connectionAtomRuntime } from "../connection/runtime";

/** The voices of the ChatGPT account an environment runs calls on, with the chosen one. */
export const liveVoiceAccountVoices = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:live-voice:account-voices",
  tag: WS_METHODS.liveVoiceGetAccountVoices,
  staleTimeMs: 60_000,
  idleTtlMs: 5 * 60_000,
});

export const setLiveVoiceAccountVoice = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "live-voice:set-account-voice",
  tag: WS_METHODS.liveVoiceSetAccountVoice,
});
