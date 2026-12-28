import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ProviderModelPicker } from "./ProviderModelPicker";

it("selects a provider's saved default when switching to it and keeps search focused", async () => {
  const codexId = ProviderInstanceId.make("codex");
  const museId = ProviderInstanceId.make("muse");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: codexId,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: museId,
      driver: ProviderDriverKind.make("muse"),
      displayName: "Muse",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map([
    [codexId, [{ slug: "sol", name: "Sol" }]],
    [
      museId,
      [
        { slug: "wonder", name: "Wonder" },
        { slug: "ember", name: "Ember" },
        { slug: "spark", name: "Spark" },
      ],
    ],
  ]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    providerModelPreferences: {
      [museId]: {
        hiddenModels: [],
        modelOrder: [],
        defaultModelSelection: {
          model: "ember",
          options: [{ id: "effort", value: "high" }],
        },
      },
    },
  });
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };
  const applied = vi.fn();
  const picked = vi.fn();

  function Picker() {
    const [selection, setSelection] = useState({ instanceId: codexId, model: "sol" });
    return (
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={selection.instanceId}
        model={selection.model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={options}
        triggerAriaLabel="Choose model"
        effortColumn={<div data-model-picker-effort />}
        onInstanceModelChange={(instanceId, model) => {
          picked(instanceId, model);
          setSelection({ instanceId, model });
        }}
        onApplyProviderDefault={(next) => {
          applied(next);
          setSelection({ instanceId: next.instanceId, model: next.model });
        }}
      />
    );
  }

  // The docked picker opens above its trigger. A trigger at the top of the
  // iframe leaves the provider rail outside the viewport, so Playwright will
  // not click it. The composer sits at the bottom of the window.
  const container = document.createElement("div");
  container.style.position = "fixed";
  container.style.bottom = "16px";
  container.style.left = "16px";
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 900);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await using screen = await render(<Picker />, { container });
  await screen.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toHaveFocus();

  await page.getByRole("button", { name: "Codex", exact: true }).click();
  expect(applied).not.toHaveBeenCalled();
  await expect.element(search).toHaveFocus();

  await page.getByRole("button", { name: "Muse", exact: true }).click();
  await expect.element(search).toHaveFocus();
  expect(applied.mock.calls).toEqual([
    [
      {
        instanceId: museId,
        model: "ember",
        options: [{ id: "effort", value: "high" }],
      },
    ],
  ]);
  await expect
    .element(page.getByRole("option", { name: /^Ember/ }))
    .toHaveAttribute("aria-selected", "true");

  await page.getByRole("button", { name: "Muse", exact: true }).click();
  await page.getByRole("button", { name: "Favorites", exact: true }).click();
  expect(applied).toHaveBeenCalledTimes(1);

  await userEvent.keyboard("{Enter}");
  expect(picked.mock.calls.every((call) => call[1] === "ember")).toBe(true);
});
