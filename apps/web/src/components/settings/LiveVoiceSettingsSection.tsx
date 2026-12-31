import { useAtomValue } from "@effect/atom-react";
import { speechLanguageLabel } from "@t3tools/client-runtime/speech-model-search";
import { getCloudSpeechKeys } from "@t3tools/client-runtime/voice-input";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useLocale, Var } from "gt-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { KeyRoundIcon, PlayIcon, SquareIcon } from "lucide-react";
import { useRef, useState } from "react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { liveVoiceAccountVoices, setLiveVoiceAccountVoice } from "../../liveVoice/accountVoices";
import { liveVoiceEnvironmentIdsAtom, useLiveVoiceHost } from "../../liveVoice/liveVoiceCall";
import { OPENAI_LIVE_VOICES } from "../../liveVoice/openAiVoices";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { CatalogCombobox } from "./CatalogCombobox";
import { useCloudRead } from "./CloudVoiceConfiguration";
import { ReadAloudKeyDialog } from "./ReadAloudKeyDialog";
import { SettingsRow, SettingsSearchTarget, SettingsSection } from "./settingsLayout";
import { SpeechProviderIcon } from "./SpeechProviderIcon";

const PLAN = "plan";

/** Chooses what pays for calls from the sidebar's microphone button, and their voice. */
export function LiveVoiceSettingsSection() {
  const gt = useGT();
  const { openAiEnvironmentId, openAiVoice } = useClientSettings(({ liveVoice }) => liveVoice);
  const { environments } = useEnvironments();
  const callEnvironmentIds = useAtomValue(liveVoiceEnvironmentIdsAtom);
  const host = useLiveVoiceHost();
  const [keyDialogId, setKeyDialogId] = useState<EnvironmentId | null>(null);
  const prepared = Option.getOrNull(usePreparedConnection(openAiEnvironmentId));
  const [keys, refreshKeys] = useCloudRead(prepared, getCloudSpeechKeys);

  const chosen = environments.find((entry) => entry.environmentId === openAiEnvironmentId);
  const keyDialog = environments.find((entry) => entry.environmentId === keyDialogId);
  const chosenLabel = chosen?.label ?? gt`unavailable environment`;
  const keyMissing =
    openAiEnvironmentId !== null &&
    AsyncResult.isSuccess(keys) &&
    !keys.waiting &&
    keys.value?.openai === false;

  return (
    <SettingsSection id="voice-calls-section" title={gt`Voice calls`}>
      <SettingsSearchTarget id="voice-calls">
        <SettingsRow
          title={gt`Calls run on`}
          description={
            keyMissing ? (
              <span className="text-destructive">
                {gt`${{ environment: chosenLabel }} has no ${{ company: "OpenAI" }} API key. Add one with the key button.`}
              </span>
            ) : host === null ? (
              <span className="text-destructive">
                {openAiEnvironmentId === null
                  ? gt`Sign in to Codex with ChatGPT on a connected environment, or choose an OpenAI API key.`
                  : gt`Connect to the chosen environment to make calls.`}
              </span>
            ) : (
              gt`Talk to your threads with the microphone button in the sidebar. Calls use your ChatGPT plan, or an OpenAI API key billed by the minute.`
            )
          }
          control={
            <div className="flex min-w-0 items-center gap-1.5">
              <Select
                value={openAiEnvironmentId ?? PLAN}
                onValueChange={(value) => {
                  if (value === PLAN) {
                    void updateClientSettings({
                      liveVoice: { openAiEnvironmentId: null, openAiVoice },
                    });
                  } else {
                    // The key dialog confirms the billing before calls switch to it.
                    setKeyDialogId(callEnvironmentIds.find((id) => id === value) ?? null);
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={gt`Calls run on`}
                  className="w-auto min-w-0 max-w-72"
                >
                  <SelectValue>
                    <span className="flex min-w-0 items-center gap-2">
                      <SpeechProviderIcon provider="openai" />
                      <span className="truncate">
                        {openAiEnvironmentId === null ? (
                          gt`ChatGPT plan`
                        ) : (
                          <T>
                            API key{" "}
                            <span className="text-muted-foreground">
                              via <Var>{chosenLabel}</Var>
                            </span>
                          </T>
                        )}
                      </span>
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value={PLAN}>{gt`ChatGPT plan`}</SelectItem>
                  {callEnvironmentIds.length > 0 && (
                    <SelectGroup>
                      <SelectGroupLabel>
                        <T>OpenAI API key via</T>
                      </SelectGroupLabel>
                      {environments
                        .filter(({ environmentId }) => callEnvironmentIds.includes(environmentId))
                        .map(({ environmentId, label }) => (
                          <SelectItem key={environmentId} value={environmentId}>
                            {label}
                          </SelectItem>
                        ))}
                    </SelectGroup>
                  )}
                  {openAiEnvironmentId !== null &&
                    !callEnvironmentIds.includes(openAiEnvironmentId) && (
                      <SelectItem value={openAiEnvironmentId} disabled>
                        {chosenLabel}
                      </SelectItem>
                    )}
                </SelectPopup>
              </Select>
              {chosen && (
                <SharedTooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      type="button"
                      variant="ghost"
                      aria-label={gt`Manage key`}
                      onClick={() => setKeyDialogId(chosen.environmentId)}
                    />
                  }
                  label={gt`Manage key`}
                >
                  <KeyRoundIcon aria-hidden />
                </SharedTooltipTrigger>
              )}
            </div>
          }
        />
      </SettingsSearchTarget>
      {keyDialog && (
        <ReadAloudKeyDialog
          environment={keyDialog}
          provider="openai"
          active={keyDialog.environmentId === openAiEnvironmentId}
          onEnable={() =>
            void updateClientSettings({
              liveVoice: { openAiEnvironmentId: keyDialog.environmentId, openAiVoice },
            })
          }
          close={() => {
            setKeyDialogId(null);
            refreshKeys();
          }}
        />
      )}
      {openAiEnvironmentId !== null ? (
        <OpenAiVoiceRow
          voice={openAiVoice}
          onChange={(voice) =>
            void updateClientSettings({ liveVoice: { openAiEnvironmentId, openAiVoice: voice } })
          }
        />
      ) : host !== null ? (
        <AccountVoiceRow key={host} environmentId={host} />
      ) : null}
    </SettingsSection>
  );
}

function VoiceSelect(props: {
  readonly items: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly value: string;
  readonly disabled?: boolean;
  readonly onChange: (voice: string) => void;
}) {
  const gt = useGT();
  return (
    <div className="w-64 min-w-0">
      <CatalogCombobox
        {...props}
        label={gt`Call voice`}
        placeholder={gt`Search voices`}
        empty={<T>No voice matches.</T>}
        showIds={false}
      />
    </div>
  );
}

function OpenAiVoiceRow({
  voice,
  onChange,
}: {
  readonly voice: string;
  readonly onChange: (voice: string) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  return (
    <SettingsRow
      title={gt({ context: "the speaker voice used to read text aloud" })`Voice`}
      description={gt`Used from your next call.`}
      control={
        <VoiceSelect
          items={OPENAI_LIVE_VOICES.map((entry) => ({
            id: entry.id,
            name: entry.locale
              ? `${entry.name} · ${speechLanguageLabel(entry.locale, locale)}`
              : entry.name,
          }))}
          value={voice}
          onChange={(next) => {
            if (next && next !== voice) onChange(next);
          }}
        />
      }
    />
  );
}

function AccountVoiceRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const voices = useEnvironmentQuery(liveVoiceAccountVoices({ environmentId, input: {} }));
  const setVoice = useAtomCommand(setLiveVoiceAccountVoice, { reportFailure: false });
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // Shown as chosen until ChatGPT confirms it.
  const [saving, setSaving] = useState<string | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);

  const selected = saving ?? voices.data?.selected ?? "";
  const previewUrl = voices.data?.voices.find(({ voice }) => voice === selected)?.previewUrl;
  const change = async (voice: string) => {
    if (!voice || voice === selected) return;
    setSaving(voice);
    setSaveFailed(false);
    const result = await setVoice({ environmentId, input: { voice } });
    setSaveFailed(result._tag !== "Success");
    voices.refresh();
    setSaving(null);
  };

  return (
    <SettingsRow
      title={gt({ context: "the speaker voice used to read text aloud" })`Voice`}
      description={
        saveFailed ? (
          <span className="text-destructive" role="alert">
            {gt`ChatGPT did not save the voice. Try again.`}
          </span>
        ) : voices.data === null && voices.error !== null ? (
          <span className="text-destructive">{gt`Could not load ChatGPT’s voices.`}</span>
        ) : (
          gt`Used from your next call. ChatGPT keeps this choice on your account, so its own voice changes too.`
        )
      }
      control={
        voices.data !== null ? (
          <div className="flex min-w-0 items-center gap-1.5">
            {previewUrl && <VoicePreviewButton key={previewUrl} url={previewUrl} />}
            <VoiceSelect
              items={voices.data.voices.map(({ voice, name, description, accent }) => {
                const detail = description || accent;
                return { id: voice, name: detail ? `${name} · ${detail}` : name };
              })}
              value={selected}
              disabled={!canChange || saving !== null}
              onChange={(voice) => void change(voice)}
            />
          </div>
        ) : voices.error !== null ? (
          <Button size="sm" variant="outline" type="button" onClick={voices.refresh}>
            <T>Retry</T>
          </Button>
        ) : (
          <span className="text-muted-foreground text-sm" role="status">
            <T>Loading voices…</T>
          </span>
        )
      }
    />
  );
}

function VoicePreviewButton({ url }: { readonly url: string }) {
  const gt = useGT();
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const label = playing ? gt`Stop preview` : gt`Play preview`;
  return (
    <>
      <SharedTooltipTrigger
        render={
          <Button
            aria-label={label}
            onClick={() => {
              const element = audio.current;
              if (element === null) return;
              if (playing) element.pause();
              else {
                element.currentTime = 0;
                element.play().catch(() => setPlaying(false));
              }
            }}
            size="icon-sm"
            type="button"
            variant="ghost"
          />
        }
        label={label}
      >
        {playing ? <SquareIcon aria-hidden /> : <PlayIcon aria-hidden />}
      </SharedTooltipTrigger>
      {/* Leaving the page removes the element, which stops it. */}
      <audio
        onPause={() => setPlaying(false)}
        onPlay={() => setPlaying(true)}
        preload="none"
        ref={audio}
        src={url}
      />
    </>
  );
}
