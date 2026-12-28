import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ChevronDown, ExternalLink, Plus, Settings2 } from "lucide-react";
import { type FormEvent, useState } from "react";

import { BrowserSurfaceSlot } from "~/browser/BrowserSurfaceSlot";
import { ClaudeAI } from "~/components/Icons";
import { previewBridge } from "~/components/preview/previewBridge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
  useClientSettingsHydrated,
} from "~/hooks/useSettings";
import { randomUUID } from "~/lib/utils";
import { readLocalApi } from "~/localApi";

import {
  appendDuetProfile,
  DUET_LOGIN_URL,
  DUET_URL,
  duetAccountsFromProfiles,
  duetRuntimeTabId,
  nextDuetAccountLabel,
  resolveActiveDuetAccount,
} from "./duetAccounts";
import { useDuetStore } from "./duetStore";

function useOpenDuetExternally() {
  const gt = useGT();
  return () => {
    const api = readLocalApi();
    if (!api) return;
    void api.shell.openExternal(DUET_URL).catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: gt`Unable to open Claude Duet`,
        description: error instanceof Error ? error.message : undefined,
      });
    });
  };
}

/** Claude Duet beside a thread. The webviews live in DuetWebviewHost; this panel is their slot. */
export function DuetPanel(props: { readonly visible: boolean }) {
  return isElectron ? <DesktopDuetPanel visible={props.visible} /> : <DuetWebFallback />;
}

// claude.ai sends X-Frame-Options: SAMEORIGIN, so a browser client cannot frame it.
function DuetWebFallback() {
  const openDuet = useOpenDuetExternally();
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-8 text-center">
      <div className="flex max-w-sm flex-col items-center gap-3">
        <ClaudeAI className="size-6" />
        <p className="text-sm text-muted-foreground">
          <T>
            claude.ai does not allow other sites to embed it, so Claude Duet opens in its own
            browser tab here. The T3 Code desktop app shows it in this panel.
          </T>
        </p>
        <Button onClick={openDuet}>
          <ExternalLink />
          <T>Open Claude Duet</T>
        </Button>
      </div>
    </div>
  );
}

function DesktopDuetPanel({ visible }: { readonly visible: boolean }) {
  const gt = useGT();
  const navigate = useNavigate();
  const openDuet = useOpenDuetExternally();
  const hydrated = useClientSettingsHydrated();
  const accounts = useClientSettings((settings) =>
    duetAccountsFromProfiles(settings.browserProfiles),
  );
  const rememberedProfileId = useDuetStore((state) => state.activeProfileId);
  const active = resolveActiveDuetAccount(accounts, rememberedProfileId);
  const [draftLabel, setDraftLabel] = useState<string | null>(null);
  const adding = hydrated && (draftLabel !== null || active === null);

  const switchAccount = (profileId: string) => {
    setDraftLabel(null);
    useDuetStore.getState().activate(profileId);
  };

  const submitAccount = (event: FormEvent) => {
    event.preventDefault();
    if (!hydrated) return;
    const appended = appendDuetProfile(
      getClientSettings().browserProfiles,
      draftLabel ?? nextDuetAccountLabel(accounts),
      randomUUID(),
    );
    if (!appended) {
      toastManager.add({
        type: "error",
        title: gt`No room for another account`,
        description: gt`Each account is a browser profile. Remove one in Settings > Browser first.`,
      });
      return;
    }
    void updateClientSettings({ browserProfiles: appended.profiles });
    useDuetStore.getState().activate(appended.profile.id, DUET_LOGIN_URL);
    setDraftLabel(null);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background" data-duet-panel>
      <div
        className="flex h-10 min-h-10 shrink-0 items-center gap-1 border-b border-border/60 bg-background px-2"
        data-surface-subheader
      >
        <Menu>
          <MenuTrigger
            render={<Button variant="ghost" size="compact" disabled={!hydrated} />}
            aria-label={gt`Switch Claude Duet account`}
          >
            <ClaudeAI className="size-3.5" />
            <span className="max-w-40 truncate">{active?.label ?? gt`Claude Duet`}</span>
            <ChevronDown className="size-3.5" />
          </MenuTrigger>
          <MenuPopup align="start" side="bottom" sideOffset={6} className="max-w-64">
            {accounts.length > 0 ? (
              <>
                <MenuRadioGroup
                  value={active?.profileId}
                  onValueChange={(next) => {
                    if (typeof next === "string") switchAccount(next);
                  }}
                >
                  {accounts.map((account) => (
                    <MenuRadioItem key={account.profileId} value={account.profileId} closeOnClick>
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 truncate">{account.label}</span>
                        <MenuRadioItemIndicator />
                      </span>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
                <MenuSeparator />
              </>
            ) : null}
            <MenuItem onClick={() => setDraftLabel(nextDuetAccountLabel(accounts))}>
              <Plus />
              <T>Add account</T>
            </MenuItem>
            <MenuItem onClick={() => void navigate({ to: "/settings/browser" })}>
              <Settings2 />
              <T>Manage accounts</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
        <div className="min-w-0 flex-1" />
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              disabled={!hydrated}
              onClick={() => setDraftLabel(nextDuetAccountLabel(accounts))}
              aria-label={gt`Add account`}
            />
          }
          label={gt`Add account`}
        >
          <Plus />
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              disabled={active === null || adding}
              onClick={() => {
                if (active) void previewBridge?.refresh(duetRuntimeTabId(active.profileId));
              }}
              aria-label={gt`Reload`}
            />
          }
          label={gt`Reload`}
        >
          <RefreshIcon />
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={openDuet}
              aria-label={gt`Open in browser`}
            />
          }
          label={gt`Open in browser`}
        >
          <ExternalLink />
        </SharedTooltipTrigger>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {adding ? (
          <form
            onSubmit={submitAccount}
            className="mx-auto flex max-w-sm flex-col gap-3 px-6 py-10"
            aria-label={gt`Add a Claude Duet account`}
          >
            <h3 className="font-medium text-foreground text-sm">
              <T>Add a Claude account</T>
            </h3>
            <p className="text-muted-foreground text-xs">
              <T>
                Each account keeps its own sign-in, so several stay signed in at once. Sign in with
                your email; Google sign-in may refuse embedded browsers.
              </T>
            </p>
            <Input
              autoFocus
              value={draftLabel ?? nextDuetAccountLabel(accounts)}
              onChange={(event) => setDraftLabel(event.currentTarget.value)}
              aria-label={gt`Account name`}
              placeholder={gt`Work, Personal…`}
            />
            <div className="flex justify-end gap-2">
              {active !== null ? (
                <Button type="button" variant="ghost" onClick={() => setDraftLabel(null)}>
                  <T>Cancel</T>
                </Button>
              ) : null}
              <Button type="submit">
                <T>Add and sign in</T>
              </Button>
            </div>
          </form>
        ) : active ? (
          <BrowserSurfaceSlot
            key={active.profileId}
            tabId={duetRuntimeTabId(active.profileId)}
            visible={visible}
            className="absolute inset-0 h-full w-full"
          />
        ) : null}
      </div>
    </div>
  );
}
