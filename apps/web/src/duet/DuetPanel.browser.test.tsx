import "~/index.css";

import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  __setClientSettingsForTests,
  getClientSettings,
  updateClientSettings,
} from "~/hooks/useSettings";
import { useBrowserSurfaceStore } from "~/browser/browserSurfaceStore";
import { render } from "../../test/render";

// Partitions and desktop tabs are Electron's; stand-ins let the swap logic run in Chromium.
const releases = vi.hoisted(() => [] as string[]);
vi.mock("~/env", () => ({ isElectron: true }));
vi.mock("~/browser/previewWebviewConfigState", () => ({
  usePreviewWebviewConfig: (_environmentId: string, profileId: string) => ({
    partition: `persist:t3code-preview-profile-${profileId}`,
    webPreferences: "",
  }),
}));
vi.mock(import("~/state/primaryEnvironment"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
  return {
    ...(await original()),
    primaryEnvironmentIdAtom: Atom.make<typeof EnvironmentId.Type | null>(
      EnvironmentId.make("env-local"),
    ),
  };
});
vi.mock("~/browser/desktopTabLifetime", () => ({
  acquireDesktopTab: (tabId: string) => ({
    ready: Promise.resolve(),
    release: () => releases.push(tabId),
  }),
}));

const { DuetPanel } = await import("./DuetPanel");
const { DuetWebviewHost } = await import("./DuetWebviewHost");
const { useDuetStore } = await import("./duetStore");
const { DUET_LOGIN_URL } = await import("./duetAccounts");

describe("Duet panel on desktop", () => {
  it("adds two accounts, keeps both webviews mounted and only swaps which one shows", async () => {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, browserProfiles: [] });
    await using _screen = await render(
      <div style={{ width: 600, height: 500, display: "flex", flexDirection: "column" }}>
        <DuetPanel visible />
        <DuetWebviewHost />
      </div>,
    );

    // No account yet: the add form shows first.
    await expect.element(page.getByText("Add a Claude account")).toBeVisible();
    await userEvent.fill(page.getByLabelText("Account name"), "Work");
    await page.getByRole("button", { name: "Add and sign in" }).click();

    const work = getClientSettings().browserProfiles.find((p) => p.name === "Duet: Work")!;
    expect(work.id.startsWith("duet-")).toBe(true);
    expect(useDuetStore.getState().activeProfileId).toBe(work.id);
    await expect
      .poll(() => document.querySelector(`[data-duet-account="${work.id}"] webview`))
      .not.toBeNull();
    const workWebview = document.querySelector(`[data-duet-account="${work.id}"] webview`)!;
    expect(workWebview.getAttribute("src")).toBe(DUET_LOGIN_URL);
    expect(workWebview.getAttribute("partition")).toBe(`persist:t3code-preview-profile-${work.id}`);

    await page.getByRole("button", { name: "Add account" }).first().click();
    await userEvent.fill(page.getByLabelText("Account name"), "Home");
    await page.getByRole("button", { name: "Add and sign in" }).click();
    const home = getClientSettings().browserProfiles.find((p) => p.name === "Duet: Home")!;

    await expect
      .poll(() => document.querySelector(`[data-duet-account="${home.id}"][data-duet-shown]`))
      .not.toBeNull();
    // Work stays mounted, parked and hidden; Home shows.
    expect(document.querySelector(`[data-duet-account="${work.id}"] webview`)).toBe(workWebview);
    expect(document.querySelector(`[data-duet-account="${work.id}"][data-duet-shown]`)).toBeNull();
    expect(useBrowserSurfaceStore.getState().byTabId[`duet:${work.id}`]?.visible).toBe(false);

    // Switch back through the account menu: same element, no reload, now shown.
    await page.getByRole("button", { name: "Switch Claude Duet account" }).click();
    await page.getByRole("menuitemradio", { name: "Work" }).click();
    await expect
      .poll(() => document.querySelector(`[data-duet-account="${work.id}"][data-duet-shown]`))
      .not.toBeNull();
    expect(document.querySelector(`[data-duet-account="${work.id}"] webview`)).toBe(workWebview);
    expect(useDuetStore.getState().activeProfileId).toBe(work.id);
    expect(releases).toEqual([]);

    // Removing the profile (Settings > Browser) unmounts its webview and closes its tab.
    await updateClientSettings({
      browserProfiles: getClientSettings().browserProfiles.filter((p) => p.id !== home.id),
    });
    await expect.poll(() => document.querySelector(`[data-duet-account="${home.id}"]`)).toBeNull();
    expect(releases).toEqual([`duet:${home.id}`]);
    expect(document.querySelector(`[data-duet-account="${work.id}"] webview`)).toBe(workWebview);
  });
});
