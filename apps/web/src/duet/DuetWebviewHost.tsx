import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { browserSurfaceElementId, useBrowserSurfaceStore } from "~/browser/browserSurfaceStore";
import { acquireDesktopTab, type AcquiredDesktopTab } from "~/browser/desktopTabLifetime";
import { resolveHostedBrowserWebviewWrapperStyle } from "~/browser/hostedBrowserWebviewStyle";
import { usePreviewWebviewConfig } from "~/browser/previewWebviewConfigState";
import { previewBridge } from "~/components/preview/previewBridge";
import { isElectron } from "~/env";
import { useClientSettings, useClientSettingsHydrated } from "~/hooks/useSettings";
import { isMacPlatform } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";

import {
  DUET_URL,
  duetAccountsFromProfiles,
  duetProfileIdOfRuntimeTab,
  duetRuntimeTabId,
} from "./duetAccounts";
import { useDuetStore } from "./duetStore";

const PARKED_SIZE = { width: 1024, height: 768 } as const;

/**
 * App-lifetime webviews for Claude Duet accounts, outside the per-thread right panel. An account's
 * webview mounts the first time a panel shows it and then stays mounted (parked while hidden), so
 * switching accounts or threads only moves it. A removed account unmounts and its tab closes.
 */
export function DuetWebviewHost() {
  const hydrated = useClientSettingsHydrated();
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  const accountIds = useClientSettings((settings) =>
    duetAccountsFromProfiles(settings.browserProfiles).map((account) => account.profileId),
  );
  const shownIds = useBrowserSurfaceStore(
    useShallow((state) =>
      Object.keys(state.byTabId).flatMap((tabId) => {
        const profileId = duetProfileIdOfRuntimeTab(tabId);
        return profileId === null ? [] : [profileId];
      }),
    ),
  );
  // Append-only: Electron destroys a moved webview's guest, so mounted order never changes.
  const [mountedIds, setMountedIds] = useState<ReadonlyArray<string>>([]);
  const newlyShown = shownIds.filter((profileId) => !mountedIds.includes(profileId));
  if (newlyShown.length > 0) setMountedIds([...mountedIds, ...newlyShown]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the desktop's new-tab links so a Duet page's links open in the system browser
  useEffect(() => {
    const preview = window.desktopBridge?.preview;
    if (!preview) return;
    return preview.onOpenLink(({ tabId, url }) => {
      if (duetProfileIdOfRuntimeTab(tabId) === null) return;
      void readLocalApi()
        ?.shell.openExternal(url)
        .catch(() => undefined);
    });
  }, []);

  if (!isElectron || !hydrated || primaryEnvironmentId === null) return null;
  return (
    <div className="contents" data-duet-webview-host>
      {mountedIds
        .filter((profileId) => accountIds.includes(profileId))
        .map((profileId) => (
          <DuetWebview key={profileId} environmentId={primaryEnvironmentId} profileId={profileId} />
        ))}
    </div>
  );
}

function DuetWebview(props: { readonly environmentId: EnvironmentId; readonly profileId: string }) {
  const { environmentId, profileId } = props;
  const runtimeTabId = duetRuntimeTabId(profileId);
  // The primary environment's partition for this profile: the profile's browser tabs share its
  // sign-in, and Settings > Browser clears or removes it like any profile.
  const config = usePreviewWebviewConfig(environmentId, profileId);
  const [initialSrc] = useState(
    () => useDuetStore.getState().initialUrlByProfileId[profileId] ?? DUET_URL,
  );
  const leaseRef = useRef<AcquiredDesktopTab | null>(null);
  const webviewRef = useRef<HTMLElementTagNameMap["webview"] | null>(null);
  const presentation = useBrowserSurfaceStore(
    useShallow((state) => {
      const current = state.byTabId[runtimeTabId];
      return {
        rect: current?.rect ?? null,
        visible: current?.visible ?? false,
        zIndex: current?.zIndex ?? 30,
        cornerRadius: current?.cornerRadius ?? 0,
      };
    }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leases the desktop preview tab that owns this webview's guest and closes it on unmount
  useEffect(() => {
    const lease = acquireDesktopTab(runtimeTabId);
    leaseRef.current = lease;
    return () => {
      if (leaseRef.current === lease) leaseRef.current = null;
      lease.release();
    };
  }, [runtimeTabId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the guest with the desktop tab, which handles popups, reload and audio
  useEffect(() => {
    const webview = webviewRef.current;
    const bridge = previewBridge;
    if (!webview || !config || !bridge) return;
    let disposed = false;
    const register = () => {
      const lease = leaseRef.current;
      if (!lease) return;
      void (async () => {
        try {
          await lease.ready;
          if (disposed || webviewRef.current !== webview) return;
          const webContentsId = webview.getWebContentsId();
          if (Number.isInteger(webContentsId) && webContentsId > 0) {
            await bridge.registerWebview(runtimeTabId, webContentsId);
          }
        } catch {}
      })();
    };
    // Guest presses never reach this document; replay one so open host menus close.
    const dismissHostPopups = () => {
      webview.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }),
      );
    };
    const guestPointerDown = (event: Event) => {
      // Mirrors POINTER_DOWN_HOST_CHANNEL in apps/desktop/src/preview/GuestProtocol.ts.
      if ((event as Event & { channel?: string }).channel === "preview:pointer-down") {
        dismissHostPopups();
      }
    };
    webview.addEventListener("did-attach", register);
    webview.addEventListener("dom-ready", register);
    webview.addEventListener("focus", dismissHostPopups);
    webview.addEventListener("ipc-message", guestPointerDown);
    register();
    return () => {
      disposed = true;
      webview.removeEventListener("did-attach", register);
      webview.removeEventListener("dom-ready", register);
      webview.removeEventListener("focus", dismissHostPopups);
      webview.removeEventListener("ipc-message", guestPointerDown);
    };
  }, [config, runtimeTabId]);

  const active = presentation.visible && presentation.rect !== null;
  const wrapperStyle = resolveHostedBrowserWebviewWrapperStyle({
    active,
    renderingActive: false,
    // Electron 43 can permanently blank a macOS webview after `visibility: hidden`.
    keepPaintableWhenInactive: isMacPlatform(navigator.platform),
    cornerRadius: presentation.cornerRadius,
    zIndex: presentation.zIndex,
    rect: presentation.rect,
    // The last panel size, so a parked page keeps its layout and a swap does not reflow it.
    hiddenSize: presentation.rect ?? PARKED_SIZE,
  });

  return (
    <div
      id={browserSurfaceElementId(runtimeTabId)}
      className="fixed overflow-hidden bg-background"
      style={wrapperStyle}
      data-duet-account={profileId}
      data-duet-shown={active || undefined}
    >
      {config ? (
        <webview
          ref={(node: HTMLElement | null) => {
            webviewRef.current = node as HTMLElementTagNameMap["webview"] | null;
          }}
          // Electron needs allowpopups at attachment. React drops boolean values for unknown attributes.
          {...({ allowpopups: "true" } as unknown as { readonly allowpopups?: boolean })}
          src={initialSrc}
          partition={config.partition}
          webpreferences={config.webPreferences}
          {...(config.preloadUrl ? { preload: config.preloadUrl } : {})}
          aria-hidden={active ? undefined : true}
          className="flex h-full w-full bg-white"
        />
      ) : null}
    </div>
  );
}
